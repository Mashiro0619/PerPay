import { systemAnalytics } from "../src/http/system-analytics.ts";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { WebhookStore } from "../src/notifications/store.ts";
import { WebhookScheduler } from "../src/notifications/scheduler.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import { adminWorkItemSummary, ignoreAllAdminWorkItems, restoreAdminWorkItem } from "../src/http/admin-work-items.ts";
import { WebhookTransportError } from "../src/notifications/transport.ts";
import { createApp } from "../src/http/app.ts";
import { AdminTokens } from "../src/identity/admin-tokens.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { verifyWebhookSignature, webhookSignature } from "../src/notifications/model.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { countSiteDomainViolations } from "../src/sites/integrity.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

type Fixture = Awaited<ReturnType<typeof createSitePaymentFixture>>;
const audit = { actorId: "admin" };
function configure(f: Fixture, name: string) {
  const site = f.createSite(name);
  const issued = f.sites.rotateSecret(site.clientId, "webhook_secret", 0, audit, f.now());
  const updated = f.sites.update(site.clientId, { revision: 1, configuration: { ...site.configuration, notifications_enabled: true, notification_origin: "https://" + name.toLowerCase() + ".example.com" } }, audit, f.now());
  return { ...updated, secret: issued.secret };
}
function timestamp(value: number) {
  return new Date(value + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
}
function createEvent(f: Fixture, clientId: string, target: string, reconciliation = new ReconciliationStore(f.database)) {
  const order = f.orders.forSite(clientId).create(createOrderRequestSchema.parse({ merchant_order_no: randomUUID(), idempotency_key: randomUUID(), amount_cents: 10000, product_name: "notification", notify_url: target })).order;
  const ledger = new LedgerStore(f.database);
  const occurredAt = order.createdAt + 1000;
  const now = order.createdAt + 2000;
  const run = ledger.startIngestRun({ providerAccountKey: f.snapshot.activeProviderAccountKey!, start: timestamp(order.createdAt - 60000), end: timestamp(order.createdAt + 60000), pageSize: 1, now });
  const id = randomUUID(), amount = (order.payableAmountCents / 100).toFixed(2), occurred = timestamp(occurredAt);
  const recorded = ledger.recordPage({
    ingestRunId: run.ingestRunId,
    page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [{ raw: { account_log_id: id, amount, direction: "CREDIT", occurred_at: occurred }, accountLogId: id, occurredAt: occurred, amount, direction: "CREDIT", alipayOrderNo: id, merchantOrderNo: null, transMemo: null, otherAccount: null }] },
    evidence: { httpStatus: 200, headers: {}, body: JSON.stringify({ id, amount }), traceId: id, signatureVerified: true }, now,
  });
  const entry = recorded.normalized[0];
  assert.equal(entry?.kind, "created");
  if (!entry || entry.kind !== "created") throw new Error("missing test ledger entry");
  // The ledger page is already committed even if the subsequent settlement rolls back.
  // Advance the fixture clock so the next page is not a different payload for the same window.
  f.setNow(now + 2);
  reconciliation.settleManually({ financialOperationId: randomUUID(), orderId: order.orderId, ledgerEntryId: entry.entry.ledgerEntryId, actorId: "admin", now: now + 1 });
  return order;
}
function networkFailure(): never {
  throw new WebhookTransportError({ code: "transport_network", message: "controlled test failure", retryable: true });
}

