import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { AppDatabase } from "../src/database/database.ts";
import { migrationChecksum, migrations } from "../src/database/migrations.ts";
import { createApp } from "../src/http/app.ts";
import { createOrderRequestSchema, digestIdempotencyKey, fingerprintCreateOrderRequest } from "../src/orders/model.ts";
import { OrderStore } from "../src/database/order-store.ts";
import { fingerprintCollectionCodeProfile } from "../src/orders/service.ts";
import { siteDisplayToPublic } from "../src/shared/checkout-display.ts";
import { checkoutLogoVersion } from "../src/shared/checkout-logo.ts";
import { siteDisplaySchema } from "../src/sites/model.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";
import { seedFixedSite } from "./fixed-site-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)), false);
  return chunk;
}

function makePng(width: number, height: number): Uint8Array {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = new Uint8Array((1 + width * 3) * height);
  const parts = [signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

describe("checkout enhancements HTTP & SSR integration", () => {
  it("serves same-origin custom PNG logo, redacts logo base64 in audit logs, and negotiates SSR locale", async () => {
    const f = await createSitePaymentFixture();
    try {
      const pngBytes = makePng(32, 32);
      const logoBase64 = Buffer.from(pngBytes).toString("base64");
      const expectedVersion = checkoutLogoVersion(logoBase64);

      const site = f.createSite("GlobalShop");
      const updatedSite = f.sites.update(
        site.clientId,
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            policy: {
              ...site.configuration.policy,
              display: {
                ...site.configuration.policy.display,
                checkout_name: "Global Shop",
                checkout_brand_accent: "emerald",
                checkout_logo_png_base64: logoBase64,
                checkout_locale: "auto",
                checkout_auto_return_seconds: 5,
              },
            },
          },
        },
        { actorId: "admin" },
      );

      // Audit context stores compact digest, never raw base64.
      const auditContextRow = f.database.read((conn) =>
        conn
          .prepare("SELECT context_json FROM audit_event_context ORDER BY rowid DESC LIMIT 1")
          .get() as { context_json: string } | undefined,
      );
      assert.ok(auditContextRow?.context_json);
      assert.ok(auditContextRow.context_json.includes(`png:${expectedVersion}`));
      assert.ok(!auditContextRow.context_json.includes(logoBase64));

      const order = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "ENH-001",
          idempotency_key: "enh-001",
          amount_cents: 1900,
          product_name: "Pro Plan",
        }),
      ).order;

      const healthy = () => ({
        enabled: true,
        state: "healthy" as const,
        inFlight: false,
        lastAttemptAt: f.now(),
        lastSuccessAt: f.now(),
        lastErrorCode: null,
        consecutiveFailures: 0,
        paymentRevision: f.settings.instanceSnapshot().paymentRevision,
      });
      const app = createApp({
        ...f,
        startedAt: new Date(),
        clock: f.now,
        runtimeStatus: () => ({
          configured: true,
          transitioning: false,
          paymentRevision: f.settings.instanceSnapshot().paymentRevision,
          activeProviderAccountKey: f.settings.instanceSnapshot().activeProviderAccountKey,
          scanIntervalMilliseconds: 60_000,
          maximumSuccessAgeMilliseconds: 120_000,
        }),
        ledgerHealth: healthy,
        accountHealth: () => ({
          state: "healthy" as const,
          lastSuccessAt: f.now(),
          lastErrorCode: null,
          collectionReady: true,
        }),
        reconciliationHealth: () => ({
          ...healthy(),
          pendingOrders: 1,
          continuationPending: false,
        }),
      });

      // Public JSON exposes version & new display fields, never raw base64.
      const apiRes = await app.request(`/api/public/v1/checkouts/${order.checkoutToken}`);
      assert.equal(apiRes.status, 200, await apiRes.clone().text());
      const apiBody = (await apiRes.json()) as {
        data: {
          display: {
            brand_accent: string;
            logo_version: string | null;
            locale: string;
            auto_return_seconds: number | null;
          };
        };
      };
      assert.equal(apiBody.data.display.brand_accent, "emerald");
      assert.equal(apiBody.data.display.logo_version, expectedVersion);
      assert.equal(apiBody.data.display.locale, "auto");
      assert.equal(apiBody.data.display.auto_return_seconds, 5);
      assert.ok(!JSON.stringify(apiBody).includes(logoBase64));

      // Same-origin logo endpoint serves PNG bytes with strict security & caching headers.
      const logoRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/logo.png?v=${expectedVersion}`,
      );
      assert.equal(logoRes.status, 200);
      assert.equal(logoRes.headers.get("content-type"), "image/png");
      assert.equal(logoRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(logoRes.headers.get("cross-origin-resource-policy"), "same-origin");
      const logoCache = logoRes.headers.get("cache-control") ?? "";
      assert.equal(logoCache, "private, max-age=300");
      assert.doesNotMatch(logoCache, /public|immutable/);
      assert.deepEqual(new Uint8Array(await logoRes.arrayBuffer()), pngBytes);

      const unversionedLogoRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/logo.png`,
      );
      assert.equal(unversionedLogoRes.status, 200);
      assert.equal(unversionedLogoRes.headers.get("cache-control"), "no-store");

      // SSR negotiates Accept-Language -> en, emits Vary: Accept-Language, and injects favicon link.
      const htmlRes = await app.request(`/checkout/${order.checkoutToken}`, {
        headers: { "accept-language": "en-US,en;q=0.9,zh-CN;q=0.7" },
      });
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers.get("vary"), "Accept-Language");
      const html = await htmlRes.text();
      assert.ok(html.includes('<html lang="en">'));
      assert.ok(html.includes("<title>ENH-001 | Global Shop Checkout</title>"));
      assert.ok(
        html.includes(
          `<link rel="icon" type="image/png" href="/api/public/v1/checkouts/${order.checkoutToken}/logo.png?v=${expectedVersion}">`,
        ),
      );

      // Canonical 404 checkout negotiates Accept-Language consistently with rejection pages.
      const missingToken = `pct1_${"A".repeat(43)}`;
      const missingRes = await app.request(`/checkout/${missingToken}`, {
        headers: { "accept-language": "en-US,en;q=0.9" },
      });
      assert.equal(missingRes.status, 404);
      const missingHtml = await missingRes.text();
      assert.ok(missingHtml.includes('<html lang="en">'));
      assert.ok(missingHtml.includes("Order not found"));

      // Removing logo causes logo endpoint to return 404.
      f.sites.update(
        site.clientId,
        {
          revision: updatedSite.revision,
          configuration: {
            ...updatedSite.configuration,
            policy: {
              ...updatedSite.configuration.policy,
              display: {
                ...updatedSite.configuration.policy.display,
                checkout_logo_png_base64: null,
              },
            },
          },
        },
        { actorId: "admin" },
      );
      const removedLogoRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/logo.png`,
      );
      assert.equal(removedLogoRes.status, 404);
    } finally {
      f.close();
    }
  });

  it("strips legacy boolean checkout_show_qr_tools while rejecting malformed values", () => {
    const parsed = siteDisplaySchema.parse({
      checkout_name: "老版本站点",
      checkout_help_url: null,
      checkout_show_product_name: true,
      checkout_show_qr_tools: false,
    });
    assert.equal("checkout_show_qr_tools" in parsed, false);
    assert.equal(parsed.checkout_name, "老版本站点");

    const invalid = siteDisplaySchema.safeParse({
      checkout_name: "异常站点",
      checkout_help_url: null,
      checkout_show_product_name: true,
      checkout_show_qr_tools: "invalid",
    });
    assert.equal(invalid.success, false);
  });

  it("suppresses public adjustment_hint when checkout_show_amount_adjustment is false", () => {
    const projected = siteDisplayToPublic(
      siteDisplaySchema.parse({
        checkout_name: "演示站",
        checkout_help_url: null,
        checkout_show_brand: false,
        checkout_show_product_name: true,
        checkout_show_amount_adjustment: false,
        checkout_adjustment_hint: "已微调 +{offset}",
      }),
    );
    assert.equal(projected.show_brand, false);
    assert.equal(projected.show_amount_adjustment, false);
    assert.equal(projected.adjustment_hint, null);

    const defaulted = siteDisplayToPublic(
      siteDisplaySchema.parse({
        checkout_name: "默认展示品牌站",
        checkout_help_url: null,
        checkout_show_product_name: true,
      }),
    );
    assert.equal(defaulted.show_brand, true);
  });

  it("rejects structurally intact PNG logos whose IDAT stream cannot be inflated", () => {
    const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 32, false);
    ihdrView.setUint32(4, 32, false);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const fakePng = Buffer.concat([
      Buffer.from(signature),
      Buffer.from(pngChunk("IHDR", ihdr)),
      Buffer.from(pngChunk("IDAT", Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))),
      Buffer.from(pngChunk("IEND", new Uint8Array(0))),
    ]).toString("base64");

    const parsed = siteDisplaySchema.safeParse({
      checkout_name: "损坏 Logo 站点",
      checkout_help_url: null,
      checkout_show_product_name: true,
      checkout_logo_png_base64: fakePng,
    });
    assert.equal(parsed.success, false);
  });

  it("preserves the pre-migration backup, historical order, and display contract from v52", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-display-migration-"));
    const databasePath = join(directory, "database.sqlite3");
    const now = 2_000_000_000_000;
    try {
      const clientId = "site_v52";
      let orderId: string;
      const legacy = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true, readBigInts: true });
      try {
        legacy.exec(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            checksum TEXT NOT NULL,
            applied_at INTEGER NOT NULL
          );
        `);
        const insertMigration = legacy.prepare(
          "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
        );
        for (const migration of migrations) {
          if (migration.version > 52) continue;
          legacy.exec("BEGIN IMMEDIATE");
          try {
            legacy.exec(migration.sql);
            insertMigration.run(migration.version, migration.name, migrationChecksum(migration), now);
            legacy.exec("COMMIT");
          } catch (error) {
            legacy.exec("ROLLBACK");
            throw error;
          }
        }
        legacy.prepare(
          "INSERT INTO checkout_token_keys(key_version, key_material, activated_at, retired_at) VALUES (1, ?, ?, NULL)",
        ).run(randomBytes(32), now);
        const owner = {
          instanceId: () => "11111111-1111-4111-8111-111111111111",
          read: <T>(fn: (c: DatabaseSync) => T) => fn(legacy),
          write: <T>(fn: (c: DatabaseSync) => T) => {
            legacy.exec("BEGIN IMMEDIATE");
            try {
              const result = fn(legacy);
              legacy.exec("COMMIT");
              return result;
            } catch (error) {
              legacy.exec("ROLLBACK");
              throw error;
            }
          },
        };
        seedFixedSite(owner as unknown as AppDatabase, clientId, now);
        legacy.prepare("UPDATE sites SET revision = revision + 1, configuration = json_remove(configuration, '$.policy.orders.amount_offset_direction') WHERE client_id = ?").run(clientId);
        const store = new OrderStore(owner, () => now);
        const codePayload = "https://qr.alipay.com/historical-amount";
        const providerAccountKey = "primary";
        store.syncCollectionProfile({ codePayload, providerAccountKey,
          ...fingerprintCollectionCodeProfile(codePayload, providerAccountKey) });
        const request = createOrderRequestSchema.parse({
          idempotency_key: "before", merchant_order_no: "before", amount_cents: 1000, product_name: "旧订单",
        });
        const order = store.createOrder({ apiClientId: clientId, request,
          idempotencyKeyDigest: digestIdempotencyKey(clientId, request.idempotency_key),
          requestFingerprint: fingerprintCreateOrderRequest(request),
          ttlMilliseconds: 300_000, amountOffsetMaximumCents: 99 });
        assert.equal(order.kind, "created");
        if (order.kind !== "created") assert.fail("expected historical order");
        orderId = order.aggregate.order.orderId;
        assert.equal(order.aggregate.order.payableAmountCents, 1001);
      } finally {
        legacy.close();
      }

      const upgraded = await AppDatabase.open(databasePath, {
        masterKey: randomBytes(32),
      });
      try {
        const newestVersion = Number(
          (upgraded.read((connection) =>
            connection.prepare("SELECT max(version) AS version FROM schema_migrations").get(),
          ) as { version: bigint }).version,
        );
        assert.equal(newestVersion, 53);
        const historical = new OrderStore(upgraded, () => now).orderById(clientId, orderId);
        assert.equal(historical?.order.payableAmountCents, 1001);
        assert.equal(historical?.order.checkoutStatus, "OPEN");
        const violations = upgraded.read((db) => db.prepare("PRAGMA foreign_key_check").all());
        assert.deepEqual(violations, []);
        assert.equal(newestVersion, DATABASE_COMPATIBILITY.maximum);
        const schemaMarker = upgraded.read((connection) =>
          connection.prepare("SELECT value FROM system_metadata WHERE key = 'site_display_schema_version'").get(),
        ) as { value: string } | undefined;
        assert.equal(schemaMarker?.value, "2");
        assert.equal(
          existsSync(`${databasePath}.pre-migration-v52-to-v${DATABASE_COMPATIBILITY.maximum}.sqlite3`),
          true,
        );
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
