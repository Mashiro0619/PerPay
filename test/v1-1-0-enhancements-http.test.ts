import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createApp } from "../src/http/app.ts";
import { IdentityTransaction } from "../src/database/identity-store.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import {
  deriveBatchRedeliveryId,
  WebhookStore,
} from "../src/notifications/index.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { RuntimeController } from "../src/runtime/controller.ts";
import { siteDisplayToPublic } from "../src/shared/checkout-display.ts";
import { fingerprintSiteCreationPayload, siteDisplaySchema } from "../src/sites/model.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { recordLedgerEntry } from "./reconciliation-http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

function makeBackupFilename(id = randomUUID()): string {
  return `perpay.sqlite3.backup-2026-12-03T06-00-00.000Z-${id}.sqlite3`;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function beijingTimestamp(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

async function createAdminHarness(options: { readonly demoMode?: boolean } = {}) {
  const f = await createSitePaymentFixture();
  const ledger = new LedgerStore(f.database);
  const reconciliation = new ReconciliationStore(f.database);
  const webhookStore = new WebhookStore(f.database);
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
    ledger,
    reconciliation,
    webhookStore,
    ledgerHealth: healthy,
    reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }),
    startedAt: new Date(f.now()),
    clock: f.now,
    ...(options.demoMode ? { demoMode: true } : {}),
  });
  const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const cookie = `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}`;
  const writeHeaders = {
    cookie,
    "x-csrf-token": session.csrfToken,
    origin: f.config.publicOrigin,
    "content-type": "application/json",
  };
  return { f, ledger, reconciliation, webhookStore, app, cookie, writeHeaders, healthy };
}