describe("website notification processing", () => {
  it("enqueues deliveries atomically with confirmation and discovers later arrivals after rollback", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "Pending");
      const webhooks = new WebhookStore(f.database);
      const nextSite = () => f.sites.nextNotificationSite(null, f.now());
      assert.equal(nextSite(), null);
      const frontier = () => f.database.read(db => db.prepare("SELECT max(rowid) AS id FROM outbox_events").get()!.id);
      const uncommitted = new ReconciliationStore({
        read: operation => f.database.read(operation),
        write: operation => f.database.write(db => {
          operation(db);
          assert.equal(Number(db.prepare("PRAGMA trusted_schema").get()!.trusted_schema), 0);
          assert.equal(Number(frontier()), 1);
          assert.equal(Number(db.prepare("SELECT count(*) n FROM webhook_deliveries").get()!.n), 1);
          throw new Error("rollback confirmation");
        }),
      });
      assert.throws(() => createEvent(f, site.clientId, "https://pending.example.com/notify", uncommitted),
        /rollback confirmation/);
      assert.equal(frontier(), null);
      f.setNow(f.now() + 3_000); // Use a new ledger scan window after the failed settlement.
      createEvent(f, site.clientId, "https://pending.example.com/notify");
      assert.equal(Number(frontier()), 1, "rolled back rowid is reused");
      assert.equal(nextSite(), site.clientId);
      f.database.write(db => db.exec(`CREATE TEMP TRIGGER fail_queue_insert
        AFTER INSERT ON webhook_deliveries BEGIN SELECT RAISE(ABORT, 'test rollback'); END`));
      const count = () => f.database.read(db => Number(db.prepare("SELECT COUNT(*) n FROM outbox_events").get()!.n));
      assert.throws(() => createEvent(f, site.clientId, "https://pending.example.com/notify"), /test rollback/);
      assert.equal(count(), 1, "failed queue insert rolls back the money event too");
      assert.equal(webhooks.counts().pending, 1);
      f.database.write(db => db.exec("DROP TRIGGER fail_queue_insert"));
      f.setNow(f.now() + 3_000);
      createEvent(f, site.clientId, "https://pending.example.com/notify");
      assert.equal(webhooks.counts().pending, 2);

      const leases = [0, 1].map(offset => webhooks.claimNext({
        clientId: site.clientId, siteRevision: site.revision, now: f.now() + offset,
        leaseMilliseconds: 1000, maximumAttempts: 3,
      }));
      const rows = () => leases.map(lease => webhooks.delivery(lease!.delivery.deliveryId));
      assert.ok(leases[0] && leases[1]);
      const leased = rows();
      f.database.write(db => db.exec(`CREATE TEMP TRIGGER skip_last_recovery
        BEFORE UPDATE OF status ON webhook_deliveries
        WHEN NEW.status = 'RETRY_WAIT' AND OLD.lease_expires_at = (SELECT MAX(lease_expires_at) FROM webhook_deliveries)
        BEGIN SELECT RAISE(IGNORE); END`));
      assert.throws(() => webhooks.recoverExpired(f.now() + 1001), /webhook expired delivery recovery/);
      assert.deepEqual(rows(), leased);
      f.database.write(db => db.exec("DROP TRIGGER skip_last_recovery"));
      assert.equal(webhooks.recoverExpired(f.now() + 1001), 2);
      assert.deepEqual(rows().map(row => row?.attempts[0]?.outcome), ["OUTCOME_UNKNOWN", "OUTCOME_UNKNOWN"]);
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });

  it("recovers after successful deliveries while keeping an ignored historical failure in the store", async () => {
    const f = await createSitePaymentFixture();
    const webhooks = new WebhookStore(f.database);
    let failDelivery = true;
    const processor = new SiteWebhookProcessor({
      sites: f.sites, webhooks, clock: f.now,
      transport: () => ({
        async post() {
          if (failDelivery) {
            throw new WebhookTransportError({ code: "target_address_forbidden", message: "controlled terminal failure", retryable: false });
          }
          const body = Buffer.from(JSON.stringify({ ack: true }));
          return {
            status: 200, contentType: "application/json", contentEncoding: null, body,
            responseFingerprint: createHash("sha256").update(body).digest("hex"),
            resolvedAddressesFingerprint: "a".repeat(64), connectedAddress: "8.8.8.8",
          };
        },
      }),
    });
    const scheduler = new WebhookScheduler({ service: processor, store: webhooks, clock: f.now });
    try {
      const site = configure(f, "Recovery");
      createEvent(f, site.clientId, "https://recovery.example.com/notify");
      assert.equal((await scheduler.trigger("test_failure")).failed, 1);
      assert.equal(scheduler.health().state, "degraded");
      assert.equal(adminWorkItemSummary(f.database).notification_failures, 1);
      const failed = webhooks.listDeliveries({ status: "DEAD_LETTER", limit: 10, cursor: null }).deliveries[0]!;
      ignoreAllAdminWorkItems(f.database, { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE" }, { actorId: "admin", now: f.now() });
      assert.equal(adminWorkItemSummary(f.database).total, 0);

      failDelivery = false;
      for (let index = 0; index < 2; index++) {
        createEvent(f, site.clientId, "https://recovery.example.com/notify");
        const run = await scheduler.trigger("later_success");
        assert.equal(run.acknowledged, 1);
        assert.equal(run.failed, 0);
        const health = scheduler.health();
        assert.equal(health.state, "healthy");
        assert.equal(health.lastSuccessAt, f.now());
        assert.equal(health.lastErrorCode, null);
        assert.equal(health.consecutiveFailures, 0);
        assert.equal(health.deadLetters, 1);
      }
      await scheduler.trigger("idle_poll");
      assert.equal(scheduler.health().state, "healthy");
      assert.equal(adminWorkItemSummary(f.database).total, 0);
      assert.equal(webhooks.delivery(failed.delivery.deliveryId)!.delivery.status, "DEAD_LETTER");

      restoreAdminWorkItem(f.database, {
        operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: failed.delivery.deliveryId,
      }, { actorId: "admin", now: f.now() });
      assert.equal(adminWorkItemSummary(f.database).notification_failures, 1);
      await scheduler.trigger("restored_reminder");
      assert.equal(scheduler.health().state, "healthy");
      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      await scheduler.stop();
      f.close();
    }
  });

  it("allows an operate token to retry a waiting delivery and records its own audit identity", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "Retry");
      createEvent(f, site.clientId, "https://retry.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      const processor = new SiteWebhookProcessor({
        sites: f.sites, webhooks, clock: f.now,
        transport: () => ({ async post() { return networkFailure(); } }),
      });
      const first = await processor.processOne();
      assert.equal(first.status, "RETRY_WAIT");
      const deliveryId = first.deliveryId!;
      assert.throws(() => processor.retryDelivery({ deliveryId, actorId: "token:invalid" }), /webhook actor ID/);

      const pending: Promise<unknown>[] = [];
      const app = createApp({
        ...f, startedAt: new Date(), clock: f.now, webhookStore: webhooks,
        retryWebhookDelivery(input) {
          const retry = processor.retryDelivery(input);
          pending.push(retry.execute());
          return retry.delivery;
        },
      });
      const issue = (scope: "read" | "operate") => new AdminTokens(f.database, f.now).create({
        name: scope, scopes: [scope], expires_at: f.now() + 60_000,
      }, audit)!;
      const retry = (token: string) => app.request(`/api/admin/v1/webhooks/deliveries/${deliveryId}/actions/retry`, {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: "{}",
      });
      assert.equal((await retry(issue("read").token)).status, 403);
      const operator = issue("operate");
      assert.equal((await retry(operator.token)).status, 202);
      await Promise.all(pending);
      assert.equal(webhooks.delivery(deliveryId)!.delivery.attemptCount, 2);
      const actors = f.database.read(db => db.prepare(
        "SELECT actor_id FROM audit_events WHERE subject_id=? AND action='webhook.delivery_retried'",
      ).all(deliveryId).map(row => row.actor_id));
      assert.deepEqual(actors, ["token:" + operator.record.token_id]);
    } finally { f.close(); }
  });

  it("retries an initial HTTP 401 only after backoff and acknowledges the same delivery on its second attempt", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "Retry");
      createEvent(f, site.clientId, "https://retry.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      const sent: { deliveryId: string; eventId: string; attempt: number }[] = [];
      const processor = new SiteWebhookProcessor({
        sites: f.sites, webhooks, clock: f.now,
        transport: () => ({
          async post(input) {
            const deliveryId = input.headers["x-perpay-webhook-delivery-id"]!;
            const eventId = input.headers["x-perpay-webhook-event-id"]!;
            sent.push({ deliveryId, eventId, attempt: Number(input.headers["x-perpay-webhook-attempt"]) });
            const body = Buffer.from(sent.length === 1 ? "receiver credentials unavailable" : JSON.stringify({ ack: true }));
            return {
              status: sent.length === 1 ? 401 : 200,
              contentType: "application/json", contentEncoding: null, body,
              responseFingerprint: createHash("sha256").update(body).digest("hex"),
              resolvedAddressesFingerprint: "a".repeat(64), connectedAddress: "8.8.8.8",
            };
          },
        }),
      });

      const first = await processor.processOne();
      assert.equal(first.status, "RETRY_WAIT");
      assert.equal(first.outcome, "RETRYABLE_FAILURE");
      assert.ok(first.deliveryId);
      assert.equal(sent.length, 1);
      const pending = webhooks.delivery(first.deliveryId)!;
      assert.equal(pending.delivery.attemptCount, 1);
      assert.equal(pending.attempts[0]?.httpStatus, 401);
      assert.ok(pending.delivery.nextAttemptAt > f.now());

      f.setNow(pending.delivery.nextAttemptAt - 1);
      assert.equal((await processor.processOne()).processed, false);
      assert.equal(sent.length, 1);
      assert.equal(webhooks.delivery(first.deliveryId)!.attempts.length, 1);

      f.setNow(pending.delivery.nextAttemptAt);
      const retried = await processor.processOne();
      assert.equal(retried.status, "ACKNOWLEDGED");
      assert.equal(retried.outcome, "ACKNOWLEDGED");
      assert.equal(retried.deliveryId, first.deliveryId);
      assert.deepEqual(sent, [
        { deliveryId: first.deliveryId, eventId: pending.event.eventId, attempt: 1 },
        { deliveryId: first.deliveryId, eventId: pending.event.eventId, attempt: 2 },
      ]);
      const completed = webhooks.delivery(first.deliveryId)!;
      assert.equal(completed.delivery.attemptCount, 2);
      assert.equal(completed.delivery.acknowledgedAt, f.now());
      assert.deepEqual(completed.attempts.map(attempt => [attempt.attemptNumber, attempt.httpStatus, attempt.outcome]), [
        [1, 401, "RETRYABLE_FAILURE"], [2, 200, "ACKNOWLEDGED"],
      ]);
      assert.equal(f.database.read(countSiteDomainViolations), 0);
    } finally { f.close(); }
  });

  it("rejects a cross-site signing reference at insertion and detects it if update protections were bypassed", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"), b = configure(f, "B");
      createEvent(f, a.clientId, "https://a.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      const claim = webhooks.claimNext({ clientId: a.clientId, siteRevision: a.revision, now: f.now(), maximumAttempts: 3, leaseMilliseconds: 30000 });
      assert.ok(claim);
      const otherKey = f.database.read(db => Number(db.prepare("SELECT key_version FROM webhook_signing_keys WHERE client_id = ? AND retired_at IS NULL").get(b.clientId)?.key_version));
      assert.throws(() => f.database.write(db => db.prepare(`INSERT INTO webhook_attempts
        (attempt_id, delivery_id, attempt_number, lease_token, key_version, request_timestamp, request_body_fingerprint, outcome, started_at)
        SELECT ?, delivery_id, attempt_number, lease_token, ?, request_timestamp, request_body_fingerprint, outcome, started_at
        FROM webhook_attempts WHERE attempt_id = ?`).run(randomUUID(), otherKey, claim.attempt.attemptId)), /notification signing key belongs to another website/);
      const rewrite = (version: number | bigint) => f.database.write(db => {
        const trigger = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'webhook_attempts_valid_update'").get()!.sql);
        db.exec("DROP TRIGGER webhook_attempts_valid_update");
        db.prepare("UPDATE webhook_attempts SET key_version = ? WHERE attempt_id = ?").run(version, claim.attempt.attemptId);
        db.exec(trigger);
      });
      rewrite(otherKey);
      const integrity = f.database.integrityCheck(); assert.equal(integrity.schema, "ok"); assert.equal(integrity.ok, false); assert.ok(integrity.domainViolations > 0);
      rewrite(claim.key.keyVersion); assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });
  it("fairly selects sites and signs every attempt with its own website key", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"), b = configure(f, "B");
      createEvent(f, a.clientId, "https://a.example.com/notify");
      createEvent(f, a.clientId, "https://a.example.com/notify");
      createEvent(f, b.clientId, "https://b.example.com/notify");
      const [first, last] = a.clientId < b.clientId ? [a.clientId, b.clientId] : [b.clientId, a.clientId];
      const next = (after: string | null, ...busy: string[]) => f.sites.nextNotificationSite(after, f.now(), new Set(busy));
      assert.equal(next(null), first);
      assert.equal(next(first), last);
      assert.equal(next(last), first);
      assert.equal(next(first, last), first);
      assert.equal(next(last, first), last);
      assert.equal(next(first, last, first), null);
      const secrets = new Map([[a.clientId, a.secret], [b.clientId, b.secret]]);
      const requests: string[] = [];
      const webhooks = new WebhookStore(f.database);
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks, clock: f.now, transport: (clientId, origin) => ({
        async post(input) {
          requests.push(clientId);
          assert.equal(new URL(input.targetUrl).origin, origin);
          assert.equal(input.headers["x-perpay-webhook-signature"], webhookSignature({ secret: secrets.get(clientId)!, siteId: input.headers["x-perpay-webhook-site-id"]!, timestamp: Number(input.headers["x-perpay-webhook-timestamp"]), deliveryId: input.headers["x-perpay-webhook-delivery-id"]!, eventId: input.headers["x-perpay-webhook-event-id"]!, attemptNumber: Number(input.headers["x-perpay-webhook-attempt"]), body: input.body }));
          return networkFailure();
        },
      }) });
      for (let i = 0; i < 3; i++) assert.equal((await processor.processOne()).processed, true);
      assert.equal(new Set(requests.slice(0, 2)).size, 2);
      assert.equal(requests.filter(id => id === a.clientId).length, 2);
      assert.equal(requests.filter(id => id === b.clientId).length, 1);
      const aStats = systemAnalytics(f.database, 7, f.now(), a.clientId);
      const bStats = systemAnalytics(f.database, 7, f.now(), b.clientId);
      assert.equal(aStats.confirmations.count, 2);
      assert.equal(bStats.confirmations.count, 1);
      assert.equal(aStats.notifications.pending, 2);
      assert.equal(bStats.notifications.pending, 1);
      const aDeliveries = webhooks.listDeliveries({ apiClientId: a.clientId, limit: 10 });
      const bDeliveries = webhooks.listDeliveries({ apiClientId: b.clientId, limit: 10 });
      assert.equal(aDeliveries.deliveries.length, 2);
      assert.equal(bDeliveries.deliveries.length, 1);
      const aIds = new Set(aDeliveries.deliveries.map(item => item.delivery.deliveryId));
      assert.ok(bDeliveries.deliveries.every(item => !aIds.has(item.delivery.deliveryId)));
      assert.equal(aStats.daily.reduce((sum, day) => sum + day.confirmations, 0), 2);
      assert.equal(bStats.daily.reduce((sum, day) => sum + day.confirmations, 0), 1);
      assert.equal((await processor.processOne()).processed, false);
      assert.equal(f.database.read(countSiteDomainViolations), 0);
      assert.throws(() => webhooks.claimNext({ now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 3 }), /website scope/);
    } finally { f.close(); }
  });
  it("keeps events while disabled and resumes only that site's delivery", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"); createEvent(f, a.clientId, "https://a.example.com/notify");
      f.sites.update(a.clientId, { revision: a.revision, configuration: { ...a.configuration, notifications_enabled: false } }, audit, f.now());
      const webhooks = new WebhookStore(f.database);
      const before = webhooks.detailedCounts();
      assert.equal(before.queued, 1);
      assert.equal(webhooks.counts({ activePendingOnly: true }).pending, 0);
      assert.deepEqual(webhooks.detailedCounts(), before);
      let calls = 0;
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks, clock: f.now, transport: () => ({ async post() { calls++; return networkFailure(); } }) });
      assert.equal((await processor.processOne()).processed, false); assert.equal(calls, 0);
      const current = f.sites.get(a.clientId)!;
      f.sites.update(a.clientId, { revision: current.revision, configuration: { ...current.configuration, notifications_enabled: true } }, audit, f.now());
      assert.deepEqual(webhooks.detailedCounts({ activePendingOnly: true }), before);
      assert.equal((await processor.processOne()).processed, true);
      assert.equal(calls, 1);
      assert.equal(webhooks.detailedCounts().retryWait, 1);
      assert.deepEqual(webhooks.detailedCounts({ activePendingOnly: true }), webhooks.detailedCounts());
    } finally { f.close(); }
  });
  it("does not claim with a stale website configuration or mismatched signing fingerprint", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"); createEvent(f, a.clientId, "https://a.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      assert.equal(webhooks.claimNext({ clientId: a.clientId, siteRevision: a.revision - 1, now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 12 }), null);
      assert.equal(webhooks.claimNext({ clientId: a.clientId, siteRevision: a.revision, secretFingerprint: "0".repeat(64), now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 12 }), null);
      assert.equal(f.database.read(c => c.prepare("SELECT count(*) AS total FROM webhook_attempts").get()?.total), 0n);
    } finally { f.close(); }
  });
  it("keeps an in-flight signing snapshot and uses the rotated key on retry", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"); createEvent(f, a.clientId, "https://a.example.com/notify");
      const sent: string[] = []; let rotated = false;
      const webhooks = new WebhookStore(f.database);
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks, clock: f.now, transport: () => ({
        async post(input) {
          sent.push(input.headers["x-perpay-webhook-signature"]!);
          if (!rotated) {
            f.sites.rotateSecret(a.clientId, "webhook_secret", a.revision, audit, f.now());
            rotated = true;
          }
          return networkFailure();
        },
      }) });
      await processor.processOne();
      f.setNow(f.now() + 10000);
      await processor.processOne();
      assert.equal(sent.length, 2); assert.equal(sent[0]!.split(",").length, 1); assert.equal(sent[1]!.split(",").length, 2);
      const attempts = f.database.read(c => c.prepare("SELECT key_version FROM webhook_attempts ORDER BY attempt_number").all());
      assert.deepEqual(attempts.map(row => row.key_version), [1n, 2n]);
      assert.equal(f.database.read(countSiteDomainViolations), 0);
    } finally { f.close(); }
  });
  it("does not apply one site's reduced attempt budget to another site's retry", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"), b = configure(f, "B");
      createEvent(f, a.clientId, "https://a.example.com/notify");
      createEvent(f, b.clientId, "https://b.example.com/notify");
      const webhooks = new WebhookStore(f.database);

      const claimed = webhooks.claimNext({ clientId: b.clientId, siteRevision: b.revision, now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 10 });
      assert.ok(claimed);
      webhooks.completeAttempt({ deliveryId: claimed.delivery.deliveryId, attemptId: claimed.attempt.attemptId, leaseToken: claimed.attempt.leaseToken, outcome: "RETRYABLE_FAILURE", now: f.now(), maximumAttempts: 10, retryBaseMilliseconds: 1000, retryMaximumMilliseconds: 1000, errorCode: "transport_network" });
      const next = webhooks.claimNext({ clientId: a.clientId, siteRevision: a.revision, now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 1 });
      assert.ok(next);
      assert.equal(f.database.read(c => c.prepare("SELECT status FROM webhook_deliveries WHERE delivery_id = ?").get(claimed.delivery.deliveryId)?.status), "RETRY_WAIT");
    } finally { f.close(); }
  });

  it("replays under the target website's current policy, not a supplied global origin", async () => {
    const f = await createSitePaymentFixture();
    try {
      const a = configure(f, "A"), b = configure(f, "B");
      createEvent(f, a.clientId, "https://a.example.com/notify");
      const webhooks = new WebhookStore(f.database);

      const claimed = webhooks.claimNext({ clientId: a.clientId, siteRevision: a.revision, now: f.now(), leaseMilliseconds: 30000, maximumAttempts: 1 });
      assert.ok(claimed);
      webhooks.completeAttempt({ deliveryId: claimed.delivery.deliveryId, attemptId: claimed.attempt.attemptId, leaseToken: claimed.attempt.leaseToken, outcome: "PERMANENT_FAILURE", now: f.now(), maximumAttempts: 1, retryBaseMilliseconds: 1000, retryMaximumMilliseconds: 1000, errorCode: "transport_network" });
      const request = { redeliveryId: randomUUID(), deliveryId: claimed.delivery.deliveryId, actorId: "admin", reason: "重新发送", activeAllowedOrigin: b.configuration.notification_origin, now: f.now() };
      const disabled = f.sites.update(a.clientId, { revision: a.revision, configuration: { ...a.configuration, notifications_enabled: false } }, audit, f.now());
      assert.throws(() => webhooks.replay(request), { code: "webhook_disabled" });
      const moved = f.sites.update(a.clientId, { revision: disabled.revision, configuration: { ...disabled.configuration, notifications_enabled: true, notification_origin: "https://new.example.com" } }, audit, f.now());
      assert.throws(() => webhooks.replay({ ...request, activeAllowedOrigin: "https://a.example.com" }), { code: "webhook_target_inactive" });
      const restored = f.sites.update(a.clientId, { revision: moved.revision, configuration: a.configuration }, audit, f.now());
      const result = webhooks.replay({ ...request, activeAllowedOrigin: null });
      assert.equal(result.replayed, false);
      f.sites.update(a.clientId, { revision: restored.revision, configuration: { ...a.configuration, notifications_enabled: false } }, audit, f.now());
      assert.equal(webhooks.replay(request).replayed, true);

      const match = f.database.read(db => db.prepare(
        "SELECT payment_match_id FROM payment_matches WHERE order_id = ? AND status = 'SETTLED'",
      ).get(claimed.event.orderId));
      assert.ok(match);
      new ReconciliationStore(f.database).reverseSettlement({
        financialOperationId: randomUUID(), paymentMatchId: String(match.payment_match_id),
        actorId: "admin", reason: "撤销认款", now: f.now() + 1,
      });
      const history = () => webhooks.listDeliveriesForOrder({ orderId: claimed.event.orderId, limit: 10 });
      const before = history();
      const receipt = webhooks.replay(request);
      assert.equal(receipt.replayed, true);
      assert.equal(receipt.delivery.deliveryId, result.delivery.deliveryId);
      assert.throws(() => webhooks.replay({ ...request, redeliveryId: randomUUID() }),
        { code: "webhook_payment_confirmation_revoked" });
      assert.deepEqual(history(), before);
      assert.equal(webhooks.isPaymentConfirmationActive(claimed.event.eventId), false);
    } finally { f.close(); }
  });

  it("refuses manual retry when a native website's signing secret is missing instead of signing with an empty secret", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "MissingSecret");
      createEvent(f, site.clientId, "https://missingsecret.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      let postCalls = 0;
      const processor = new SiteWebhookProcessor({
        sites: f.sites, webhooks, clock: f.now,
        transport: () => ({
          async post() {
            postCalls += 1;
            return networkFailure();
          },
        }),
      });
      await processor.processOne();
      const waiting = webhooks.listDeliveries({ status: "RETRY_WAIT", limit: 10, cursor: null }).deliveries[0]!;
      assert.ok(waiting);
      assert.equal(postCalls, 1);

      // Simulate a missing encrypted secret while the delivery and signing key still exist.
      f.database.write(db => {
        db.exec("DROP TRIGGER site_secrets_no_delete");
        const removed = db.prepare("DELETE FROM site_secrets WHERE client_id = ? AND secret_name = 'webhook_secret'")
          .run(site.clientId);
        assert.equal(Number(removed.changes), 1);
      });
      assert.equal(f.sites.notificationSecret(site.clientId), null);
      assert.equal(f.sites.get(site.clientId)?.webhookKeyId, site.webhookKeyId);
      assert.throws(
        () => processor.retryDelivery({ deliveryId: waiting.delivery.deliveryId, actorId: "admin" }),
        { code: "webhook_signing_key_unavailable" },
      );
      assert.equal(postCalls, 1);
      assert.equal(webhooks.delivery(waiting.delivery.deliveryId)!.delivery.status, "RETRY_WAIT");
    } finally { f.close(); }
  });

  it("preserves payment_confirmation_revoked error precedence on manual retry even when site notifications are disabled", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "RevokedOrder");
      const epay = f.settings.epayStore()!;
      const creds = epay.credentialsForSite(site.clientId)!;
      const notifyUrl = "https://revokedorder.example.com/notify";
      const request = {
        merchant_order_no: randomUUID(), idempotency_key: randomUUID(),
        amount_cents: 10000, product_name: "epay revoked order", notify_url: notifyUrl,
      };
      const order = f.orders.forSite(site.clientId).create(request, undefined, {
        siteId: site.clientId, protocol: "epay_v1", configurationRevision: creds.revision,
        requestFingerprint: createHash("sha256").update(JSON.stringify(request)).digest("hex"),
        param: "0", returnUrl: null,
      }).order;
      const ledger = new LedgerStore(f.database);
      const occurredAt = order.createdAt + 1000;
      const now = order.createdAt + 2000;
      const run = ledger.startIngestRun({ providerAccountKey: f.snapshot.activeProviderAccountKey!, start: timestamp(order.createdAt - 60000), end: timestamp(order.createdAt + 60000), pageSize: 1, now });
      const id = randomUUID(), amount = (order.payableAmountCents / 100).toFixed(2), occurred = timestamp(occurredAt);
      const recorded = ledger.recordPage({
        ingestRunId: run.ingestRunId,
        page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [{ raw: { account_log_id: id, amount, direction: "CREDIT", occurred_at: occurred }, accountLogId: id, occurredAt: occurred, amount, direction: "CREDIT", alipayOrderNo: id, merchantOrderNo: null, transMemo: null, otherAccount: null }] },
        evidence: { httpStatus: 200, headers: {}, body: JSON.stringify({ id, amount }), traceId: id, signatureVerified: true }, now,
      });
      const entry = recorded.normalized[0];
      assert.equal(entry?.kind, "created");
      if (!entry || entry.kind !== "created") throw new Error("missing test ledger entry");
      const reconciliation = new ReconciliationStore(f.database);
      reconciliation.settleManually({ financialOperationId: randomUUID(), orderId: order.orderId, ledgerEntryId: entry.entry.ledgerEntryId, actorId: "admin", now: now + 1 });
      f.setNow(now + 2);

      const webhooks = new WebhookStore(f.database);
      const processor = new SiteWebhookProcessor({
        sites: f.sites, webhooks, epay, clock: f.now,
        transport: () => ({
          async post() { return networkFailure(); },
          async get() { return networkFailure(); },
        }),
      });
      await processor.processOne();
      const waiting = webhooks.listDeliveries({ status: "RETRY_WAIT", limit: 10, cursor: null }).deliveries[0]!;
      assert.ok(waiting);
      const match = reconciliation.paymentMatchDetailsForOrder(order.orderId)[0]!;
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(),
        paymentMatchId: match.paymentMatch.paymentMatchId,
        actorId: "admin",
        reason: "撤销误关联收款",
        now: f.now() + 10,
      });
      f.sites.update(site.clientId, {
        revision: site.revision,
        configuration: { ...site.configuration, notifications_enabled: false },
      }, audit, f.now() + 20);
      assert.throws(
        () => processor.retryDelivery({ deliveryId: waiting.delivery.deliveryId, actorId: "admin" }),
        { code: "webhook_payment_confirmation_revoked" },
      );
    } finally { f.close(); }
  });

});

