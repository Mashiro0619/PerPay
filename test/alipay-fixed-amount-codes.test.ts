import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { AlipayAccountView } from "../src/alipay-accounts/model.ts";
import { AppDatabase } from "../src/database/database.ts";
import {
  BASELINE_V55_MIGRATION,
  BASELINE_V56_MIGRATION,
  UPGRADE_MIGRATIONS,
  migrationChecksum,
} from "../src/database/migrations.ts";
import { createApp } from "../src/http/app.ts";
import { renderCollectionCodeSvg } from "../src/http/web/collection-code.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { siblingProviderAccountKeys } from "../src/reconciliation/payment-identity.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { parseCheckoutPayload } from "../src/shared/checkout-view.ts";
import type { SitePolicy } from "../src/sites/model.ts";
import { keyMaster, privatePem, platformPem } from "./application-key-fixture.ts";
import { readCheckoutInitial } from "./checkout-view-fixture.ts";
import { createConfiguredHttpServices, HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";
import { APP_LEASE_DDL, createV1Database } from "./v1-schema-fixture.ts";

type PaymentFixture = Awaited<ReturnType<typeof createSitePaymentFixture>>;

function schemaCatalog(connection: DatabaseSync): string {
  return JSON.stringify(
    connection
      .prepare(
        `SELECT type, name, tbl_name AS table_name, sql
           FROM sqlite_schema
          WHERE sql IS NOT NULL
            AND name NOT GLOB 'sqlite_*'
            AND name != 'schema_migrations'
          ORDER BY type, name`,
      )
      .all(),
  );
}

function accountEdit(account: AlipayAccountView, patch: Record<string, unknown> = {}) {
  return {
    revision: account.revision,
    name: account.name,
    enabled: account.enabled,
    code_payload: account.code_payload,
    environment: "PRODUCTION" as const,
    app_id: account.app_id,
    platform_public_key: account.platform_public_key,
    ...patch,
  };
}

async function updateDefaultFixedCodes(
  fixture: PaymentFixture,
  fixedAmountCodes: readonly { readonly amount_cents: number; readonly code_payload: string }[],
  extra: Record<string, unknown> = {},
) {
  const accounts = fixture.settings.accountService()!;
  const current = accounts.get("default");
  return accounts.update("default", accountEdit(current, {
    fixed_amount_codes: fixedAmountCodes,
    ...extra,
  }), { actorId: "admin" });
}

function bulkFixedAmountCodes(count: number, prefix: string, suffixLength = 300): Array<{ amount_cents: number; code_payload: string }> {
  return Array.from({ length: count }, (_, index) => {
    const ordinal = index + 1;
    return {
      amount_cents: ordinal * 100,
      code_payload: `https://qr.alipay.com/${prefix}-${String(ordinal).padStart(3, "0")}-${"a".repeat(suffixLength)}`,
    };
  });
}

function setOrderPolicy(fixture: PaymentFixture, orders: Partial<SitePolicy["orders"]>): void {
  const site = fixture.sites.get("default")!;
  fixture.sites.update("default", {
    revision: site.revision,
    configuration: {
      ...site.configuration,
      policy: {
        ...site.configuration.policy,
        orders: { ...site.configuration.policy.orders, ...orders },
      },
    },
  }, { actorId: "admin" });
}

function orderProfile(fixture: PaymentFixture, orderId: string): {
  readonly profileId: string;
  readonly fixedAmountCents: number | null;
  readonly codePayload: string;
} {
  const row = fixture.database.read((db) => db.prepare(
    `SELECT orders.collection_profile_id, orders.collection_code_fixed_amount_cents, profile.code_payload
       FROM payment_orders AS orders
       JOIN collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
      WHERE orders.order_id = ?`,
  ).get(orderId)) as {
    collection_profile_id: string;
    collection_code_fixed_amount_cents: bigint | number | null;
    code_payload: string;
  };
  return {
    profileId: row.collection_profile_id,
    fixedAmountCents: row.collection_code_fixed_amount_cents === null
      ? null
      : Number(row.collection_code_fixed_amount_cents),
    codePayload: row.code_payload,
  };
}

async function createAdminHttp(fixture: PaymentFixture, dependencies: Record<string, unknown> = {}) {
  const accounts = fixture.settings.accountService()!;
  const app = createApp({
    ...fixture,
    alipayAccounts: accounts,
    startedAt: new Date(0),
    ...dependencies,
  });
  const session = await fixture.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const headers = {
    cookie: `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}`,
    "x-csrf-token": session.csrfToken,
    origin: fixture.config.publicOrigin,
    "content-type": "application/json",
  };
  const request = (path: string, method = "GET", body?: unknown) => app.request("/api/admin/v1/" + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { app, accounts, headers, request };
}

function providerTimestamp(value: number): string {
  return new Date(value + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

function createLedgerCredit(
  ledger: LedgerStore,
  input: {
    readonly providerAccountKey: string;
    readonly externalEventId: string;
    readonly amountCents: number;
    readonly occurredAt: number;
    readonly observedAt: number;
  },
): string {
  const run = ledger.startIngestRun({
    providerAccountKey: input.providerAccountKey,
    pageSize: 100,
    start: providerTimestamp(input.occurredAt - 10_000),
    end: providerTimestamp(input.occurredAt + 10_000),
    now: input.observedAt,
  });
  const amount = (input.amountCents / 100).toFixed(2);
  const detail = {
    accountLogId: input.externalEventId,
    occurredAt: providerTimestamp(input.occurredAt),
    amount,
    direction: "CREDIT" as const,
    alipayOrderNo: "platform-" + input.externalEventId,
    merchantOrderNo: null,
    transMemo: null,
    otherAccount: null,
    raw: { account_log_id: input.externalEventId, amount },
  };
  const recorded = ledger.recordPage({
    ingestRunId: run.ingestRunId,
    page: { pageNo: 1, pageSize: 100, totalSize: 1, hasMore: false, details: [detail] },
    evidence: {
      httpStatus: 200,
      headers: {},
      body: JSON.stringify(detail),
      traceId: "fixed-code-test",
      signatureVerified: true,
    },
    now: input.observedAt,
  });
  assert.notEqual(recorded.kind, "variant");
  if (recorded.kind === "variant") throw new Error("unexpected page variant");
  const normalized = recorded.normalized[0];
  assert.equal(normalized?.kind, "created");
  if (normalized?.kind !== "created") throw new Error("expected new ledger entry");
  ledger.completeIngestRun({ ingestRunId: run.ingestRunId, now: input.observedAt + 1 });
  return normalized.entry.ledgerEntryId;
}

describe("fixed amount collection codes (schema v56)", () => {
  it("upgrades real v54 and v55 databases to the identical v56 catalog without changing published migrations", async () => {
    const fresh = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
    let freshCatalog: string;
    try {
      fresh.exec(APP_LEASE_DDL);
      fresh.exec(BASELINE_V56_MIGRATION.sql);
      freshCatalog = schemaCatalog(fresh);
      const guard = fresh.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_fixed_code_amount_guard'",
      ).get() as { sql: string } | undefined;
      assert.match(guard?.sql ?? "", /fixed amount code must match payable_amount_cents/);
      const immutable = fresh.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'payment_orders_fixed_code_amount_immutable'",
      ).get() as { sql: string } | undefined;
      assert.match(immutable?.sql ?? "", /fixed amount code snapshot is immutable/);
      const table = fresh.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_account_fixed_codes'",
      ).get() as { sql: string } | undefined;
      assert.match(table?.sql ?? "", /PRIMARY KEY \(account_id, amount_cents\)/);
    } finally {
      fresh.close();
    }

    assert.equal(migrationChecksum(UPGRADE_MIGRATIONS.find(migration => migration.version === 55)!),
      "a307dd72582b3da2003af9d62d15a80b2e4a80ecb84f4a6feea37dd4083cb21b");
    assert.equal(migrationChecksum(BASELINE_V55_MIGRATION),
      "018e1d1bbe3ff61d3173d6f3812a441e1a48276bd120451afa5e0b47f3ef9f1d");

    const directory = mkdtempSync(join(tmpdir(), "perpay-v56-upgrade-"));
    try {
      const v54Path = join(directory, "v54.sqlite3");
      createV1Database(v54Path, { schemaVersion: 54 }).owner.close();
      const upgraded54 = await AppDatabase.open(v54Path, { masterKey: keyMaster });
      try {
        assert.equal(upgraded54.read(schemaCatalog), freshCatalog);
        assert.equal(upgraded54.integrityCheck().ok, true);
        assert.equal(upgraded54.read(db => Number(db.prepare(
          "SELECT max(version) AS version FROM schema_migrations",
        ).get()!.version)), 56);
      } finally {
        upgraded54.close();
      }

      const v55Path = join(directory, "v55.sqlite3");
      const legacy55 = createV1Database(v55Path, { schemaVersion: 54 });
      try {
        const migration55 = UPGRADE_MIGRATIONS.find(migration => migration.version === 55)!;
        legacy55.connection.exec(migration55.sql);
        legacy55.connection.prepare(
          "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        ).run(55, migration55.name, migrationChecksum(migration55));
      } finally {
        legacy55.owner.close();
      }
      const upgraded55 = await AppDatabase.open(v55Path, { masterKey: keyMaster });
      try {
        assert.equal(upgraded55.read(schemaCatalog), freshCatalog);
        assert.equal(upgraded55.integrityCheck().ok, true);
        assert.equal(upgraded55.read(db => Number(db.prepare(
          "SELECT max(version) AS version FROM schema_migrations",
        ).get()!.version)), 56);
      } finally {
        upgraded55.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("stores sorted fixed codes, validates duplicates, audits amounts without payloads and cleans up deleted accounts", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const { accounts, request } = await createAdminHttp(fixture);
      const initial = accounts.get("default");
      assert.deepEqual(initial.fixed_amount_codes, []);

      const created = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(initial, {
        fixed_amount_codes: [
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/fixed-1000" },
        ],
      }));
      assert.equal(created.status, 200);
      let updated = (await created.json() as { data: AlipayAccountView }).data;
      assert.deepEqual(updated.fixed_amount_codes, [
        { amount_cents: 1000, code_payload: "https://qr.alipay.com/fixed-1000" },
        { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
      ]);
      assert.deepEqual(accounts.get(initial.id).fixed_amount_codes, updated.fixed_amount_codes);

      // Omitting fixed_amount_codes keeps the existing set.
      const renamed = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, { name: "重命名账号" }));
      assert.equal(renamed.status, 200);
      updated = (await renamed.json() as { data: AlipayAccountView }).data;
      assert.deepEqual(updated.fixed_amount_codes, [
        { amount_cents: 1000, code_payload: "https://qr.alipay.com/fixed-1000" },
        { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000" },
      ]);

      // Duplicate amounts and duplicate code IDs are rejected with actionable field errors.
      for (const fixedAmountCodes of [
        [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/duplicate-amount-a" },
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/duplicate-amount-b" },
        ],
        [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/dup-code" },
          { amount_cents: 2000, code_payload: "https://qr.alipay.com/dup-code?t=1" },
        ],
        [
          { amount_cents: 1000, code_payload: `${updated.code_payload}?t=1` },
        ],
      ]) {
        const rejected = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, { fixed_amount_codes: fixedAmountCodes }));
        assert.equal(rejected.status, 422);
        const body = await rejected.json() as { error: { code: string; fields: Record<string, string> } };
        assert.equal(body.error.code, "settings_validation_failed");
        assert.ok(body.error.fields.fixed_amount_codes, JSON.stringify(body));
      }
      assert.equal(accounts.get(initial.id).revision, updated.revision);

      // Cross-account code_id reuse is rejected for both general and fixed code fields.
      const accountBResponse = await request("alipay-accounts", "POST", {
        name: "账号 B",
        code_payload: "https://qr.alipay.com/account-b-general",
        operation_id: randomUUID(),
      });
      assert.equal(accountBResponse.status, 201);
      const accountB = (await accountBResponse.json() as { data: AlipayAccountView }).data;
      assert.ok(accountB.id);

      const fixedVsOtherGeneral = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, {
        fixed_amount_codes: [{ amount_cents: 1000, code_payload: `${accountB.code_payload}?from=fixed` }],
      }));
      assert.equal(fixedVsOtherGeneral.status, 422);
      assert.ok((await fixedVsOtherGeneral.json() as { error: { fields: Record<string, string> } }).error.fields.fixed_amount_codes);

      const accountBWithFixed = await request(`alipay-accounts/${accountB.id}`, "PUT", accountEdit(accountB, {
        fixed_amount_codes: [{ amount_cents: 1000, code_payload: "https://qr.alipay.com/account-b-fixed" }],
      }));
      assert.equal(accountBWithFixed.status, 200);
      const fixedVsOtherFixed = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, {
        fixed_amount_codes: [{ amount_cents: 2000, code_payload: "https://qr.alipay.com/account-b-fixed?from=fixed" }],
      }));
      assert.equal(fixedVsOtherFixed.status, 422);
      assert.ok((await fixedVsOtherFixed.json() as { error: { fields: Record<string, string> } }).error.fields.fixed_amount_codes);

      const createWithDuplicateFixed = await request("alipay-accounts", "POST", {
        name: "账号 C",
        fixed_amount_codes: [{ amount_cents: 1000, code_payload: `${accountB.code_payload}?from=fixed` }],
        operation_id: randomUUID(),
      });
      assert.equal(createWithDuplicateFixed.status, 422);
      assert.ok((await createWithDuplicateFixed.json() as { error: { fields: Record<string, string> } }).error.fields.fixed_amount_codes);

      const generalVsOtherGeneral = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, {
        code_payload: `${accountB.code_payload}?from=general`,
      }));
      assert.equal(generalVsOtherGeneral.status, 422);
      const generalConflictBody = await generalVsOtherGeneral.json() as { error: { fields: Record<string, string> } };
      assert.match(generalConflictBody.error.fields.code_payload!, /这个收款码已用于/);

      const generalVsOtherFixed = await request("alipay-accounts", "POST", {
        name: "账号 E",
        code_payload: `${updated.fixed_amount_codes[0]!.code_payload}?from=general`,
        operation_id: randomUUID(),
      });
      assert.equal(generalVsOtherFixed.status, 422);
      assert.match((await generalVsOtherFixed.json() as { error: { fields: Record<string, string> } }).error.fields.code_payload!, /固定金额收款码/);

      // Creation retries bind the normalized fixed-code set; changed payloads conflict.
      const replayOperationId = randomUUID();
      const replayPayload = {
        operation_id: replayOperationId,
        name: "固额码重放账号",
        code_payload: "https://qr.alipay.com/replay-general",
        fixed_amount_codes: [
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/replay-fixed-5000" },
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/replay-fixed-1000" },
        ],
      };
      const replayCreated = await request("alipay-accounts", "POST", replayPayload);
      assert.equal(replayCreated.status, 201);
      const replayAccount = (await replayCreated.json() as { data: AlipayAccountView }).data;
      const replaySorted = await request("alipay-accounts", "POST", {
        ...replayPayload,
        fixed_amount_codes: [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/replay-fixed-1000" },
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/replay-fixed-5000" },
        ],
      });
      assert.equal(replaySorted.status, 201);
      assert.equal((await replaySorted.json() as { data: AlipayAccountView }).data.id, replayAccount.id);
      const replayConflict = await request("alipay-accounts", "POST", {
        ...replayPayload,
        fixed_amount_codes: [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/replay-fixed-changed" },
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/replay-fixed-5000" },
        ],
      });
      assert.equal(replayConflict.status, 409);
      assert.equal((await replayConflict.json() as { error: { code: string } }).error.code, "alipay_account_creation_conflict");

      // Replacement keeps only the supplied sorted set.
      const replaced = await request(`alipay-accounts/${initial.id}`, "PUT", accountEdit(updated, {
        fixed_amount_codes: [
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/fixed-5000-new" },
          { amount_cents: 2000, code_payload: "https://qr.alipay.com/fixed-2000-new" },
        ],
      }));
      assert.equal(replaced.status, 200);
      updated = (await replaced.json() as { data: AlipayAccountView }).data;
      assert.deepEqual(updated.fixed_amount_codes.map(code => code.amount_cents), [2000, 5000]);

      // Unused account deletion removes fixed code rows and remains integrity-clean.
      const createdAuditAccount = await request("alipay-accounts", "POST", {
        name: "审计固额账号",
        code_payload: "https://qr.alipay.com/audit-general",
        fixed_amount_codes: [
          { amount_cents: 5000, code_payload: "https://qr.alipay.com/audit-secret-5000" },
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/audit-secret-1000" },
        ],
        operation_id: randomUUID(),
      });
      assert.equal(createdAuditAccount.status, 201);
      const auditAccount = (await createdAuditAccount.json() as { data: AlipayAccountView }).data;
      assert.deepEqual(auditAccount.fixed_amount_codes.map(code => code.amount_cents), [1000, 5000]);

      const auditRows = fixture.database.read((db) => db.prepare(
        `SELECT events.action, events.details_json, context.context_json
           FROM audit_events AS events
           LEFT JOIN audit_event_context AS context USING(event_id)
          WHERE events.subject_type = 'alipay_account'
          ORDER BY events.sequence`,
      ).all()) as Array<{ action: string; details_json: string; context_json: string | null }>;
      const serializedAudit = JSON.stringify(auditRows);
      for (const secret of ["audit-secret-1000", "audit-secret-5000", "fixed-5000-new", "fixed-2000-new", "replay-fixed-1000", "replay-fixed-5000"]) {
        assert.equal(serializedAudit.includes(secret), false, `audit leaked ${secret}`);
      }
      const createdContext = auditRows
        .map(row => row.context_json)
        .filter((value): value is string => typeof value === "string" && value.includes("audit-secret") === false && value.includes("fixed_amount_code_amounts"))
        .map(value => JSON.parse(value) as { changes: Array<{ field: string; kind: string; after?: unknown }> })
        .find(context => context.changes.some(change => change.field === "fixed_amount_code_amounts" && (change.after as { count: number }).count === 2));
      assert.ok(createdContext?.["changes"].some(change => change.field === "fixed_amount_code_amounts" && change.kind === "value"));

      const deleted = await request(`alipay-accounts/${auditAccount.id}`, "DELETE", { revision: auditAccount.revision });
      assert.equal(deleted.status, 204);
      assert.equal(fixture.database.read((db) => Number(db.prepare(
        "SELECT count(*) AS total FROM alipay_account_fixed_codes WHERE account_id = ?",
      ).get(auditAccount.id)!.total)), 0);
      assert.equal(fixture.database.integrityCheck().ok, true);

      // The integrity check detects invalid payloads and fixed rows left on soft-deleted accounts.
      fixture.database.write((db) => {
        db.prepare(`INSERT INTO alipay_account_fixed_codes(account_id, amount_cents, code_payload, created_at, updated_at)
          VALUES (?, 1234, 'not-a-payment-code', ?, ?)`).run(auditAccount.id, Date.now(), Date.now());
      });
      const damaged = fixture.database.integrityCheck();
      assert.equal(damaged.ok, false);
      assert.ok(damaged.domainViolations >= 2);
      fixture.database.write((db) => db.prepare(
        "DELETE FROM alipay_account_fixed_codes WHERE account_id = ?",
      ).run(auditAccount.id));
      assert.equal(fixture.database.integrityCheck().ok, true);
    } finally {
      fixture.close();
    }
  });

  it("uses a matching fixed-amount profile, falls back to the general code and keeps created orders immutable", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const generalCode = fixture.settings.accountService()!.get("default").code_payload!;
      setOrderPolicy(fixture, {
        allow_zero_amount_offset: true,
        amount_offset_mode: "INCREASE",
        amount_offset_maximum_cents: 9,
        amount_reuse_cooldown_seconds: 60,
        order_ttl_seconds: 300,
      });
      await updateDefaultFixedCodes(fixture, [
        { amount_cents: 3001, code_payload: "https://qr.alipay.com/fixed-3001" },
        { amount_cents: 1000, code_payload: "https://qr.alipay.com/fixed-1000" },
        { amount_cents: 2000, code_payload: "https://qr.alipay.com/fixed-2000" },
      ]);

      const serviceForSite = fixture.orders.forSite("default");
      const request = (name: string, amountCents: number) => createOrderRequestSchema.parse({
        idempotency_key: name,
        merchant_order_no: name,
        amount_cents: amountCents,
        product_name: "固额码测试",
      });
      const fixedOrder = serviceForSite.create(request("fixed-hit-1000", 1000)).order;
      assert.equal(fixedOrder.payableAmountCents, 1000);
      const fixedProfile = orderProfile(fixture, fixedOrder.orderId);
      assert.equal(fixedProfile.fixedAmountCents, 1000);
      assert.equal(fixedProfile.codePayload, "https://qr.alipay.com/fixed-1000");
      const fixedCheckout = serviceForSite.publicCheckout(fixedOrder.checkoutToken);
      assert.deepEqual(fixedCheckout.paymentInstructions, {
        payableAmountCents: 1000,
        currency: "CNY",
        collectionCodePayload: "https://qr.alipay.com/fixed-1000",
        fixedAmountCode: true,
      });

      const generalOrder = serviceForSite.create(request("fixed-fallback-5000", 5000)).order;
      assert.equal(generalOrder.payableAmountCents, 5000);
      const generalProfile = orderProfile(fixture, generalOrder.orderId);
      assert.equal(generalProfile.fixedAmountCents, null);
      assert.equal(generalProfile.codePayload, generalCode);
      const generalCheckout = serviceForSite.publicCheckout(generalOrder.checkoutToken);
      assert.equal(generalCheckout.paymentInstructions?.collectionCodePayload, generalCode);
      assert.equal(generalCheckout.paymentInstructions?.fixedAmountCode, false);

      setOrderPolicy(fixture, { allow_zero_amount_offset: false });
      const offsetFallback = serviceForSite.create(request("fixed-offset-fallback", 2000)).order;
      assert.equal(offsetFallback.payableAmountCents, 2001);
      const offsetFallbackProfile = orderProfile(fixture, offsetFallback.orderId);
      assert.equal(offsetFallbackProfile.fixedAmountCents, null);
      assert.equal(offsetFallbackProfile.codePayload, generalCode);
      assert.equal(serviceForSite.publicCheckout(offsetFallback.checkoutToken).paymentInstructions?.fixedAmountCode, false);

      const offsetHit = serviceForSite.create(request("fixed-offset-hit", 3000)).order;
      assert.equal(offsetHit.payableAmountCents, 3001);
      const offsetHitProfile = orderProfile(fixture, offsetHit.orderId);
      assert.equal(offsetHitProfile.fixedAmountCents, 3001);
      assert.equal(offsetHitProfile.codePayload, "https://qr.alipay.com/fixed-3001");
      assert.equal(serviceForSite.publicCheckout(offsetHit.checkoutToken).paymentInstructions?.fixedAmountCode, true);

      // Changing then removing the code never rewrites an existing order or its idempotent replay.
      await updateDefaultFixedCodes(fixture, [
        { amount_cents: 1000, code_payload: "https://qr.alipay.com/fixed-1000-replaced" },
      ]);
      const replayAfterEdit = serviceForSite.create(request("fixed-hit-1000", 1000));
      assert.equal(replayAfterEdit.created, false);
      assert.equal(replayAfterEdit.order.orderId, fixedOrder.orderId);
      const afterEditProfile = orderProfile(fixture, fixedOrder.orderId);
      assert.equal(afterEditProfile.profileId, fixedProfile.profileId);
      assert.equal(afterEditProfile.codePayload, "https://qr.alipay.com/fixed-1000");
      assert.equal(serviceForSite.publicCheckout(fixedOrder.checkoutToken).paymentInstructions?.collectionCodePayload,
        "https://qr.alipay.com/fixed-1000");
      assert.equal(serviceForSite.publicCheckout(fixedOrder.checkoutToken).paymentInstructions?.fixedAmountCode, true);

      await updateDefaultFixedCodes(fixture, []);
      const replayAfterDelete = serviceForSite.create(request("fixed-hit-1000", 1000));
      assert.equal(replayAfterDelete.created, false);
      assert.equal(replayAfterDelete.order.orderId, fixedOrder.orderId);
      assert.equal(serviceForSite.publicCheckout(fixedOrder.checkoutToken).paymentInstructions?.collectionCodePayload,
        "https://qr.alipay.com/fixed-1000");
      assert.equal(serviceForSite.publicCheckout(fixedOrder.checkoutToken).paymentInstructions?.fixedAmountCode, true);
      assert.deepEqual(orderProfile(fixture, fixedOrder.orderId), fixedProfile);
      assert.equal(fixture.database.integrityCheck().ok, true);
    } finally {
      fixture.close();
    }
  });

  it("auto-settles a fixed-code order and feeds fixed code identities into paymentSources", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const accounts = fixture.settings.accountService()!;
      const fixedPayload = "https://qr.alipay.com/fixed-cross-account";
      await updateDefaultFixedCodes(fixture, [{ amount_cents: 1001, code_payload: fixedPayload }]);
      const fixedOrder = fixture.orders.forSite("default").create(createOrderRequestSchema.parse({
        idempotency_key: "fixed-reconcile-order",
        merchant_order_no: "fixed-reconcile-order",
        amount_cents: 1000,
        product_name: "固额码自动对账",
      })).order;
      assert.equal(fixedOrder.payableAmountCents, 1001);
      assert.equal(fixture.orders.publicCheckout(fixedOrder.checkoutToken).paymentInstructions?.fixedAmountCode, true);

      const ledger = new LedgerStore(fixture.database);
      const reconciliation = new ReconciliationStore(fixture.database);
      const occurredAt = Math.ceil((Math.max(Date.now(), fixedOrder.createdAt) + 1_000) / 1_000) * 1_000;
      const observedAt = occurredAt + 1_000;
      const firstEntry = createLedgerCredit(ledger, {
        providerAccountKey: "primary",
        externalEventId: "fixed-code-shared-payment",
        amountCents: fixedOrder.payableAmountCents,
        occurredAt,
        observedAt,
      });
      const settled = reconciliation.reconcileEntry(firstEntry, observedAt + 10);
      assert.equal(settled.kind, "auto_settled");
      assert.equal(settled.orderId, fixedOrder.orderId);
      assert.equal(fixture.orders.forSite("default").get(fixedOrder.orderId).payment.status, "CONFIRMED");

      // Change the application and remove the fixed code, then configure the same code ID on another account.
      const defaultAccount = accounts.get("default");
      const switched = await accounts.update("default", accountEdit(defaultAccount, {
        app_id: "2026000000000099",
        fixed_amount_codes: [],
      }), { actorId: "admin" });
      assert.notEqual(switched.provider_account_key, "primary");
      const secondAccount = await accounts.create({
        name: "第二固额账号",
        app_id: "2026000000000100",
        code_payload: "https://qr.alipay.com/account-b-general",
        fixed_amount_codes: [{ amount_cents: 1001, code_payload: fixedPayload }],
        private_key: privatePem,
        platform_public_key: platformPem,
      }, { actorId: "admin" });
      assert.ok(secondAccount.provider_account_key);
      const secondSite = fixture.sites.create({
        operation_id: randomUUID(),
        configuration: {
          name: "第二网站",
          accepting_orders: true,
          notifications_enabled: false,
          notification_origin: null,
          return_origin: null,
          collection: { mode: "FIXED", accounts: [{ account_id: secondAccount.id, weight: 1 }] },
          policy: fixture.sites.defaults().policy,
        },
      }, { actorId: "admin" });
      const secondOrder = fixture.orders.forSite(secondSite.clientId).create(createOrderRequestSchema.parse({
        idempotency_key: "fixed-second-order",
        merchant_order_no: "fixed-second-order",
        amount_cents: 1000,
        product_name: "跨账号固额码",
      })).order;
      assert.equal(secondOrder.payableAmountCents, 1001);
      assert.equal(fixture.orders.publicCheckout(secondOrder.checkoutToken).paymentInstructions?.collectionCodePayload, fixedPayload);

      const secondProviderKey = secondAccount.provider_account_key!;
      const siblingKeys = fixture.database.read((db) => siblingProviderAccountKeys(db, secondProviderKey));
      assert.ok(siblingKeys.includes("primary"), `fixed code ID must link the original source: ${siblingKeys.join(",")}`);

      const occurredAtB = Math.ceil((Math.max(Date.now(), secondOrder.createdAt) + 1_000) / 1_000) * 1_000;
      const observedAtB = occurredAtB + 1_000;
      const duplicateEntry = createLedgerCredit(ledger, {
        providerAccountKey: secondProviderKey,
        externalEventId: "fixed-code-shared-payment",
        amountCents: secondOrder.payableAmountCents,
        occurredAt: occurredAtB,
        observedAt: observedAtB,
      });
      const duplicateResult = reconciliation.reconcileEntry(duplicateEntry, observedAtB + 10);
      assert.equal(duplicateResult.kind, "ignored");
      assert.equal(fixture.orders.forSite(secondSite.clientId).get(secondOrder.orderId).payment.status, "UNPAID");
      assert.equal(fixture.database.read((db) => Number(db.prepare(
        "SELECT count(*) AS total FROM payment_matches",
      ).get()!.total)), 1);
      assert.equal(fixture.database.integrityCheck().ok, true);
    } finally {
      fixture.close();
    }
  });

  it("exposes fixed_amount_code and the fixed payload through public checkout, qr.svg and SSR", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const fixedPayload = "https://qr.alipay.com/fixed-public-checkout";
      await updateDefaultFixedCodes(fixture, [{ amount_cents: 1001, code_payload: fixedPayload }]);
      const order = fixture.orders.forSite("default").create(createOrderRequestSchema.parse({
        idempotency_key: "fixed-http-order",
        merchant_order_no: "fixed-http-order",
        amount_cents: 1000,
        product_name: "固额码收银台",
      })).order;
      assert.equal(order.payableAmountCents, 1001);
      const now = fixture.now();
      const app = createApp({
        ...fixture,
        alipayAccounts: fixture.settings.accountService()!,
        startedAt: new Date(0),
        clock: () => now,
        ledgerHealth: () => ({
          enabled: true,
          state: "healthy" as const,
          inFlight: false,
          lastAttemptAt: now,
          lastSuccessAt: now,
          lastErrorCode: null,
          consecutiveFailures: 0,
        }),
        reconciliationHealth: () => ({
          enabled: true,
          state: "healthy" as const,
          inFlight: false,
          lastAttemptAt: now,
          lastSuccessAt: now,
          lastErrorCode: null,
          consecutiveFailures: 0,
          pendingOrders: 0,
          continuationPending: false,
        }),
      });
      const token = order.checkoutToken;
      const apiResponse = await app.request("/api/public/v1/checkouts/" + token);
      assert.equal(apiResponse.status, 200);
      const apiBody = await apiResponse.json() as {
        data: {
          payment_instructions: {
            payable_amount_cents: number;
            currency: string;
            collection_code_payload: string;
            fixed_amount_code: boolean;
          };
        };
      };
      assert.deepEqual(apiBody.data.payment_instructions, {
        payable_amount_cents: 1001,
        currency: "CNY",
        collection_code_payload: fixedPayload,
        fixed_amount_code: true,
      });
      const parsed = parseCheckoutPayload(apiBody);
      assert.equal(parsed.payment_instructions?.fixed_amount_code, true);
      assert.equal(parsed.payment_instructions?.collection_code_payload, fixedPayload);

      const qrResponse = await app.request(`/api/public/v1/checkouts/${token}/qr.svg`);
      assert.equal(qrResponse.status, 200);
      assert.equal(await qrResponse.text(), renderCollectionCodeSvg(fixedPayload));

      const page = await app.request("/checkout/" + token);
      assert.equal(page.status, 200);
      const html = await page.text();
      const initial = readCheckoutInitial(html);
      assert.equal(initial.checkout?.payment_instructions?.payable_amount_cents, 1001);
      assert.equal(initial.checkout?.payment_instructions?.fixed_amount_code, true);
      assert.equal(html.includes(fixedPayload), false);
    } finally {
      fixture.close();
    }
  });

  it("keeps the shared checkout parser defaulting fixed_amount_code to false", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-fixed-checkout-parser-"));
    const services = await createConfiguredHttpServices({
      directory,
      apiSecret: null,
      collectionCodePayload: "https://qr.alipay.com/parser-general",
    });
    try {
      const parsed = parseCheckoutPayload({
        data: {
          merchant_order_no: "parser-order",
          requested_amount_cents: 1000,
          currency: "CNY",
          product_name: "解析测试",
          return_url: null,
          payment_instructions: {
            payable_amount_cents: 1001,
            currency: "CNY",
            collection_code_payload: "https://qr.alipay.com/parser-general",
          },
          checkout: { status: "OPEN", expires_at: new Date(Date.now() + 60_000).toISOString(), closed_at: null },
          payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
          refund: { status: "NONE" },
        },
      });
      assert.equal(parsed.payment_instructions?.fixed_amount_code, false);
    } finally {
      services.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects updates to the fixed-amount order snapshot even when version advances", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      await updateDefaultFixedCodes(fixture, [
        { amount_cents: 1000, code_payload: "https://qr.alipay.com/immutable-fixed-1000" },
      ]);
      setOrderPolicy(fixture, { allow_zero_amount_offset: true, amount_offset_mode: "INCREASE" });
      const order = fixture.orders.forSite("default").create(createOrderRequestSchema.parse({
        idempotency_key: "immutable-fixed-snapshot",
        merchant_order_no: "immutable-fixed-snapshot",
        amount_cents: 1000,
        product_name: "固额快照不可变",
      })).order;
      assert.equal(order.payableAmountCents, 1000);
      assert.equal(orderProfile(fixture, order.orderId).fixedAmountCents, 1000);

      for (const changed of [null, 2000]) {
        assert.throws(() => fixture.database.write(db => {
          db.prepare("UPDATE payment_orders SET version = version + 1, collection_code_fixed_amount_cents = ? WHERE order_id = ?")
            .run(changed, order.orderId);
        }), /fixed amount code snapshot is immutable/);
      }
      assert.equal(orderProfile(fixture, order.orderId).fixedAmountCents, 1000);
      assert.equal(fixture.database.read(db => Number(db.prepare(
        "SELECT version FROM payment_orders WHERE order_id = ?",
      ).get(order.orderId)!.version)), 1);
      assert.equal(fixture.database.integrityCheck().ok, true);
    } finally {
      fixture.close();
    }
  });

  it("detects tampered fixed-code sets and mismatched order snapshots in integrity checks", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const { accounts, request } = await createAdminHttp(fixture);
      const initial = accounts.get("default");
      const insertFixed = (db: DatabaseSync, accountId: string, amountCents: number, payload: string) => {
        const now = Date.now();
        db.prepare(`INSERT INTO alipay_account_fixed_codes(account_id, amount_cents, code_payload, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)`).run(accountId, amountCents, payload, now, now);
      };
      const clearFixed = () => fixture.database.write(db => db.prepare("DELETE FROM alipay_account_fixed_codes").run());
      const assertDamaged = (label: string) => {
        const integrity = fixture.database.integrityCheck();
        assert.equal(integrity.ok, false, label);
        assert.ok(integrity.domainViolations >= 1, `${label}: domainViolations=${integrity.domainViolations}`);
      };

      assert.equal(fixture.database.integrityCheck().ok, true);

      fixture.database.write(db => {
        for (let index = 1; index <= 101; index += 1) {
          insertFixed(db, initial.id, index, `https://qr.alipay.com/integrity-bulk-${index}`);
        }
      });
      assertDamaged("more than 100 fixed codes");
      clearFixed();
      assert.equal(fixture.database.integrityCheck().ok, true);

      fixture.database.write(db => {
        insertFixed(db, initial.id, 100, "https://qr.alipay.com/integrity-same-id");
        insertFixed(db, initial.id, 200, "https://qr.alipay.com/integrity-same-id?from=duplicate");
      });
      assertDamaged("duplicate code id in one account");
      clearFixed();

      fixture.database.write(db => {
        insertFixed(db, initial.id, 100, `${initial.code_payload}?from=fixed`);
      });
      assertDamaged("fixed code conflicts with own general code");
      clearFixed();
      assert.equal(fixture.database.integrityCheck().ok, true);

      const otherResponse = await request("alipay-accounts", "POST", {
        name: "完整性校验二号账号",
        code_payload: "https://qr.alipay.com/integrity-other-general",
        operation_id: randomUUID(),
      });
      assert.equal(otherResponse.status, 201);
      const other = (await otherResponse.json() as { data: AlipayAccountView }).data;

      fixture.database.write(db => {
        insertFixed(db, initial.id, 100, "https://qr.alipay.com/integrity-cross-fixed");
        insertFixed(db, other.id, 200, "https://qr.alipay.com/integrity-cross-fixed?from=other");
      });
      assertDamaged("cross-account duplicate fixed code id");
      clearFixed();

      fixture.database.write(db => {
        insertFixed(db, initial.id, 100, `${other.code_payload}?from=fixed`);
      });
      assertDamaged("cross-account fixed and general code id conflict");
      clearFixed();
      assert.equal(fixture.database.integrityCheck().ok, true);

      await updateDefaultFixedCodes(fixture, [
        { amount_cents: 1001, code_payload: "https://qr.alipay.com/integrity-order-fixed" },
      ]);
      const order = fixture.orders.forSite("default").create(createOrderRequestSchema.parse({
        idempotency_key: "integrity-order-snapshot",
        merchant_order_no: "integrity-order-snapshot",
        amount_cents: 1000,
        product_name: "固额快照损坏订单",
      })).order;
      assert.equal(order.payableAmountCents, 1001);
      const triggers = fixture.database.read(db => db.prepare(
        `SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'
          AND name IN ('payment_orders_fixed_code_amount_immutable', 'payment_orders_version_step')`,
      ).all()) as Array<{ name: string; sql: string }>;
      assert.equal(triggers.length, 2);
      fixture.database.write(db => {
        db.exec("DROP TRIGGER payment_orders_fixed_code_amount_immutable");
        db.exec("DROP TRIGGER payment_orders_version_step");
        db.prepare("UPDATE payment_orders SET collection_code_fixed_amount_cents = ? WHERE order_id = ?")
          .run(2000, order.orderId);
      });
      assertDamaged("mismatched order fixed-amount snapshot");
      fixture.database.write(db => {
        db.prepare("UPDATE payment_orders SET collection_code_fixed_amount_cents = ? WHERE order_id = ?")
          .run(1001, order.orderId);
        for (const trigger of triggers) db.exec(trigger.sql);
      });
      assert.equal(fixture.database.integrityCheck().ok, true);
    } finally {
      fixture.close();
    }
  });

  it("accepts 100 fixed codes over 16 KiB through HTTP account POST and PUT and rejects bodies over 320 KiB", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const { request } = await createAdminHttp(fixture);
      const postBody = {
        name: "批量固额账号",
        code_payload: "https://qr.alipay.com/bulk-general",
        operation_id: randomUUID(),
        fixed_amount_codes: bulkFixedAmountCodes(100, "bulk-post"),
      };
      const postBytes = Buffer.byteLength(JSON.stringify(postBody), "utf8");
      assert.ok(postBytes > 16 * 1024, `POST body only ${postBytes} bytes`);
      assert.ok(postBytes < 320 * 1024, `POST body too large: ${postBytes} bytes`);
      const created = await request("alipay-accounts", "POST", postBody);
      assert.equal(created.status, 201);
      const account = (await created.json() as { data: AlipayAccountView }).data;
      assert.equal(account.fixed_amount_codes.length, 100);

      const putBody = accountEdit(account, {
        fixed_amount_codes: bulkFixedAmountCodes(100, "bulk-put", 290),
      });
      const putBytes = Buffer.byteLength(JSON.stringify(putBody), "utf8");
      assert.ok(putBytes > 16 * 1024, `PUT body only ${putBytes} bytes`);
      assert.ok(putBytes < 320 * 1024, `PUT body too large: ${putBytes} bytes`);
      const updated = await request(`alipay-accounts/${account.id}`, "PUT", putBody);
      assert.equal(updated.status, 200);
      assert.equal((await updated.json() as { data: AlipayAccountView }).data.fixed_amount_codes.length, 100);

      const oversizedPost = await request("alipay-accounts", "POST", {
        name: "超限请求",
        code_payload: null,
        operation_id: randomUUID(),
        padding: "x".repeat(330 * 1024),
      });
      assert.equal(oversizedPost.status, 413);
      assert.equal((await oversizedPost.json() as { error: { code: string } }).error.code, "request_body_too_large");

      const oversizedPut = await request(`alipay-accounts/${account.id}`, "PUT", {
        ...accountEdit(account),
        padding: "x".repeat(330 * 1024),
      });
      assert.equal(oversizedPut.status, 413);
      assert.equal((await oversizedPut.json() as { error: { code: string } }).error.code, "request_body_too_large");
    } finally {
      fixture.close();
    }
  });

  it("tracks same-amount fixed-code replacements with a redacted digest and never logs code links", async () => {
    const fixture = await createSitePaymentFixture();
    try {
      const { request } = await createAdminHttp(fixture);
      const created = await request("alipay-accounts", "POST", {
        name: "同额替换审计账号",
        code_payload: null,
        operation_id: randomUUID(),
        fixed_amount_codes: [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/audit-digest-old" },
        ],
      });
      assert.equal(created.status, 201);
      const account = (await created.json() as { data: AlipayAccountView }).data;
      const updated = await request(`alipay-accounts/${account.id}`, "PUT", accountEdit(account, {
        fixed_amount_codes: [
          { amount_cents: 1000, code_payload: "https://qr.alipay.com/audit-digest-new" },
        ],
      }));
      assert.equal(updated.status, 200);

      const rows = fixture.database.read(db => db.prepare(
        `SELECT events.action, events.details_json, context.context_json
           FROM audit_events AS events
           LEFT JOIN audit_event_context AS context USING(event_id)
          WHERE events.subject_type = 'alipay_account' AND events.subject_id = ?
          ORDER BY events.sequence`,
      ).all(account.id)) as Array<{ action: string; details_json: string; context_json: string | null }>;
      const serialized = JSON.stringify(rows);
      assert.equal(serialized.includes("qr.alipay.com"), false);
      for (const secret of ["audit-digest-old", "audit-digest-new"]) {
        assert.equal(serialized.includes(secret), false, `audit leaked ${secret}`);
      }
      type FixedSummary = {
        readonly count: number;
        readonly amounts: readonly number[];
        readonly fingerprints: readonly string[];
        readonly digest: string;
      };
      const changes = rows.flatMap(row => row.context_json
        ? (JSON.parse(row.context_json) as {
            changes: Array<{ field: string; kind: string; before?: unknown; after?: unknown }>;
          }).changes
        : []);
      const replacement = changes.find(change =>
        change.field === "fixed_amount_code_amounts" &&
        change.kind === "value" &&
        typeof (change.before as FixedSummary | undefined)?.digest === "string" &&
        typeof (change.after as FixedSummary | undefined)?.digest === "string" &&
        (change.before as FixedSummary).digest !== (change.after as FixedSummary).digest);
      assert.ok(replacement, "expected an audit diff for the replaced fixed code");
      const before = replacement.before as FixedSummary;
      const after = replacement.after as FixedSummary;
      assert.equal(before.count, 1);
      assert.deepEqual(before.amounts, [1000]);
      assert.equal(after.count, 1);
      assert.deepEqual(after.amounts, [1000]);
      assert.match(before.digest, /^[0-9a-f]{16}$/);
      assert.match(after.digest, /^[0-9a-f]{16}$/);
      assert.notEqual(before.digest, after.digest);
      assert.notDeepEqual(before.fingerprints, after.fingerprints);
    } finally {
      fixture.close();
    }
  });
});