describe("v1.1.0 pre-release enhancements (backend & HTTP)", () => {
  it("defaults checkout_show_locale_toggle to false everywhere, exposes it when enabled, and logs audit diffs", async () => {
    const { f, app } = await createAdminHarness();
    try {
      const defaults = f.sites.defaults();
      assert.equal(defaults.policy.display.checkout_show_locale_toggle, false);
      const { checkout_show_locale_toggle: _omitted, ...legacyDisplay } = defaults.policy.display;
      assert.equal(siteDisplaySchema.parse(legacyDisplay).checkout_show_locale_toggle, false);
      assert.equal(siteDisplayToPublic(defaults.policy.display).show_locale_toggle, false);

      const site = f.createSite("LocaleSite");
      assert.equal(site.configuration.policy.display.checkout_show_locale_toggle, false);

      const orderDefault = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "LOC-DEF-1",
          idempotency_key: "loc-def-1",
          amount_cents: 1200,
          product_name: "Default Locale Plan",
        }),
      ).order;

      const publicDefaultRes = await app.request(`/api/public/v1/checkouts/${orderDefault.checkoutToken}`);
      assert.equal(publicDefaultRes.status, 200);
      const publicDefault = (await publicDefaultRes.json()) as { data: { display: { show_locale_toggle: boolean } } };
      assert.equal(publicDefault.data.display.show_locale_toggle, false);

      const ssrDefaultRes = await app.request(`/checkout/${orderDefault.checkoutToken}`);
      assert.equal(ssrDefaultRes.status, 200);
      const ssrDefaultHtml = await ssrDefaultRes.text();
      assert.ok(ssrDefaultHtml.includes("&quot;show_locale_toggle&quot;:false"));

      // Enable locale toggle and verify public API, SSR, and audit change diff
      f.sites.update(
        site.clientId,
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            policy: {
              ...site.configuration.policy,
              display: {
                ...site.configuration.policy.display,
                checkout_show_locale_toggle: true,
              },
            },
          },
        },
        { actorId: "admin" },
      );

      const publicEnabledRes = await app.request(`/api/public/v1/checkouts/${orderDefault.checkoutToken}`);
      assert.equal(publicEnabledRes.status, 200);
      const publicEnabled = (await publicEnabledRes.json()) as { data: { display: { show_locale_toggle: boolean } } };
      assert.equal(publicEnabled.data.display.show_locale_toggle, true);

      const auditContextRow = f.database.read((conn) =>
        conn
          .prepare("SELECT context_json FROM audit_event_context ORDER BY rowid DESC LIMIT 1")
          .get() as { context_json: string } | undefined,
      );
      assert.ok(auditContextRow?.context_json.includes("display.checkout_show_locale_toggle"));
      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      f.close();
    }
  });

  it("streams verified backup downloads, audits download requests, validates sha256 & path safety, and blocks demo mode", async () => {
    const { f, app, cookie } = await createAdminHarness();
    try {
      mkdirSync(f.config.backupDir, { recursive: true });
      const fileName = makeBackupFilename();
      const payload = Buffer.from("SQLite format 3\0mock-backup-bytes-v1.1.0");
      const digest = sha256Hex(payload);
      writeFileSync(join(f.config.backupDir, fileName), payload);

      // Unauthenticated request is rejected
      const unauth = await app.request(`/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download`);
      assert.equal(unauth.status, 401);

      // Invalid filename / traversal rejected with 404
      const invalid = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent("not-a-backup.sqlite3")}/download`,
        { headers: { cookie } },
      );
      assert.equal(invalid.status, 404);
      assert.equal(((await invalid.json()) as { error: { code: string } }).error.code, "backup_not_found");

      const traversal = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent("../perpay.sqlite3")}/download`,
        { headers: { cookie } },
      );
      assert.equal(traversal.status, 404);

      // Invalid expected_sha256 query parameter rejected with 422
      const badQuery = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download?expected_sha256=nothex`,
        { headers: { cookie } },
      );
      assert.equal(badQuery.status, 422);

      // Mismatched expected_sha256 returns 409 backup_changed
      const mismatch = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download?expected_sha256=${"0".repeat(64)}`,
        { headers: { cookie } },
      );
      assert.equal(mismatch.status, 409);
      assert.equal(((await mismatch.json()) as { error: { code: string } }).error.code, "backup_changed");

      // Matching expected_sha256 streams exact bytes with security headers and writes permanent core audit
      const ok = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download?expected_sha256=${digest}`,
        { headers: { cookie } },
      );
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get("content-type"), "application/vnd.sqlite3");
      assert.equal(ok.headers.get("cache-control"), "no-store");
      assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
      assert.equal(ok.headers.get("content-disposition"), `attachment; filename="${fileName}"`);
      assert.equal(ok.headers.get("content-length"), String(payload.byteLength));
      const downloaded = Buffer.from(await ok.arrayBuffer());
      assert.deepEqual(downloaded, payload);

      const audit = f.database.read((conn) =>
        conn
          .prepare(
            "SELECT action, subject_type, subject_id, details_json FROM audit_events WHERE action = 'backup.download_requested'",
          )
          .all() as Array<{ action: string; subject_type: string; subject_id: string; details_json: string }>,
      );
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.subject_type, "backup");
      assert.equal(audit[0]?.subject_id, fileName);
      const details = JSON.parse(audit[0]!.details_json) as Record<string, unknown>;
      assert.equal(details.backup_name, fileName);
      assert.equal(details.backup_sha256, digest);
      assert.equal(details.backup_size_bytes, payload.byteLength);

      // Demo mode blocks backup download with 403 demo_read_only
      const demoApp = createApp({ ...f, startedAt: new Date(f.now()), clock: f.now, demoMode: true });
      const demoRes = await demoApp.request(
        `/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download`,
        { headers: { cookie } },
      );
      assert.equal(demoRes.status, 403);
      assert.equal(((await demoRes.json()) as { error: { code: string } }).error.code, "demo_read_only");
    } finally {
      f.close();
    }
  });

  it("closes OPEN+UNPAID orders as admin, releases amount slots, enforces idempotency & state guards, and writes a single audit event", async () => {
    const { f, ledger, reconciliation, app, writeHeaders } = await createAdminHarness();
    try {
      const site = f.createSite("CloseSite");
      const openOrder = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CLOSE-OPEN-1",
          idempotency_key: "close-open-1",
          amount_cents: 5000,
          product_name: "Closable Order",
        }),
      ).order;

      // Active amount slot exists before close
      const slotBefore = f.database.read((conn) =>
        conn
          .prepare("SELECT released_at, release_reason FROM amount_slots WHERE order_id = ?")
          .get(openOrder.orderId) as { released_at: number | null; release_reason: string | null } | undefined,
      );
      assert.equal(slotBefore?.released_at, null);

      // Close order as admin
      const operationId = randomUUID();
      const closeBody = { operation_id: operationId, reason: "买家取消下单" };
      const closeRes = await app.request(`/api/admin/v1/orders/${openOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify(closeBody),
      });
      assert.equal(closeRes.status, 200, await closeRes.clone().text());
      const closeJson = (await closeRes.json()) as {
        data: {
          order: { checkout: { status: string }; events: Array<{ event_type: string; details: Record<string, unknown> }> };
          replayed: boolean;
        };
      };
      assert.equal(closeJson.data.replayed, false);
      assert.equal(closeJson.data.order.checkout.status, "CLOSED");
      const closedEvent = closeJson.data.order.events.find((e) => e.event_type === "CHECKOUT_CLOSED");
      assert.equal(closedEvent?.details.reason, "admin_request");
      assert.equal(closedEvent?.details.actor_id, "admin");
      assert.equal(closedEvent?.details.admin_reason, "买家取消下单");
      assert.equal(closedEvent?.details.operation_id, operationId);

      // Amount slot was released automatically by trigger
      const slotAfter = f.database.read((conn) =>
        conn
          .prepare("SELECT released_at, release_reason FROM amount_slots WHERE order_id = ?")
          .get(openOrder.orderId) as { released_at: number | null; release_reason: string | null } | undefined,
      );
      assert.notEqual(slotAfter?.released_at, null);
      assert.equal(slotAfter?.release_reason, "CLOSED");

      // Single core audit event orders.checkout_closed recorded
      const auditsBeforeReplay = f.database.read((conn) =>
        conn
          .prepare(
            "SELECT actor_type, actor_id, details_json FROM audit_events WHERE action = 'orders.checkout_closed' AND subject_id = ?",
          )
          .all(openOrder.orderId) as Array<{ actor_type: string; actor_id: string | null; details_json: string }>,
      );
      assert.equal(auditsBeforeReplay.length, 1);
      assert.equal(auditsBeforeReplay[0]?.actor_type, "ADMIN");
      assert.equal(auditsBeforeReplay[0]?.actor_id, "admin");

      // Exact replay with same operation_id + reason returns 200 replayed: true without duplicate audit event
      const replayRes = await app.request(`/api/admin/v1/orders/${openOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify(closeBody),
      });
      assert.equal(replayRes.status, 200);
      assert.equal(((await replayRes.json()) as { data: { replayed: boolean } }).data.replayed, true);
      const auditsAfterReplay = f.database.read((conn) =>
        conn
          .prepare("SELECT count(*) AS count FROM audit_events WHERE action = 'orders.checkout_closed' AND subject_id = ?")
          .get(openOrder.orderId) as { count: number | bigint },
      );
      assert.equal(Number(auditsAfterReplay.count), 1);

      // Same operation_id with different reason returns 409 admin_operation_conflict
      const conflictRes = await app.request(`/api/admin/v1/orders/${openOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: operationId, reason: "不同理由" }),
      });
      assert.equal(conflictRes.status, 409);
      assert.equal(((await conflictRes.json()) as { error: { code: string } }).error.code, "admin_operation_conflict");

      // Different operation_id on already-closed order returns 409 order_already_closed
      const alreadyClosedRes = await app.request(`/api/admin/v1/orders/${openOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: randomUUID(), reason: "再次关闭" }),
      });
      assert.equal(alreadyClosedRes.status, 409);
      assert.equal(((await alreadyClosedRes.json()) as { error: { code: string } }).error.code, "order_already_closed");

      // Closing without a reason succeeds, replays idempotently without reason, and rejects mismatched replay reason
      const noReasonOrder = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CLOSE-NO-REASON-1",
          idempotency_key: "close-no-reason-1",
          amount_cents: 5500,
          product_name: "Closable Without Reason",
        }),
      ).order;
      const noReasonOpId = randomUUID();
      const noReasonRes = await app.request(`/api/admin/v1/orders/${noReasonOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: noReasonOpId }),
      });
      assert.equal(noReasonRes.status, 200, await noReasonRes.clone().text());
      const noReasonJson = (await noReasonRes.json()) as {
        data: {
          order: { checkout: { status: string }; events: Array<{ event_type: string; details: Record<string, unknown> }> };
          replayed: boolean;
        };
      };
      assert.equal(noReasonJson.data.replayed, false);
      assert.equal(noReasonJson.data.order.checkout.status, "CLOSED");
      const noReasonEvent = noReasonJson.data.order.events.find((e) => e.event_type === "CHECKOUT_CLOSED");
      assert.equal(noReasonEvent?.details.reason, "admin_request");
      assert.equal(noReasonEvent?.details.admin_reason, undefined);

      // Replay with empty/whitespace reason matches omitted reason idempotently
      const noReasonReplay = await app.request(`/api/admin/v1/orders/${noReasonOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: noReasonOpId, reason: "   " }),
      });
      assert.equal(noReasonReplay.status, 200);
      assert.equal(((await noReasonReplay.json()) as { data: { replayed: boolean } }).data.replayed, true);

      // Replay with a non-empty reason against an originally blank close returns 409 admin_operation_conflict
      const noReasonConflict = await app.request(`/api/admin/v1/orders/${noReasonOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: noReasonOpId, reason: "后补理由" }),
      });
      assert.equal(noReasonConflict.status, 409);
      assert.equal(((await noReasonConflict.json()) as { error: { code: string } }).error.code, "admin_operation_conflict");

      // Paid order returns 409 order_close_not_allowed
      const paidOrder = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CLOSE-PAID-1",
          idempotency_key: "close-paid-1",
          amount_cents: 6000,
          product_name: "Paid Order",
        }),
      ).order;
      const entry = recordLedgerEntry(
        ledger,
        { start: beijingTimestamp(f.now() - 60_000), end: beijingTimestamp(f.now() + 60_000) },
        randomUUID(),
        paidOrder.payableAmountCents,
        f.now() + 100,
        f.now() + 200,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );
      assert.equal(reconciliation.reconcileEntry(entry.ledgerEntryId, f.now() + 300).kind, "auto_settled");
      const paidCloseRes = await app.request(`/api/admin/v1/orders/${paidOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: randomUUID(), reason: "误关闭" }),
      });
      assert.equal(paidCloseRes.status, 409);
      assert.equal(((await paidCloseRes.json()) as { error: { code: string } }).error.code, "order_close_not_allowed");

      // Expired order returns 409 order_already_expired
      const expOrder = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CLOSE-EXP-1",
          idempotency_key: "close-exp-1",
          amount_cents: 7000,
          product_name: "Expired Order",
        }),
      ).order;
      f.setNow(expOrder.checkout.expiresAt + 1_000);
      const expCloseRes = await app.request(`/api/admin/v1/orders/${expOrder.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: randomUUID(), reason: "过期后关闭" }),
      });
      assert.equal(expCloseRes.status, 409);
      assert.equal(((await expCloseRes.json()) as { error: { code: string } }).error.code, "order_already_expired");

      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      f.close();
    }
  });

  it("supports batch notification redeliver with deterministic UUIDv4 idempotency and batch retry queueing via RuntimeController", async () => {
    const { f, ledger, reconciliation, webhookStore, app, writeHeaders } = await createAdminHarness();
    let controller: RuntimeController | null = null;
    try {
      // Deterministic RFC 4122 UUIDv4 derivation
      const opA = randomUUID();
      const delA = randomUUID();
      const delB = randomUUID();
      const derived1 = deriveBatchRedeliveryId(opA, delA);
      const derived2 = deriveBatchRedeliveryId(opA, delA);
      const derived3 = deriveBatchRedeliveryId(opA, delB);
      assert.equal(derived1, derived2);
      assert.notEqual(derived1, derived3);
      assert.match(derived1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

      const site = f.createSite("NotifyBatchSite");
      f.sites.rotateSecret(site.clientId, "webhook_secret", 0, { actorId: "admin" });
      const currentSite = f.sites.get(site.clientId)!;
      f.sites.update(
        site.clientId,
        {
          revision: currentSite.revision,
          configuration: {
            ...currentSite.configuration,
            notifications_enabled: true,
            notification_origin: "https://hooks.example.com",
          },
        },
        { actorId: "admin" },
      );

      const seedDelivery = (index: number, outcome: "RETRYABLE_FAILURE" | "PERMANENT_FAILURE" | "ACKNOWLEDGED") => {
        const order = f.orders.forSite(site.clientId).create(
          createOrderRequestSchema.parse({
            merchant_order_no: `NB-${index}`,
            idempotency_key: `nb-${index}`,
            amount_cents: 10_000 + index * 100,
            product_name: `Batch Item ${index}`,
            notify_url: "https://hooks.example.com/callback",
          }),
        ).order;
        const entry = recordLedgerEntry(
          ledger,
          { start: beijingTimestamp(f.now() - 60_000), end: beijingTimestamp(f.now() + 60_000) },
          randomUUID(),
          order.payableAmountCents,
          f.now() + 10,
          f.now() + 20,
          "CREDIT",
          f.snapshot.activeProviderAccountKey!,
        );
        assert.equal(reconciliation.reconcileEntry(entry.ledgerEntryId, f.now() + 30).kind, "auto_settled");
        webhookStore.materialize(50, f.now() + 40, site.clientId);
        const claim = webhookStore.claimNext({
          clientId: site.clientId,
          siteRevision: f.sites.get(site.clientId)!.revision,
          now: f.now() + 50,
          leaseMilliseconds: 30_000,
          maximumAttempts: 5,
        });
        assert.ok(claim);
        webhookStore.completeAttempt({
          deliveryId: claim.delivery.deliveryId,
          attemptId: claim.attempt.attemptId,
          leaseToken: claim.attempt.leaseToken,
          outcome,
          now: f.now() + 60,
          maximumAttempts: 5,
          retryBaseMilliseconds: 300_000,
          retryMaximumMilliseconds: 300_000,
          ...(outcome === "ACKNOWLEDGED"
            ? {
                resolvedAddressesFingerprint: "a".repeat(64),
                connectedAddress: "203.0.113.10",
                httpStatus: 200,
                responseBytes: 64,
                responseFingerprint: "b".repeat(64),
                ackCode: "acknowledged",
              }
            : { errorCode: outcome === "PERMANENT_FAILURE" ? "target_address_forbidden" : "http_status_not_ack" }),
        });
        f.setNow(f.now() + 100);
        return claim.delivery.deliveryId;
      };

      const dead1 = seedDelivery(1, "PERMANENT_FAILURE");
      const dead2 = seedDelivery(2, "PERMANENT_FAILURE");
      const acked = seedDelivery(3, "ACKNOWLEDGED");
      const retryIds = [4, 5, 6, 7, 8, 9].map((idx) => seedDelivery(idx, "RETRYABLE_FAILURE"));
      const missingId = randomUUID();

      // 1. Batch redeliver: creates 2 for DEAD_LETTER, skips ACKNOWLEDGED, RETRY_WAIT, and missing
      const batchOpId = randomUUID();
      const redeliverRes = await app.request("/api/admin/v1/webhooks/deliveries/actions/batch-redeliver", {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({
          operation_id: batchOpId,
          reason: "回调接口已修复",
          delivery_ids: [dead1, dead2, dead1, acked, retryIds[0]!, missingId],
        }),
      });
      assert.equal(redeliverRes.status, 201, await redeliverRes.clone().text());
      const redeliverData = (await redeliverRes.json()) as {
        data: {
          created_count: number;
          replayed_count: number;
          skipped_count: number;
          items: Array<{ source_delivery_id: string; outcome: string; code: string | null }>;
        };
      };
      assert.equal(redeliverData.data.created_count, 2);
      assert.equal(redeliverData.data.replayed_count, 0);
      assert.equal(redeliverData.data.skipped_count, 3);
      assert.equal(
        redeliverData.data.items.find((item) => item.source_delivery_id === acked)?.code,
        "webhook_delivery_state_conflict",
      );

      // Exact idempotent replay returns 200 with replayed_count: 2 and does not append a second audit event
      const redeliverReplayRes = await app.request("/api/admin/v1/webhooks/deliveries/actions/batch-redeliver", {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({
          operation_id: batchOpId,
          reason: "回调接口已修复",
          delivery_ids: [dead1, dead2],
        }),
      });
      assert.equal(redeliverReplayRes.status, 200);
      const redeliverReplayData = (await redeliverReplayRes.json()) as {
        data: { created_count: number; replayed_count: number; skipped_count: number };
      };
      assert.equal(redeliverReplayData.data.created_count, 0);
      assert.equal(redeliverReplayData.data.replayed_count, 2);

      // Reusing operation_id with different reason reports webhook_operation_conflict
      const redeliverConflictRes = await app.request("/api/admin/v1/webhooks/deliveries/actions/batch-redeliver", {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({
          operation_id: batchOpId,
          reason: "不同重发原因",
          delivery_ids: [dead1],
        }),
      });
      assert.equal(redeliverConflictRes.status, 200);
      const conflictData = (await redeliverConflictRes.json()) as {
        data: { skipped_count: number; items: Array<{ code: string | null }> };
      };
      assert.equal(conflictData.data.skipped_count, 1);
      assert.equal(conflictData.data.items[0]?.code, "webhook_operation_conflict");

      const redeliverAudits = f.database.read((conn) =>
        conn
          .prepare("SELECT details_json FROM audit_events WHERE action = 'webhook.delivery_batch_redelivered'")
          .all() as Array<{ details_json: string }>,
      );
      assert.equal(redeliverAudits.length, 1);
      const redeliverAuditDetails = JSON.parse(redeliverAudits[0]!.details_json) as Record<string, unknown>;
      assert.equal(redeliverAuditDetails.delivery_count, 5);
      assert.equal(redeliverAuditDetails.created_count, 2);
      assert.equal(redeliverAuditDetails.skipped_count, 3);

      // 2. RuntimeController.retryWebhookDeliveriesBatch: starts 4 immediately, queues 2, skips ineligible & duplicates
      controller = new RuntimeController({
        database: f.database,
        orders: f.orders,
        ledger,
        reconciliation,
        webhooks: webhookStore,
        sites: f.sites,
        clock: f.now,
      });
      await controller.start(f.settings.instanceSnapshot());
      const batchRetryResult = controller.retryWebhookDeliveriesBatch({
        deliveryIds: [...retryIds, retryIds[0]!, acked, missingId],
        actorId: "admin",
        requestId: "req-batch-retry-1",
      });
      assert.equal(batchRetryResult.startedCount, 4);
      assert.equal(batchRetryResult.queuedCount, 2);
      assert.equal(batchRetryResult.acceptedCount, 6);
      assert.equal(batchRetryResult.skippedCount, 2);

      // Submitting an already queued item immediately skips it
      const duplicateQueued = controller.retryWebhookDeliveriesBatch({
        deliveryIds: [retryIds[5]!],
        actorId: "admin",
        requestId: "req-batch-retry-2",
      });
      assert.equal(duplicateQueued.acceptedCount, 0);
      assert.equal(duplicateQueued.skippedCount, 1);
      assert.equal(duplicateQueued.items[0]?.code, "webhook_delivery_state_conflict");

      const retryAudits = f.database.read((conn) =>
        conn
          .prepare("SELECT details_json FROM audit_events WHERE action = 'webhook.delivery_batch_retried'")
          .all() as Array<{ details_json: string }>,
      );
      assert.equal(retryAudits.length, 1);
      const retryAuditDetails = JSON.parse(retryAudits[0]!.details_json) as Record<string, unknown>;
      assert.equal(retryAuditDetails.delivery_count, 8);
      assert.equal(retryAuditDetails.accepted_count, 6);
      assert.equal(retryAuditDetails.queued_count, 2);
      assert.equal(retryAuditDetails.skipped_count, 2);

      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      await controller?.stop();
      f.close();
    }
  });

  it("rejects HEAD on backup and archive downloads without opening files or recording audit events", async () => {
    const { f, app, cookie } = await createAdminHarness();
    try {
      mkdirSync(f.config.backupDir, { recursive: true });
      const fileName = makeBackupFilename();
      writeFileSync(join(f.config.backupDir, fileName), Buffer.from("SQLite format 3\0head-guard"));

      const backupHead = await app.request(
        `/api/admin/v1/system/backups/${encodeURIComponent(fileName)}/download`,
        { method: "HEAD", headers: { cookie } },
      );
      assert.equal(backupHead.status, 405);
      assert.equal(backupHead.headers.get("allow"), "GET");

      const archiveHead = await app.request(
        `/api/admin/v1/archives/${randomUUID()}/download`,
        { method: "HEAD", headers: { cookie } },
      );
      assert.equal(archiveHead.status, 405);
      assert.equal(archiveHead.headers.get("allow"), "GET");

      const audits = f.database.read((conn) =>
        conn
          .prepare(
            "SELECT count(*) AS count FROM audit_events WHERE action IN ('backup.download_requested', 'history.archive.download_requested')",
          )
          .get() as { count: number | bigint },
      );
      assert.equal(Number(audits.count), 0);
    } finally {
      f.close();
    }
  });

  it("replays pre-locale-toggle v1.1.0 site creation fingerprints and rejects mismatched toggle values", async () => {
    const { f, app, writeHeaders } = await createAdminHarness();
    try {
      const templateSite = f.createSite("TemplateRefSite");
      const legacyClientId = "site_pre_locale_toggle";
      const operationId = randomUUID();
      const { checkout_show_locale_toggle: _ignored, ...displayWithoutToggle } = templateSite.configuration.policy.display;
      const { amount_offset_direction: _direction, ...orders } = templateSite.configuration.policy.orders;
      const legacyConfig = {
        ...templateSite.configuration,
        name: "LegacyReplaySite",
        policy: {
          ...templateSite.configuration.policy,
          orders,
          display: displayWithoutToggle,
        },
      };
      const legacyFingerprint = fingerprintSiteCreationPayload(legacyClientId, legacyConfig);
      f.database.write((conn) => {
        new IdentityTransaction(conn).ensureApiClientIdentity(legacyClientId, f.now());
        conn
          .prepare("INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at) VALUES (?, 0, ?, ?, ?, NULL)")
          .run(legacyClientId, JSON.stringify(legacyConfig), f.now(), f.now());
        conn
          .prepare("INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at) VALUES (?, ?, 1, ?)")
          .run(legacyClientId, legacyClientId, f.now());
        conn
          .prepare("INSERT INTO site_creation_requests(operation_id, request_fingerprint, client_id, created_at) VALUES (?, ?, ?, ?)")
          .run(operationId, legacyFingerprint, legacyClientId, f.now());
      });

      // Replaying without checkout_show_locale_toggle (defaults to false) succeeds idempotently
      const replayRes = await app.request("/api/admin/v1/sites", {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({
          operation_id: operationId,
          client_id: legacyClientId,
          configuration: legacyConfig,
        }),
      });
      assert.equal(replayRes.status, 201, await replayRes.clone().text());
      const replayed = (await replayRes.json()) as { data: { client_id: string } };
      assert.equal(replayed.data.client_id, legacyClientId);

      // Replaying with checkout_show_locale_toggle: true must fail with site_operation_conflict
      const conflictRes = await app.request("/api/admin/v1/sites", {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({
          operation_id: operationId,
          client_id: legacyClientId,
          configuration: {
            ...legacyConfig,
            policy: {
              ...legacyConfig.policy,
              display: {
                ...templateSite.configuration.policy.display,
                checkout_show_locale_toggle: true,
              },
            },
          },
        }),
      });
      assert.equal(conflictRes.status, 409);
      assert.equal(((await conflictRes.json()) as { error: { code: string } }).error.code, "site_operation_conflict");
    } finally {
      f.close();
    }
  });

  it("rejects reusing an admin close operation_id across different orders", async () => {
    const { f, app, writeHeaders } = await createAdminHarness();
    try {
      const site = f.createSite("CloseCrossOrderSite");
      const orderA = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CROSS-A",
          idempotency_key: "cross-a",
          amount_cents: 3100,
          product_name: "Order A",
        }),
      ).order;
      const orderB = f.orders.forSite(site.clientId).create(
        createOrderRequestSchema.parse({
          merchant_order_no: "CROSS-B",
          idempotency_key: "cross-b",
          amount_cents: 3200,
          product_name: "Order B",
        }),
      ).order;

      const sharedOpId = randomUUID();
      const closeA = await app.request(`/api/admin/v1/orders/${orderA.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: sharedOpId, reason: "关闭 A" }),
      });
      assert.equal(closeA.status, 200);

      // Reusing the same operation_id against orderB must return 409 admin_operation_conflict
      const closeB = await app.request(`/api/admin/v1/orders/${orderB.orderId}/actions/close`, {
        method: "POST",
        headers: writeHeaders,
        body: JSON.stringify({ operation_id: sharedOpId, reason: "关闭 A" }),
      });
      assert.equal(closeB.status, 409);
      assert.equal(((await closeB.json()) as { error: { code: string } }).error.code, "admin_operation_conflict");

      // orderB must remain OPEN with its amount slot still held
      const orderBState = f.orders.adminGet(orderB.orderId);
      assert.equal(orderBState.checkout.status, "OPEN");
      const slotB = f.database.read((conn) =>
        conn.prepare("SELECT released_at FROM amount_slots WHERE order_id = ?").get(orderB.orderId) as { released_at: number | null },
      );
      assert.equal(slotB.released_at, null);
    } finally {
      f.close();
    }
  });

  it("rolls back batch retry claims atomically on failure and drains queued retries after payment transition", async () => {
    const { f, ledger, reconciliation, webhookStore } = await createAdminHarness();
    let controller: RuntimeController | null = null;
    try {
      const site = f.createSite("BatchTxnSite");
      f.sites.rotateSecret(site.clientId, "webhook_secret", 0, { actorId: "admin" });
      const currentSite = f.sites.get(site.clientId)!;
      f.sites.update(
        site.clientId,
        {
          revision: currentSite.revision,
          configuration: {
            ...currentSite.configuration,
            notifications_enabled: true,
            notification_origin: "https://txn.example.com",
          },
        },
        { actorId: "admin" },
      );

      const seedWaiting = (index: number) => {
        const order = f.orders.forSite(site.clientId).create(
          createOrderRequestSchema.parse({
            merchant_order_no: `TXN-${index}`,
            idempotency_key: `txn-${index}`,
            amount_cents: 20_000 + index * 100,
            product_name: `Txn Item ${index}`,
            notify_url: "https://txn.example.com/hook",
          }),
        ).order;
        const entry = recordLedgerEntry(
          ledger,
          { start: beijingTimestamp(f.now() - 60_000), end: beijingTimestamp(f.now() + 60_000) },
          randomUUID(),
          order.payableAmountCents,
          f.now() + 10,
          f.now() + 20,
          "CREDIT",
          f.snapshot.activeProviderAccountKey!,
        );
        assert.equal(reconciliation.reconcileEntry(entry.ledgerEntryId, f.now() + 30).kind, "auto_settled");
        webhookStore.materialize(50, f.now() + 40, site.clientId);
        const claim = webhookStore.claimNext({
          clientId: site.clientId,
          siteRevision: f.sites.get(site.clientId)!.revision,
          now: f.now() + 50,
          leaseMilliseconds: 30_000,
          maximumAttempts: 5,
        });
        assert.ok(claim);
        webhookStore.completeAttempt({
          deliveryId: claim.delivery.deliveryId,
          attemptId: claim.attempt.attemptId,
          leaseToken: claim.attempt.leaseToken,
          outcome: "RETRYABLE_FAILURE",
          now: f.now() + 60,
          maximumAttempts: 5,
          retryBaseMilliseconds: 300_000,
          retryMaximumMilliseconds: 300_000,
          errorCode: "http_status_not_ack",
        });
        f.setNow(f.now() + 100);
        return claim.delivery.deliveryId;
      };

      const id1 = seedWaiting(1);

      // 1. If acceptBatchRetry fails midway, claims and audit must both roll back cleanly
      assert.throws(() => {
        webhookStore.acceptBatchRetry(
          { actorId: "admin", now: f.now(), requestId: "req-rollback" },
          (claim) => {
            claim({
              deliveryId: id1,
              actorId: "admin",
              activeAllowedOrigin: "https://txn.example.com",
              now: f.now(),
              leaseMilliseconds: 30_000,
              maximumAttempts: 5,
              recordAudit: false,
            });
            throw new Error("simulated failure before commit");
          },
        );
      }, /simulated failure before commit/);

      assert.equal(webhookStore.delivery(id1)?.delivery.status, "RETRY_WAIT");
      assert.equal(webhookStore.delivery(id1)?.delivery.attemptCount, 1);
      const rollbackAudits = f.database.read((conn) =>
        conn
          .prepare("SELECT count(*) AS count FROM audit_events WHERE action = 'webhook.delivery_batch_retried'")
          .get() as { count: number | bigint },
      );
      assert.equal(Number(rollbackAudits.count), 0);

      // 2. Queued items resume draining after beginPaymentTransition() -> apply(snapshot)
      const ids = [id1, seedWaiting(2), seedWaiting(3), seedWaiting(4), seedWaiting(5)];
      controller = new RuntimeController({
        database: f.database,
        orders: f.orders,
        ledger,
        reconciliation,
        webhooks: webhookStore,
        sites: f.sites,
        clock: f.now,
      });
      await controller.start(f.settings.instanceSnapshot());
      const batch = controller.retryWebhookDeliveriesBatch({
        deliveryIds: ids,
        actorId: "admin",
        requestId: "req-transition-drain",
      });
      assert.equal(batch.startedCount, 4);
      assert.equal(batch.queuedCount, 1);

      await controller.beginPaymentTransition();
      await controller.apply(f.settings.instanceSnapshot());

      // Wait briefly for the 5th (queued) delivery to be claimed once transition ends
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if ((webhookStore.delivery(ids[4]!)?.delivery.attemptCount ?? 0) >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(
        (webhookStore.delivery(ids[4]!)?.delivery.attemptCount ?? 0) >= 2,
        "queued 5th delivery should be claimed and attempted after payment transition resumes",
      );
      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      await controller?.stop();
      f.close();
    }
  });
});