function syntheticAck(value = '{"ack":true}') {
  const body = Buffer.from(value);
  return { status: 200, contentType: "application/json", contentEncoding: null, body,
    responseFingerprint: createHash("sha256").update(body).digest("hex"),
    resolvedAddressesFingerprint: "a".repeat(64), connectedAddress: "8.8.8.8" };
}

describe("webhook diagnostics and parallel dispatch", () => {
  it("tests a paused site with the current key only and records no business events", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "Probe");
      const paused = f.sites.update(site.clientId, { revision: site.revision,
        configuration: { ...site.configuration, accepting_orders: false } }, audit, f.now());
      const rotation = f.sites.rotateSecret(site.clientId, "webhook_secret", paused.revision, audit, f.now());
      const seen: string[] = [];
      let mode: "ok" | "ack" | "tls_verification_failed" | "dns_failed" = "ok";
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks: new WebhookStore(f.database), clock: f.now,
        transport: () => ({ async post(input) {
          input.beforeSend?.();
          const h = input.headers;
          const event = JSON.parse(input.body.toString());
          assert.equal(event.event_type, "WEBHOOK_TEST");
          assert.deepEqual(Object.keys(event).sort(), ["event_id", "event_type", "occurred_at_ms", "schema", "site_id"]);
          const signed = {
            siteId: site.clientId, timestamp: Number(h["x-perpay-webhook-timestamp"]),
            deliveryId: h["x-perpay-webhook-delivery-id"]!, eventId: event.event_id, attemptNumber: 1,
            body: input.body, signature: h["x-perpay-webhook-signature"]!,
          };
          assert.equal(verifyWebhookSignature({ ...signed, secrets: [rotation.secret] }, Math.floor(f.now() / 1000)), true);
          assert.equal(verifyWebhookSignature({ ...signed, secrets: [site.secret] }, Math.floor(f.now() / 1000)), false);
          seen.push(event.event_id);
          if (mode === "tls_verification_failed" || mode === "dns_failed") {
            throw new WebhookTransportError({ code: mode, message: "simulated failure", retryable: true });
          }
          return syntheticAck(mode === "ok" ? '{"ack":true}' : '{"ack":true,"ack":true}');
        } }),
      });
      const app = createApp({ ...f, startedAt: new Date(), testSiteWebhook: input => processor.testWebhook(input) });
      const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
      const headers = { origin: f.config.publicOrigin, "content-type": "application/json", "x-csrf-token": session.csrfToken,
        cookie: `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}` };
      const request = (url = "https://probe.example.com/notify?private=hidden", revision = rotation.site.revision) =>
        app.request(`/api/admin/v1/sites/${site.clientId}/webhooks/actions/test`, {
          method: "POST", headers, body: JSON.stringify({ revision, notify_url: url }),
        });
      assert.equal((await request(undefined, paused.revision)).status, 409);
      for (const url of ["http://probe.example.com/", "https://probe.example.com/#x", "https://another.example.com/"]) {
        assert.equal((await request(url)).status, 422);
      }
      assert.equal(seen.length, 0);
      for (const [scenario, dns, tls, status, error] of [
        ["ok", "ok", "ok", 200, null], ["ack", "ok", "ok", 200, "ack_json_invalid"],
        ["dns_failed", "failed", "unknown", null, "dns_failed"],
        ["tls_verification_failed", "ok", "failed", null, "tls_verification_failed"],
      ] as const) {
        mode = scenario;
        const response = await request();
        assert.equal(response.status, 200);
        const { data } = await response.json() as { data: Record<string, unknown> };
        assert.equal(data.event_id, seen.at(-1));
        assert.equal(data.acknowledged, !error);
        assert.equal(data.http_status, status);
        assert.equal(data.dns, dns);
        assert.equal(data.tls, tls);
        assert.equal(data.error_code, error);
        assert.doesNotMatch(JSON.stringify(data), /hidden|pp_wh_/);
      }
      assert.equal(new Set(seen).size, 4);
      f.database.read(db => {
        for (const table of ["payment_orders", "outbox_events", "native_event_log", "webhook_deliveries", "webhook_attempts"]) {
          assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get()!.n, 0n);
        }
        const rows = db.prepare("SELECT details_json FROM audit_events WHERE action='site.webhook_tested'").all();
        assert.equal(rows.length, 4);
        assert.doesNotMatch(JSON.stringify(rows), /hidden|pp_wh_/);
      });
    } finally { f.close(); }
  });

  it("keeps eight global slots, only one per site, and refills while a slow destination is blocked", async () => {
    const f = await createSitePaymentFixture();
    const slow = Promise.withResolvers<void>();
    const all = Promise.withResolvers<void>();
    const normalDone = Promise.withResolvers<void>();
    let dispatchedLate = false;
    let scheduler: WebhookScheduler | undefined;
    try {
      const sites = Array.from({ length: 10 }, (_, i) => configure(f, "slot" + i));
      for (const site of sites) createEvent(f, site.clientId, site.configuration.notification_origin + "/notify");
      const late = configure(f, "Later");
      const webhooks = new WebhookStore(f.database);
      const busy = new Set<string>();
      let firstId = "", peak = 0, delivered = 0;
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks, clock: f.now,
        transport: siteId => ({ async post() {
          firstId ||= siteId;
          assert.equal(busy.has(siteId), false);
          busy.add(siteId);
          peak = Math.max(peak, busy.size);
          await all.promise;
          if (siteId === firstId) await slow.promise;
          if (siteId === late.clientId) dispatchedLate = true;
          if (++delivered === 9) normalDone.resolve();
          busy.delete(siteId);
          return syntheticAck();
        } }),
      });
      // Exhaust the first trigger's entire budget while one site is still in flight.
      scheduler = new WebhookScheduler({ service: processor, store: webhooks, clock: f.now,
        maximumDeliveriesPerRun: sites.length });
      const run = scheduler.trigger();
      assert.equal(peak, 8);
      const diagnostic = (id: string) => processor.testWebhook({ siteId: id, revision: f.sites.get(id)!.revision,
        notifyUrl: f.sites.get(id)!.configuration.notification_origin + "/test", signal: AbortSignal.timeout(2000) });
      await assert.rejects(diagnostic(late.clientId), { code: "webhook_unavailable" });
      all.resolve();
      await normalDone.promise;
      assert.equal(busy.size, 1);
      await assert.rejects(diagnostic(firstId), { code: "webhook_unavailable" });
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(scheduler.health().lastSuccessAt);
      createEvent(f, firstId, f.sites.get(firstId)!.configuration.notification_origin + "/notify");
      createEvent(f, late.clientId, late.configuration.notification_origin + "/notify");
      const lateRun = await scheduler.trigger("new_event");
      assert.equal(lateRun.acknowledged, 1);
      assert.equal(dispatchedLate, true);
      assert.equal(delivered, 10);
      slow.resolve();
      assert.equal((await run).acknowledged, 10);
      assert.equal((await scheduler.trigger()).acknowledged, 1);
      assert.equal(peak, 8);
      assert.equal(webhooks.counts().pending, 0);
      assert.equal(f.database.integrityCheck().ok, true);
    } finally {
      all.resolve();
      slow.resolve();
      await scheduler?.stop();
      f.close();
    }
  });

  it("cancels a dual signature if its previous key is revoked during DNS resolution", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = configure(f, "Revoked");
      const rotated = f.sites.rotateSecret(site.clientId, "webhook_secret", site.revision, audit, f.now());
      createEvent(f, site.clientId, "https://revoked.example.com/notify");
      const webhooks = new WebhookStore(f.database);
      const signatures: number[] = [];
      const processor = new SiteWebhookProcessor({ sites: f.sites, webhooks, clock: f.now,
        transport: () => ({ async post(input) {
          signatures.push(input.headers["x-perpay-webhook-signature"]!.split(",").length);
          if (signatures.length === 1) f.sites.revokePrevious(site.clientId, "webhook_secret", rotated.site.revision, audit, f.now());
          input.beforeSend?.();
          return syntheticAck();
        } }),
      });
      assert.equal((await processor.processOne()).errorCode, "transport_cancelled_before_send");
      assert.equal((await processor.processOne()).outcome, "ACKNOWLEDGED");
      assert.deepEqual(signatures, [2, 1]);
      assert.equal(f.database.integrityCheck().ok, true);
    } finally { f.close(); }
  });
});
