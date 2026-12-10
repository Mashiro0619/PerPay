import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { appendAuditEvent } from "../src/database/identity-store.ts";
import { createApp } from "../src/http/app.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import { WebhookStore } from "../src/notifications/store.ts";
import { WebhookTransportError } from "../src/notifications/transport.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { AUDIT_UNASSOCIATED_SITE, type AuditEventPage } from "../src/shared/audit.ts";
import { beijingDate } from "../src/shared/created-dates.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

type Fixture = Awaited<ReturnType<typeof createSitePaymentFixture>>;
const AUDIT_ACTOR = { actorId: "admin" };

function timestamp(value: number) {
  return new Date(value + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
}

function configureSiteWithWebhooks(f: Fixture, label: string, domainSlug: string) {
  const site = f.createSite(label);
  f.sites.rotateSecret(site.clientId, "webhook_secret", 0, AUDIT_ACTOR, f.now());
  return f.sites.update(
    site.clientId,
    {
      revision: 1,
      configuration: {
        ...site.configuration,
        notifications_enabled: true,
        notification_origin: `https://${domainSlug}.example.com`,
      },
    },
    AUDIT_ACTOR,
    f.now(),
  );
}

function settleOrderWithWebhook(f: Fixture, clientId: string, notifyUrl: string, amountCents: number) {
  const order = f.orders
    .forSite(clientId)
    .create(
      createOrderRequestSchema.parse({
        merchant_order_no: `ord-${clientId}-${randomUUID().slice(0, 8)}`,
        idempotency_key: randomUUID(),
        amount_cents: amountCents,
        product_name: `商品-${clientId}`,
        notify_url: notifyUrl,
      }),
    ).order;
  const ledger = new LedgerStore(f.database);
  const occurredAt = order.createdAt + 1000;
  const now = order.createdAt + 2000;
  const run = ledger.startIngestRun({
    providerAccountKey: f.snapshot.activeProviderAccountKey!,
    start: timestamp(order.createdAt - 60000),
    end: timestamp(order.createdAt + 60000),
    pageSize: 1,
    now,
  });
  const id = randomUUID();
  const amount = (order.payableAmountCents / 100).toFixed(2);
  const occurred = timestamp(occurredAt);
  const recorded = ledger.recordPage({
    ingestRunId: run.ingestRunId,
    page: {
      pageNo: 1,
      pageSize: 1,
      totalSize: 1,
      hasMore: false,
      details: [
        {
          raw: { account_log_id: id, amount, direction: "CREDIT", occurred_at: occurred },
          accountLogId: id,
          occurredAt: occurred,
          amount,
          direction: "CREDIT",
          alipayOrderNo: id,
          merchantOrderNo: null,
          transMemo: null,
          otherAccount: null,
        },
      ],
    },
    evidence: {
      httpStatus: 200,
      headers: {},
      body: JSON.stringify({ id, amount }),
      traceId: id,
      signatureVerified: true,
    },
    now,
  });
  const entry = recorded.normalized[0];
  assert.equal(entry?.kind, "created");
  if (!entry || entry.kind !== "created") throw new Error("missing test ledger entry");
  new ReconciliationStore(f.database).settleManually({
    financialOperationId: randomUUID(),
    orderId: order.orderId,
    ledgerEntryId: entry.entry.ledgerEntryId,
    actorId: "admin",
    now: now + 1,
  });
  f.setNow(now + 10);
  return order;
}

async function createHttpHarness() {
  const f = await createSitePaymentFixture();
  const webhooks = new WebhookStore(f.database);
  const app = createApp({
    ...f,
    webhookStore: webhooks,
    clock: f.now,
    startedAt: new Date(f.now()),
  });
  const session = await f.identity.login(HTTP_TEST_ADMIN_PASSWORD);
  const headers = {
    cookie: `perpay_session=${session.sessionToken}; perpay_csrf=${session.csrfToken}`,
    "x-csrf-token": session.csrfToken,
    origin: f.config.publicOrigin,
    "content-type": "application/json",
  };
  return { ...f, webhooks, app, headers };
}

describe("multi-site filtering across orders, notifications, work items, and audit", () => {
  it("filters orders, binds cursors canonically, exports multi-site CSV, and enforces workspace & analytics boundaries", async () => {
    const f = await createHttpHarness();
    try {
      const a = f.createSite("站点甲");
      const b = f.createSite("站点乙");
      const c = f.createSite("站点丙");
      const orderA = f.orders
        .forSite(a.clientId)
        .create(
          createOrderRequestSchema.parse({
            merchant_order_no: "multi-a-1",
            idempotency_key: randomUUID(),
            amount_cents: 100,
            product_name: "甲商品",
          }),
        ).order;
      f.setNow(f.now() + 10);
      const orderB = f.orders
        .forSite(b.clientId)
        .create(
          createOrderRequestSchema.parse({
            merchant_order_no: "multi-b-1",
            idempotency_key: randomUUID(),
            amount_cents: 200,
            product_name: "乙商品",
          }),
        ).order;
      f.setNow(f.now() + 10);
      const orderC = f.orders
        .forSite(c.clientId)
        .create(
          createOrderRequestSchema.parse({
            merchant_order_no: "multi-c-1",
            idempotency_key: randomUUID(),
            amount_cents: 300,
            product_name: "丙商品",
          }),
        ).order;

      const pair = `${a.clientId},${b.clientId}`;
      const reversed = `${b.clientId},${a.clientId}`;
      const first = await f.app.request(`/api/admin/v1/orders?limit=1&api_client_id=${encodeURIComponent(pair)}`, {
        headers: f.headers,
      });
      assert.equal(first.status, 200);
      const firstBody = (await first.json()) as {
        data: Array<{ order_id: string }>;
        page: { next_cursor: string | null };
      };
      assert.equal(firstBody.data.length, 1);
      assert.ok(firstBody.page.next_cursor);

      // Reversed order of the same site set produces the same canonical cursor scope.
      const second = await f.app.request(
        `/api/admin/v1/orders?limit=1&api_client_id=${encodeURIComponent(reversed)}&cursor=${encodeURIComponent(firstBody.page.next_cursor)}`,
        { headers: f.headers },
      );
      assert.equal(second.status, 200);
      const secondBody = (await second.json()) as {
        data: Array<{ order_id: string }>;
        page: { next_cursor: string | null };
      };
      assert.equal(secondBody.page.next_cursor, null);
      assert.deepEqual(
        new Set([...firstBody.data, ...secondBody.data].map((row) => row.order_id)),
        new Set([orderA.orderId, orderB.orderId]),
      );

      // Mismatched site set or anti-HPP duplicate query params or malformed trailing comma -> 422.
      for (const query of [
        `limit=1&api_client_id=${encodeURIComponent(`${a.clientId},${c.clientId}`)}&cursor=${encodeURIComponent(firstBody.page.next_cursor)}`,
        `limit=1&api_client_id=${encodeURIComponent(a.clientId)}&cursor=${encodeURIComponent(firstBody.page.next_cursor)}`,
        `api_client_id=${encodeURIComponent(a.clientId)}&api_client_id=${encodeURIComponent(b.clientId)}`,
        `api_client_id=${encodeURIComponent(`${a.clientId},`)}`,
      ]) {
        assert.equal(
          (await f.app.request(`/api/admin/v1/orders?${query}`, { headers: f.headers })).status,
          422,
          query,
        );
      }

      // Multi-site CSV export via api_client_ids includes A + B and excludes C.
      const day = beijingDate(f.now());
      const exported = await f.app.request("/api/admin/v1/orders/export", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          api_client_ids: [b.clientId, a.clientId],
          created_from: day,
          created_to: day,
        }),
      });
      assert.equal(exported.status, 200);
      const csv = await exported.text();
      assert.ok(csv.includes(orderA.orderId) && csv.includes(orderB.orderId));
      assert.equal(csv.includes(orderC.orderId), false);

      // Export audit event leaves single-site site_id null and records canonical api_client_ids in details.
      const auditList = await f.app.request("/api/admin/v1/audit-events?action=orders.export_generated&limit=1", {
        headers: f.headers,
      });
      assert.equal(auditList.status, 200);
      const auditEvents = ((await auditList.json()) as AuditEventPage).data;
      assert.equal(auditEvents.length, 1);
      assert.equal(auditEvents[0]?.site_id, null);
      const auditDetailRes = await f.app.request(
        `/api/admin/v1/audit-events/core/${auditEvents[0]!.event_id}`,
        { headers: f.headers },
      );
      assert.equal(auditDetailRes.status, 200);
      const auditDetail = (await auditDetailRes.json()) as {
        data: { details: { api_client_ids?: string[] } };
      };
      assert.deepEqual(auditDetail.data.details.api_client_ids, [a.clientId, b.clientId].sort());

      // Reject mutually exclusive api_client_id + api_client_ids, single-site workspace api_client_ids, and multi-site analytics.
      assert.equal(
        (
          await f.app.request("/api/admin/v1/orders/export", {
            method: "POST",
            headers: f.headers,
            body: JSON.stringify({
              api_client_id: a.clientId,
              api_client_ids: [b.clientId],
              created_from: day,
              created_to: day,
            }),
          })
        ).status,
        422,
      );
      assert.equal(
        (
          await f.app.request(`/api/admin/v1/sites/${a.clientId}/orders/export`, {
            method: "POST",
            headers: f.headers,
            body: JSON.stringify({
              api_client_ids: [a.clientId, b.clientId],
              created_from: day,
              created_to: day,
            }),
          })
        ).status,
        422,
      );
      assert.equal(
        (
          await f.app.request(
            `/api/admin/v1/system/analytics?api_client_id=${encodeURIComponent(pair)}`,
            { headers: f.headers },
          )
        ).status,
        422,
      );
    } finally {
      f.close();
    }
  });

  it("filters notifications and work items across multiple sites including summary and bulk ignore actions", async () => {
    const f = await createHttpHarness();
    try {
      const a = configureSiteWithWebhooks(f, "站点A", "site-a");
      const b = configureSiteWithWebhooks(f, "站点B", "site-b");
      const c = configureSiteWithWebhooks(f, "站点C", "site-c");

      const orderA = settleOrderWithWebhook(f, a.clientId, "https://site-a.example.com/hook", 1000);
      const orderB = settleOrderWithWebhook(f, b.clientId, "https://site-b.example.com/hook", 2000);
      const orderC = settleOrderWithWebhook(f, c.clientId, "https://site-c.example.com/hook", 3000);

      // Force all 3 deliveries into terminal DEAD_LETTER so they appear in both notifications and work-items.
      const processor = new SiteWebhookProcessor({
        sites: f.sites,
        webhooks: f.webhooks,
        clock: f.now,
        transport: () => ({
          async post() {
            throw new WebhookTransportError({
              code: "target_address_forbidden",
              message: "terminal test failure",
              retryable: false,
            });
          },
        }),
      });
      while ((await processor.processOne()).processed) {
        // Drain all 3 deliveries into DEAD_LETTER
      }

      const pair = `${a.clientId},${b.clientId}`;
      const reversed = `${b.clientId},${a.clientId}`;

      // 1. Notifications list + canonical cursor pagination
      const notifPage1 = await f.app.request(
        `/api/admin/v1/webhooks/deliveries?limit=1&api_client_id=${encodeURIComponent(pair)}`,
        { headers: f.headers },
      );
      assert.equal(notifPage1.status, 200);
      const notif1Body = (await notifPage1.json()) as {
        data: Array<{ delivery_id: string; event: { order_id: string } }>;
        page: { next_cursor: string | null };
      };
      assert.equal(notif1Body.data.length, 1);
      assert.ok(notif1Body.page.next_cursor);

      const notifPage2 = await f.app.request(
        `/api/admin/v1/webhooks/deliveries?limit=1&api_client_id=${encodeURIComponent(reversed)}&cursor=${encodeURIComponent(notif1Body.page.next_cursor)}`,
        { headers: f.headers },
      );
      assert.equal(notifPage2.status, 200);
      const notif2Body = (await notifPage2.json()) as {
        data: Array<{ delivery_id: string; event: { order_id: string } }>;
        page: { next_cursor: string | null };
      };
      assert.equal(notif2Body.page.next_cursor, null);
      const notifOrders = new Set([
        ...notif1Body.data.map((d) => d.event.order_id),
        ...notif2Body.data.map((d) => d.event.order_id),
      ]);
      assert.deepEqual(notifOrders, new Set([orderA.orderId, orderB.orderId]));
      assert.equal(notifOrders.has(orderC.orderId), false);

      // Mismatched cursor & anti-HPP rejected on notifications
      assert.equal(
        (
          await f.app.request(
            `/api/admin/v1/webhooks/deliveries?limit=1&api_client_id=${encodeURIComponent(`${a.clientId},${c.clientId}`)}&cursor=${encodeURIComponent(notif1Body.page.next_cursor)}`,
            { headers: f.headers },
          )
        ).status,
        422,
      );
      assert.equal(
        (
          await f.app.request(
            `/api/admin/v1/webhooks/deliveries?api_client_id=${a.clientId}&api_client_id=${b.clientId}`,
            { headers: f.headers },
          )
        ).status,
        422,
      );

      // 2. Work items summary & list across multiple sites
      const summary = await f.app.request(
        `/api/admin/v1/work-items/summary?api_client_id=${encodeURIComponent(pair)}`,
        { headers: f.headers },
      );
      assert.equal(summary.status, 200);
      assert.deepEqual(((await summary.json()) as { data: unknown }).data, { total: 2 });

      const workPage1 = await f.app.request(
        `/api/admin/v1/work-items?limit=1&api_client_id=${encodeURIComponent(pair)}`,
        { headers: f.headers },
      );
      assert.equal(workPage1.status, 200);
      const work1Body = (await workPage1.json()) as {
        data: Array<{ type: string; resource_id: string; order_summary?: { order_id: string } }>;
        page: { next_cursor: string | null };
      };
      assert.equal(work1Body.data.length, 1);
      assert.ok(work1Body.page.next_cursor);

      const workPage2 = await f.app.request(
        `/api/admin/v1/work-items?limit=1&api_client_id=${encodeURIComponent(reversed)}&cursor=${encodeURIComponent(work1Body.page.next_cursor)}`,
        { headers: f.headers },
      );
      assert.equal(workPage2.status, 200);
      const work2Body = (await workPage2.json()) as {
        data: Array<{ type: string; resource_id: string; order_summary?: { order_id: string } }>;
        page: { next_cursor: string | null };
      };
      assert.equal(work2Body.page.next_cursor, null);
      const allABItems = [...work1Body.data, ...work2Body.data];
      assert.deepEqual(
        new Set(allABItems.map((item) => item.order_summary?.order_id)),
        new Set([orderA.orderId, orderB.orderId]),
      );

      // Unallocated ledger conflicts are never included in multi-site scoped queries
      const conflictScoped = await f.app.request(
        `/api/admin/v1/work-items?type=LEDGER_CONFLICT&api_client_id=${encodeURIComponent(pair)}`,
        { headers: f.headers },
      );
      assert.equal(conflictScoped.status, 200);
      assert.deepEqual(((await conflictScoped.json()) as { data: unknown[] }).data, []);

      // Fetch site C's work item so we can verify cross-site rejection
      const workCRes = await f.app.request(`/api/admin/v1/work-items?api_client_id=${c.clientId}`, {
        headers: f.headers,
      });
      const workCBody = (await workCRes.json()) as {
        data: Array<{ type: string; resource_id: string }>;
      };
      assert.equal(workCBody.data.length, 1);
      const itemC = workCBody.data[0]!;
      const itemA = allABItems.find((item) => item.order_summary?.order_id === orderA.orderId)!;

      // 3. ignore-selected with api_client_ids rejects site C item (404 work_item_not_found) and succeeds for site A item
      const conflictIgnore = await f.app.request("/api/admin/v1/work-items/actions/ignore-selected", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          operation_id: randomUUID(),
          api_client_ids: [a.clientId, b.clientId],
          items: [{ type: itemC.type, resource_id: itemC.resource_id }],
        }),
      });
      assert.equal(conflictIgnore.status, 404);
      assert.equal(
        ((await conflictIgnore.json()) as { error: { code: string } }).error.code,
        "order_not_found",
      );

      const ignoreSelected = await f.app.request("/api/admin/v1/work-items/actions/ignore-selected", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          operation_id: randomUUID(),
          api_client_ids: [b.clientId, a.clientId],
          items: [{ type: itemA.type, resource_id: itemA.resource_id }],
        }),
      });
      assert.equal(ignoreSelected.status, 200);
      const selectedResult = (await ignoreSelected.json()) as {
        data: { ignored_count: number; api_client_ids?: string[] };
      };
      assert.equal(selectedResult.data.ignored_count, 1);
      assert.deepEqual(selectedResult.data.api_client_ids, [a.clientId, b.clientId].sort());

      // Single-site workspace rejects api_client_ids in body
      assert.equal(
        (
          await f.app.request(`/api/admin/v1/sites/${a.clientId}/work-items/actions/ignore-selected`, {
            method: "POST",
            headers: f.headers,
            body: JSON.stringify({
              operation_id: randomUUID(),
              api_client_ids: [a.clientId, b.clientId],
              items: [{ type: itemA.type, resource_id: itemA.resource_id }],
            }),
          })
        ).status,
        422,
      );

      // 4. ignore-all with api_client_ids ignores remaining B item, replays canonically with reversed order, and leaves C active
      const ignoreAllOpId = randomUUID();
      const ignoreAll = await f.app.request("/api/admin/v1/work-items/actions/ignore-all", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          operation_id: ignoreAllOpId,
          type: "ALL",
          api_client_ids: [a.clientId, b.clientId],
        }),
      });
      assert.equal(ignoreAll.status, 200);
      const ignoreAllBody = (await ignoreAll.json()) as {
        data: { ignored_count: number; api_client_ids?: string[] };
      };
      assert.equal(ignoreAllBody.data.ignored_count, 1);
      assert.deepEqual(ignoreAllBody.data.api_client_ids, [a.clientId, b.clientId].sort());

      // Replay with reversed order returns the same result idempotently
      const replay = await f.app.request("/api/admin/v1/work-items/actions/ignore-all", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          operation_id: ignoreAllOpId,
          type: "ALL",
          api_client_ids: [b.clientId, a.clientId],
        }),
      });
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), ignoreAllBody);

      // Site C still has 1 active work item; A+B has 0
      const summaryAfterAB = await f.app.request(
        `/api/admin/v1/work-items/summary?api_client_id=${encodeURIComponent(pair)}`,
        { headers: f.headers },
      );
      assert.deepEqual(((await summaryAfterAB.json()) as { data: unknown }).data, { total: 0 });
      const summaryAfterC = await f.app.request(
        `/api/admin/v1/work-items/summary?api_client_id=${c.clientId}`,
        { headers: f.headers },
      );
      assert.deepEqual(((await summaryAfterC.json()) as { data: unknown }).data, { total: 1 });
    } finally {
      f.close();
    }
  });

  it("filters audit logs across multiple sites including unassociated events, deduplicated activity, cursors, and CSV export", async () => {
    const f = await createHttpHarness();
    try {
      const a = f.createSite("审计站点甲");
      const b = f.createSite("审计站点乙");
      const c = f.createSite("审计站点丙");
      const t0 = f.now();

      const evA = f.database.write((db) =>
        appendAuditEvent(db, {
          occurredAt: t0 + 1,
          actorType: "ADMIN",
          actorId: "admin",
          action: "orders.multi_audit_probe",
          outcome: "SUCCESS",
          context: { siteId: a.clientId, siteName: "审计站点甲" },
        }),
      );
      const evB = f.database.write((db) =>
        appendAuditEvent(db, {
          occurredAt: t0 + 2,
          actorType: "ADMIN",
          actorId: "admin",
          action: "orders.multi_audit_probe",
          outcome: "SUCCESS",
          context: { siteId: b.clientId, siteName: "审计站点乙" },
        }),
      );
      const evC = f.database.write((db) =>
        appendAuditEvent(db, {
          occurredAt: t0 + 3,
          actorType: "ADMIN",
          actorId: "admin",
          action: "orders.multi_audit_probe",
          outcome: "SUCCESS",
          context: { siteId: c.clientId, siteName: "审计站点丙" },
        }),
      );
      const evUnassociated = f.database.write((db) =>
        appendAuditEvent(db, {
          occurredAt: t0 + 4,
          actorType: "ADMIN",
          actorId: "admin",
          action: "orders.multi_audit_probe",
          outcome: "SUCCESS",
          context: { siteId: null },
        }),
      );

      // 1. Two real sites: A + B excludes C and unassociated
      const abRes = await f.app.request(
        `/api/admin/v1/audit-events?action=orders.multi_audit_probe&site_id=${encodeURIComponent(`${a.clientId},${b.clientId}`)}`,
        { headers: f.headers },
      );
      assert.equal(abRes.status, 200);
      const abBody = (await abRes.json()) as AuditEventPage;
      assert.deepEqual(
        new Set(abBody.data.map((r) => r.event_id)),
        new Set([evA.eventId, evB.eventId]),
      );

      // 2. Mix real site + unassociated with cursor pagination and reversed query order
      const mix1 = await f.app.request(
        `/api/admin/v1/audit-events?limit=1&action=orders.multi_audit_probe&site_id=${encodeURIComponent(`${a.clientId},${AUDIT_UNASSOCIATED_SITE}`)}`,
        { headers: f.headers },
      );
      assert.equal(mix1.status, 200);
      const mix1Body = (await mix1.json()) as AuditEventPage;
      assert.equal(mix1Body.data.length, 1);
      assert.ok(mix1Body.page.next_cursor);

      const mix2 = await f.app.request(
        `/api/admin/v1/audit-events?limit=1&action=orders.multi_audit_probe&site_id=${encodeURIComponent(`${AUDIT_UNASSOCIATED_SITE},${a.clientId}`)}&cursor=${encodeURIComponent(mix1Body.page.next_cursor)}`,
        { headers: f.headers },
      );
      assert.equal(mix2.status, 200);
      const mix2Body = (await mix2.json()) as AuditEventPage;
      assert.equal(mix2Body.page.next_cursor, null);
      assert.deepEqual(
        new Set([...mix1Body.data, ...mix2Body.data].map((r) => r.event_id)),
        new Set([evA.eventId, evUnassociated.eventId]),
      );

      // 3. Deduplicated core + activity query with multi-site + unassociated
      const dedupRes = await f.app.request(
        `/api/admin/v1/audit-events?deduplicate_http=true&action=orders.multi_audit_probe&site_id=${encodeURIComponent(`${a.clientId},${AUDIT_UNASSOCIATED_SITE}`)}`,
        { headers: f.headers },
      );
      assert.equal(dedupRes.status, 200);
      const dedupBody = (await dedupRes.json()) as AuditEventPage;
      assert.deepEqual(
        new Set(dedupBody.data.map((r) => r.event_id)),
        new Set([evA.eventId, evUnassociated.eventId]),
      );

      // 4. Multi-site audit CSV export
      const day = beijingDate(t0 + 4);
      const exportRes = await f.app.request("/api/admin/v1/audit-events/export", {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          action: "orders.multi_audit_probe",
          site_id: `${AUDIT_UNASSOCIATED_SITE},${a.clientId}`,
          created_from: day,
          created_to: day,
        }),
      });
      assert.equal(exportRes.status, 200);
      const csv = await exportRes.text();
      assert.ok(csv.includes(evA.eventId) && csv.includes(evUnassociated.eventId));
      assert.equal(csv.includes(evB.eventId), false);
      assert.equal(csv.includes(evC.eventId), false);

      // 5. Reject mismatched cursor, duplicate site_id param, and malformed empty segment
      for (const query of [
        `limit=1&action=orders.multi_audit_probe&site_id=${encodeURIComponent(`${b.clientId},${AUDIT_UNASSOCIATED_SITE}`)}&cursor=${encodeURIComponent(mix1Body.page.next_cursor)}`,
        `site_id=${encodeURIComponent(a.clientId)}&site_id=${encodeURIComponent(b.clientId)}`,
        `site_id=${encodeURIComponent(`${a.clientId},`)}`,
      ]) {
        assert.equal(
          (await f.app.request(`/api/admin/v1/audit-events?${query}`, { headers: f.headers })).status,
          422,
          query,
        );
      }
    } finally {
      f.close();
    }
  });
});
