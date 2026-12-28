import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import {
  ensureAnalyticsDailyIndex,
  indexAnalyticsDaily,
  warmAnalyticsDailyIndex,
} from "../src/database/analytics-daily-index.ts";
import {
  confirmedTotalsDayRange,
  ensureConfirmedTotalsIndex,
  warmConfirmedTotalsIndex,
} from "../src/database/confirmed-totals-index.ts";
import {
  ensureWorkItemsIndex,
  warmWorkItemsIndex,
} from "../src/database/work-items-index.ts";
import {
  adminActiveIgnoredWorkItemIds,
  adminWorkItemPage,
  adminWorkItemSummary,
  ignoreAllAdminWorkItems,
  restoreAdminWorkItem,
  searchAdminWorkItems,
  workItemsCte,
} from "../src/http/admin-work-items.ts";
import { siteOverview, warmSiteOverviewIndexes } from "../src/http/site-overview.ts";
import { systemAnalytics } from "../src/http/system-analytics.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { WebhookScheduler } from "../src/notifications/scheduler.ts";
import { WebhookStore } from "../src/notifications/store.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { recordLedgerEntry } from "./reconciliation-http-fixture.ts";
import { configureTestSiteNotifications } from "./site-notification-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

const DAY_MS = 86_400_000;
const OFFSET_MS = 8 * 3_600_000;
const providerTime = (ms: number) =>
  new Date(ms + OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");

describe("incremental confirmed-totals and active-work-items indexes", () => {
  it("stays exact across rollback rowid reuse, Beijing midnight, reversal, re-confirmation, and site deletion", async () => {
    const f = await createSitePaymentFixture();
    try {
      const midnight = Math.floor((f.now() + OFFSET_MS + 60_000) / DAY_MS) * DAY_MS - OFFSET_MS + DAY_MS;
      const day1 = midnight - 30_000;
      const day2 = midnight + 30_000;
      f.setNow(day1);

      const alpha = f.createSite("Index Alpha");
      const beta = f.createSite("Index Beta");
      const ledger = new LedgerStore(f.database);
      const reconciliation = new ReconciliationStore(f.database);

      // Warm indexes while empty to ensure incremental catch-up works from rowid 0.
      await warmSiteOverviewIndexes(f.database);
      assert.equal(f.database.read((db) => ensureConfirmedTotalsIndex(db)), true);

      const createOrder = (clientId: string, no: string, amount: number) =>
        f.orders.forSite(clientId).create(createOrderRequestSchema.parse({
          merchant_order_no: no,
          idempotency_key: no,
          product_name: no,
          amount_cents: amount,
        })).order;

      const orderA = createOrder(alpha.clientId, "idx-a-1", 1000);
      const orderB = createOrder(beta.clientId, "idx-b-1", 2000);

      const creditA = recordLedgerEntry(
        ledger,
        { start: providerTime(day1 - 60_000), end: providerTime(day2 + 60_000) },
        "ext-a-1",
        orderA.payableAmountCents,
        day1 + 1_000,
        day1 + 2_000,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );

      // Force a settlement rollback after inserting into outbox_events, then confirm for real
      // so the rolled-back outbox rowid is reused.
      const rollbackReconciliation = new ReconciliationStore({
        read: (op) => f.database.read(op),
        write: (op) =>
          f.database.write((db) => {
            op(db);
            throw new Error("forced_settlement_rollback");
          }),
      });
      assert.throws(
        () => rollbackReconciliation.reconcileEntry(creditA.ledgerEntryId, day1 + 5_000),
        /forced_settlement_rollback/,
      );
      assert.equal(siteOverview(f.database, new URLSearchParams("range=7"), day1 + 5_000).total_confirmed_amount_cents, 0);

      const settledA = reconciliation.reconcileEntry(creditA.ledgerEntryId, day1 + 5_000);
      assert.equal(settledA.kind, "auto_settled");
      const overviewDay1 = siteOverview(f.database, new URLSearchParams("range=7&sort_by=amount"), day1 + 5_000);
      assert.equal(overviewDay1.total_confirmed_amount_cents, creditA.amountCents);
      assert.equal(overviewDay1.data.find((s) => s.client_id === alpha.clientId)?.confirmed_amount_cents, creditA.amountCents);

      // Reverse on day 2 and re-confirm with a different amount; also settle beta on day 2.
      f.setNow(day2);
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(),
        paymentMatchId: settledA.paymentMatchId,
        actorId: "admin",
        reason: "核对后撤销",
        now: day2,
      });
      const creditA2 = recordLedgerEntry(
        ledger,
        { start: providerTime(day1 - 60_000), end: providerTime(day2 + 60_000) },
        "ext-a-2",
        orderA.payableAmountCents + 50,
        day2 + 1_000,
        day2 + 2_000,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );
      reconciliation.settleManually({
        financialOperationId: randomUUID(),
        orderId: orderA.orderId,
        ledgerEntryId: creditA2.ledgerEntryId,
        actorId: "admin",
        reason: "差额人工确认",
        now: day2 + 3_000,
      });
      const creditB = recordLedgerEntry(
        ledger,
        { start: providerTime(day1 - 60_000), end: providerTime(day2 + 60_000) },
        "ext-b-1",
        orderB.payableAmountCents,
        day2 + 4_000,
        day2 + 5_000,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );
      const settledB = reconciliation.reconcileEntry(creditB.ledgerEntryId, day2 + 6_000);
      assert.equal(settledB.kind, "auto_settled");

      const overviewDay2 = siteOverview(f.database, new URLSearchParams("range=7&sort_by=amount"), day2 + 6_000);
      const expectedTotal = creditA.amountCents + creditA2.amountCents + creditB.amountCents;
      assert.equal(overviewDay2.total_confirmed_amount_cents, expectedTotal);
      assert.equal(overviewDay2.data.find((s) => s.client_id === alpha.clientId)?.confirmed_count, 2);
      assert.equal(
        overviewDay2.data.find((s) => s.client_id === alpha.clientId)?.confirmed_amount_cents,
        creditA.amountCents + creditA2.amountCents,
      );
      assert.equal(
        overviewDay2.data.find((s) => s.client_id === beta.clientId)?.confirmed_amount_cents,
        creditB.amountCents,
      );

      // Verify systemAnalytics matches raw outbox_events totals across ranges.
      for (const range of [7, 30, 90]) {
        const analytics = systemAnalytics(f.database, range, day2 + 6_000);
        assert.deepEqual(analytics.confirmations, { count: 3, amount_cents: expectedTotal });
        const alphaAnalytics = systemAnalytics(f.database, range, day2 + 6_000, alpha.clientId);
        assert.deepEqual(alphaAnalytics.confirmations, {
          count: 2,
          amount_cents: creditA.amountCents + creditA2.amountCents,
        });
      }

      // Day range helper rejects non-midnight boundaries and negative ranges.
      assert.equal(confirmedTotalsDayRange(-1, DAY_MS), null);
      assert.equal(confirmedTotalsDayRange(day1, day2), null);
      assert.ok(confirmedTotalsDayRange(midnight - 7 * DAY_MS, midnight));
    } finally {
      f.close();
    }
  });

  it("keeps paging when the ordered prefix contains exactly one page for a site", async () => {
    const f = await createSitePaymentFixture();
    try {
      await warmWorkItemsIndex(f.database);
      // All timestamps tie. Three visible entries precede a long run from another site.
      const insert = f.database.read(db => db.prepare(`
        INSERT INTO active_work_items(kind, item_id, provider_account_key, status, category,
                                     created_at, actionable_at, priority, site_id)
        VALUES('FINANCIAL_EXCEPTION', ?, 'primary', 'OPEN', 'AMOUNT', 100, 100, 1, ?)
      `));
      const selected: string[] = [];
      for (let i = 1; i <= 90; i++) {
        const id = i.toString(16).padStart(8, "0") + "-1111-4111-9111-111111111111";
        const site = i <= 3 || i > 50 ? "site_a" : "site_b";
        insert.run(id, site);
        if (site === "site_a") selected.push(id);
      }
      const query = { q: "", sortBy: "priority", sortOrder: "asc" } as const;
      const input = { apiClientId: "site_a", type: "ALL", limit: 3, query } as const;
      const first = adminWorkItemPage(f.database, { ...input, cursor: null });
      assert.deepEqual(first.items.map(item => item.itemId), selected.slice(0, 3));
      assert.ok(first.nextCursor);
      const second = adminWorkItemPage(f.database, { ...input, cursor: first.nextCursor });
      assert.deepEqual(second.items.map(item => item.itemId), selected.slice(3, 6));
    } finally {
      f.close();
    }
  });

  it("keeps a partially indexed reminder table private and retries only the failed step", async () => {
    const f = await createSitePaymentFixture();
    try {
      const db = f.database.read(connection => connection);
      db.exec(`
        CREATE TEMP TABLE occupied(value);
        CREATE INDEX temp.active_work_items_count_idx ON occupied(value);
      `);
      await assert.rejects(warmWorkItemsIndex(f.database), /active_work_items_count_idx already exists/);
      assert.equal(f.database.write(ensureWorkItemsIndex), false);
      db.exec("DROP TABLE temp.occupied");

      // Repeating setup or the priority-index step would now fail with a duplicate name.
      await Promise.all([warmWorkItemsIndex(f.database), warmWorkItemsIndex(f.database)]);
      assert.equal(f.database.write(ensureWorkItemsIndex), true);
      assert.ok(db.prepare("SELECT 1 FROM pragma_index_list('active_work_items') WHERE name = 'active_work_items_count_idx'").get());
    } finally {
      f.close();
    }
  });

  it("synchronizes active_work_items through delivery failures, redeliveries, ignores, restores, revocations, origin edits, and rollbacks", async (t) => {
    const f = await createSitePaymentFixture();
    try {
      const alpha = f.createSite("Work Alpha");
      const beta = f.createSite("Work Beta");
      const originA = "https://alpha.example.test";
      const originB = "https://beta.example.test";
      const auditCtx = { actorId: "admin", requestId: "work-index-test", remoteAddressHash: "0".repeat(64) };
      const siteA = configureTestSiteNotifications(f.sites, alpha.clientId, {
        enabled: true,
        allowed_origin: originA,
        timeout_milliseconds: 5000,
        maximum_attempts: 2,
        retry_base_seconds: 1,
        retry_maximum_seconds: 10,
      }, auditCtx);
      const siteB = configureTestSiteNotifications(f.sites, beta.clientId, {
        enabled: true,
        allowed_origin: originB,
        timeout_milliseconds: 5000,
        maximum_attempts: 2,
        retry_base_seconds: 1,
        retry_maximum_seconds: 10,
      }, auditCtx);

      const ledger = new LedgerStore(f.database);
      const reconciliation = new ReconciliationStore(f.database);
      const webhooks = new WebhookStore(f.database);

      // Warm index before mutations so triggers must track every transition.
      const connection = f.database.read(db => db);
      const prepare = t.mock.method(connection, "prepare");
      await warmWorkItemsIndex(f.database);
      const append = prepare.mock.calls.map(call => call.arguments[0]).find(sql =>
        sql.includes("INSERT OR REPLACE INTO active_work_items") && sql.includes("active_nf_source"),
      );
      prepare.mock.restore();
      assert.ok(append);
      const plan = connection.prepare("EXPLAIN QUERY PLAN " + append).all(JSON.stringify([randomUUID()]));
      assert.ok(plan.some(row => /SEARCH delivery .*delivery_id=/.test(String(row.detail))),
        "loading a notification slice must not scan the full delivery status index");
      assert.equal(f.database.read((db) => ensureWorkItemsIndex(db)), true);

      const assertMatchesRawCte = (label: string) => {
        // Unlike reminders, a dead delivery counts even while its site is paused.
        assert.deepEqual(webhooks.detailedCounts({ activePendingOnly: true }), webhooks.detailedCounts(), label);
        const rawSummary = f.database.read((db) =>
          db.prepare(
            workItemsCte(true, true) +
              `SELECT COUNT(*) AS total,
                      COALESCE(SUM(kind = 'FINANCIAL_EXCEPTION'), 0) AS financial_exceptions,
                      COALESCE(SUM(kind = 'LEDGER_CONFLICT'), 0) AS ledger_conflicts,
                      COALESCE(SUM(kind = 'NOTIFICATION_FAILURE'), 0) AS notification_failures
                 FROM work_items WHERE ignored = 0 AND actionable = 1`,
          ).get() as Record<string, bigint | number>,
        );
        const indexedSummary = adminWorkItemSummary(f.database);
        assert.deepEqual(
          indexedSummary,
          {
            total: Number(rawSummary.total),
            financial_exceptions: Number(rawSummary.financial_exceptions),
            ledger_conflicts: Number(rawSummary.ledger_conflicts),
            notification_failures: Number(rawSummary.notification_failures),
          },
          `global summary mismatch at ${label}`,
        );
        for (const clientId of [alpha.clientId, beta.clientId]) {
          const rawSite = f.database.read((db) =>
            db.prepare(
              workItemsCte(true, true) +
                `SELECT COUNT(*) AS total FROM work_items
                  WHERE ignored = 0 AND actionable = 1
                    AND order_id IN (SELECT order_id FROM payment_orders WHERE api_client_id = ?)`,
            ).get(clientId) as { total: bigint | number },
          );
          assert.equal(
            adminWorkItemSummary(f.database, clientId).total,
            Number(rawSite.total),
            `site ${clientId} summary mismatch at ${label}`,
          );
        }
        const overviewWork = siteOverview(f.database, new URLSearchParams("range=7&sort_by=work_items"), f.now());
        for (const site of overviewWork.data) {
          assert.equal(
            site.work_items,
            adminWorkItemSummary(f.database, site.client_id).total,
            `siteOverview work_items mismatch for ${site.client_id} at ${label}`,
          );
        }
      };

      const settleWithWebhook = (clientId: string, no: string, amount: number, notifyUrl: string) => {
        const order = f.orders.forSite(clientId).create(createOrderRequestSchema.parse({
          merchant_order_no: no,
          idempotency_key: no,
          product_name: no,
          amount_cents: amount,
          notify_url: notifyUrl,
        })).order;
        const entry = recordLedgerEntry(
          ledger,
          { start: providerTime(f.now() - 60_000), end: providerTime(f.now() + 60_000) },
          "ext-" + no,
          order.payableAmountCents,
          f.now() + 1_000,
          f.now() + 2_000,
          "CREDIT",
          f.snapshot.activeProviderAccountKey!,
        );
        f.setNow(f.now() + 3_000);
        const settled = reconciliation.reconcileEntry(entry.ledgerEntryId, f.now());
        assert.equal(settled.kind, "auto_settled");

        return { order, settled };
      };

      const a1 = settleWithWebhook(alpha.clientId, "wi-a1", 1000, originA + "/hook");
      const b1 = settleWithWebhook(beta.clientId, "wi-b1", 1100, originB + "/hook");
      const scheduler = new WebhookScheduler({
        store: webhooks,
        service: { processOne: async () => ({
          processed: false, deliveryId: null, status: null, outcome: null, errorCode: null,
        }) },
      });
      assert.equal((await scheduler.trigger()).pending, true);
      assert.equal(scheduler.health().queuedDeliveries, 2);
      assertMatchesRawCte("after materialize PENDING");
      assert.equal(adminWorkItemSummary(f.database).total, 0);

      // Fail alpha delivery -> RETRY_WAIT (actionable = 1, priority = 0).
      const claimA = webhooks.claimNext({
        clientId: siteA.clientId,
        siteRevision: siteA.revision,
        now: f.now(),
        leaseMilliseconds: 30_000,
        maximumAttempts: 2,
      })!;
      assertMatchesRawCte("after first LEASED (never failed)");
      assert.throws(() => f.database.write((db) => {
        db.prepare(`UPDATE webhook_deliveries SET status = 'ACKNOWLEDGED', lease_token = NULL,
                    lease_expires_at = NULL, acknowledged_at = updated_at WHERE delivery_id = ?`)
          .run(claimA.delivery.deliveryId);
        assert.equal(scheduler.health().leasedDeliveries, 0);
        throw new Error("undo simulated acknowledgement");
      }), /undo simulated acknowledgement/);
      assert.equal(scheduler.health().leasedDeliveries, 1);
      webhooks.completeAttempt({
        deliveryId: claimA.delivery.deliveryId,
        attemptId: claimA.attempt.attemptId,
        leaseToken: claimA.attempt.leaseToken,
        outcome: "RETRYABLE_FAILURE",
        now: f.now() + 100,
        maximumAttempts: 2,
        retryBaseMilliseconds: 1000,
        retryMaximumMilliseconds: 5000,
        errorCode: "transport_timeout",
      });
      assertMatchesRawCte("after alpha RETRY_WAIT");
      assert.equal(scheduler.health().retryWaitDeliveries, 1);
      assert.equal(adminWorkItemSummary(f.database, alpha.clientId).notification_failures, 1);

      // Fail beta delivery twice -> DEAD_LETTER (priority = 1).
      const claimB1 = webhooks.claimNext({
        clientId: siteB.clientId,
        siteRevision: siteB.revision,
        now: f.now() + 200,
        leaseMilliseconds: 30_000,
        maximumAttempts: 2,
      })!;
      webhooks.completeAttempt({
        deliveryId: claimB1.delivery.deliveryId,
        attemptId: claimB1.attempt.attemptId,
        leaseToken: claimB1.attempt.leaseToken,
        outcome: "PERMANENT_FAILURE",
        now: f.now() + 300,
        maximumAttempts: 2,
        retryBaseMilliseconds: 1000,
        retryMaximumMilliseconds: 5000,
        errorCode: "http_client_error",
      });
      assertMatchesRawCte("after beta DEAD_LETTER");
      const signal = new AbortController().signal;
      for (const q of ["wi-a1", "wi-", "PAYMENT_CONFIRMED", "transport_timeout", "hook", "%_", "no-such-order"]) {
        const input = {
          type: "ALL", limit: 1, cursor: null,
          query: { q, sortBy: "priority", sortOrder: "desc" },
        } as const;
        const first = adminWorkItemPage(f.database, input);
        assert.deepEqual(await searchAdminWorkItems(f.database, input, signal), first, q);
        if (first.nextCursor) {
          const next = { ...input, cursor: first.nextCursor };
          assert.deepEqual(await searchAdminWorkItems(f.database, next, signal), adminWorkItemPage(f.database, next));
        }
        const notices = { limit: 1, query: { q, sortBy: "created_at", sortOrder: "desc" } } as const;
        const page = await webhooks.searchDeliveries(notices, signal);
        assert.deepEqual(page, webhooks.listDeliveries(notices));
        assert.equal(page.deliveries.length, ["wi-a1", "wi-", "transport_timeout", "hook"].includes(q) ? 1 : 0, q);
      }

      // Priority ordering puts DEAD_LETTER (beta) ahead of RETRY_WAIT (alpha).
      const activePage = adminWorkItemPage(f.database, {
        type: "ALL",
        cursor: null,
        limit: 10,
        query: { q: "", sortBy: "priority", sortOrder: "desc" },
      });
      assert.deepEqual(
        activePage.items.map((item) => item.itemId),
        [claimB1.delivery.deliveryId, claimA.delivery.deliveryId],
      );

      // Create an unmatched credit -> FINANCIAL_EXCEPTION (unassigned, global only).
      const orphan = recordLedgerEntry(
        ledger,
        { start: providerTime(f.now() - 60_000), end: providerTime(f.now() + 60_000) },
        "ext-orphan-1",
        9999,
        f.now() + 400,
        f.now() + 500,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );
      reconciliation.reconcileEntry(orphan.ledgerEntryId, f.now() + 600);
      assertMatchesRawCte("after unmatched credit exception");
      assert.equal(adminWorkItemSummary(f.database).financial_exceptions, 1);

      // Test rollback of ignoreAll does NOT remove items from active_work_items.
      f.database.write((db) => {
        db.exec("CREATE TEMP TRIGGER fail_ignore_state AFTER INSERT ON admin_work_item_states BEGIN SELECT RAISE(ABORT, 'rollback_ignore'); END");
      });
      assert.throws(
        () => ignoreAllAdminWorkItems(f.database, { operation_id: randomUUID(), type: "ALL", api_client_id: alpha.clientId }, { actorId: "admin", now: f.now() + 700 }),
        /rollback_ignore/,
      );
      f.database.write((db) => db.exec("DROP TRIGGER temp.fail_ignore_state"));
      assertMatchesRawCte("after rolled-back ignore");
      assert.equal(adminWorkItemSummary(f.database, alpha.clientId).notification_failures, 1);

      // Ignore alpha work items, check IGNORED visibility, then restore.
      ignoreAllAdminWorkItems(
        f.database,
        { operation_id: randomUUID(), type: "ALL", api_client_id: alpha.clientId },
        { actorId: "admin", now: f.now() + 800 },
      );
      assertMatchesRawCte("after ignore alpha");
      assert.equal(adminWorkItemSummary(f.database, alpha.clientId).total, 0);
      assert.equal(
        adminWorkItemPage(f.database, { type: "ALL", visibility: "IGNORED", apiClientId: alpha.clientId, cursor: null, limit: 10 }).items.length,
        1,
      );
      const lookup = t.mock.method(connection, "prepare");
      const deliveryId = claimA.delivery.deliveryId;
      const pageIds = [deliveryId, deliveryId, claimB1.delivery.deliveryId, randomUUID()];
      const hidden = adminActiveIgnoredWorkItemIds(f.database, "NOTIFICATION_FAILURE", pageIds);
      const readFlags = lookup.mock.calls.map(call => call.arguments[0]).find(sql => sql.includes("json_each"));
      lookup.mock.restore();
      assert.deepEqual([...hidden], [deliveryId]);
      assert.ok(readFlags);
      const flagsPlan = connection.prepare("EXPLAIN QUERY PLAN " + readFlags).all(JSON.stringify(pageIds), "NOTIFICATION_FAILURE");
      assert.ok(flagsPlan.some(row => /SEARCH state .*item_id=/.test(String(row.detail))),
        "reading a page of reminder flags must not scan all ignored history");
      restoreAdminWorkItem(
        f.database,
        { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: claimA.delivery.deliveryId },
        { actorId: "admin", now: f.now() + 900 },
      );
      assertMatchesRawCte("after restore alpha");
      assert.equal(adminWorkItemSummary(f.database, alpha.clientId).total, 1);

      // Change beta's notification_origin -> beta's DEAD_LETTER becomes inactive immediately without triggers on sites.
      const latestB = f.sites.get(beta.clientId)!;
      f.sites.update(beta.clientId, {
        revision: latestB.revision,
        configuration: { ...latestB.configuration, notification_origin: "https://changed-beta.example.test" },
      }, auditCtx);
      assertMatchesRawCte("after beta origin change");
      assert.equal(adminWorkItemSummary(f.database, beta.clientId).total, 0);

      // Restore beta's original notification_origin -> beta's DEAD_LETTER becomes active again.
      const latestB2 = f.sites.get(beta.clientId)!;
      f.sites.update(beta.clientId, {
        revision: latestB2.revision,
        configuration: { ...latestB2.configuration, notification_origin: originB },
      }, auditCtx);
      assertMatchesRawCte("after beta origin restore");
      assert.equal(adminWorkItemSummary(f.database, beta.clientId).total, 1);

      // Redeliver beta's DEAD_LETTER -> successor supersedes predecessor immediately.
      webhooks.replay({
        expectedClientId: beta.clientId,
        redeliveryId: randomUUID(),
        deliveryId: claimB1.delivery.deliveryId,
        actorId: "admin",
        reason: "手动补发验证索引",
        activeAllowedOrigin: originB,
        now: f.now() + 1_000,
      });
      assertMatchesRawCte("after beta redelivery");
      assert.equal(scheduler.health().deadLetters, 0);
      await scheduler.stop();
      assert.deepEqual(webhooks.detailedCounts({ activePendingOnly: true }),
        { queued: 1, leased: 0, retryWait: 1, pending: 2, dead: 0 });
      const site = f.sites.get(beta.clientId)!;
      f.sites.update(beta.clientId, {
        revision: site.revision,
        configuration: { ...site.configuration, notifications_enabled: false },
      }, auditCtx);
      assert.equal(webhooks.detailedCounts({ activePendingOnly: true }).queued, 0);
      const paused = f.sites.get(beta.clientId)!;
      f.sites.update(beta.clientId, { revision: paused.revision, configuration: site.configuration }, auditCtx);
      assert.equal(webhooks.detailedCounts({ activePendingOnly: true }).queued, 1);
      assert.equal(adminWorkItemSummary(f.database, beta.clientId).total, 0);

      // Reverse alpha's settlement -> PAYMENT_CONFIRMED delivery is revoked and removed immediately.
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(),
        paymentMatchId: a1.settled.paymentMatchId,
        actorId: "admin",
        reason: "撤销收款验证索引",
        now: f.now() + 1_100,
      });
      assertMatchesRawCte("after alpha settlement reversal");
      assert.equal(adminWorkItemSummary(f.database, alpha.clientId).notification_failures, 0);
      assert.ok(b1.order.orderId);
    } finally {
      f.close();
    }
  });

  it("synchronizes analytics daily order and notification totals across rollbacks, status transitions, and mid-build writes", async () => {
    const f = await createSitePaymentFixture();
    try {
      const alpha = f.createSite("Analytics Alpha");
      const beta = f.createSite("Analytics Beta");
      const originA = "https://an-a.example.test";
      const auditCtx = { actorId: "admin", requestId: "analytics-index-test", remoteAddressHash: "0".repeat(64) };
      const siteA = configureTestSiteNotifications(f.sites, alpha.clientId, {
        enabled: true,
        allowed_origin: originA,
        timeout_milliseconds: 5000,
        maximum_attempts: 2,
        retry_base_seconds: 1,
        retry_maximum_seconds: 10,
      }, auditCtx);
      const ledger = new LedgerStore(f.database);
      const reconciliation = new ReconciliationStore(f.database);
      const webhooks = new WebhookStore(f.database);

      // Seed one order before warming so phase 1 runs on non-empty data, then mutate mid-build.
      const orderBefore = f.orders.forSite(alpha.clientId).create(createOrderRequestSchema.parse({
        merchant_order_no: "an-before",
        idempotency_key: "an-before",
        product_name: "an-before",
        amount_cents: 1000,
        notify_url: originA + "/hook",
      })).order;
      assert.equal(f.database.read((db) => indexAnalyticsDaily(db, true)), true);
      // Create another order and settle orderBefore between the orders phase and deliveries phase.
      const orderAfter = f.orders.forSite(beta.clientId).create(createOrderRequestSchema.parse({
        merchant_order_no: "an-after",
        idempotency_key: "an-after",
        product_name: "an-after",
        amount_cents: 2000,
      })).order;
      const credit1 = recordLedgerEntry(
        ledger,
        { start: providerTime(f.now() - 60_000), end: providerTime(f.now() + 60_000) },
        "an-ext-1",
        orderBefore.payableAmountCents,
        f.now() + 1_000,
        f.now() + 2_000,
        "CREDIT",
        f.snapshot.activeProviderAccountKey!,
      );
      f.setNow(f.now() + 3_000);
      const settled1 = reconciliation.reconcileEntry(credit1.ledgerEntryId, f.now());
      assert.equal(settled1.kind, "auto_settled");

      // A failed cursor update must roll back both the aggregate and the cursor before retry.
      f.database.read(db => {
        const cursor = () => db.prepare(
          "SELECT last_rowid FROM analytics_daily_cursor WHERE table_name = 'webhook_deliveries'",
        ).get();
        const before = cursor();
        db.exec(`CREATE TEMP TRIGGER reject_daily_cursor AFTER UPDATE ON analytics_daily_cursor
          BEGIN SELECT RAISE(FAIL, 'rejected daily cursor'); END`);
        assert.throws(() => indexAnalyticsDaily(db, true), /rejected daily cursor/);
        assert.deepEqual(cursor(), before);
        assert.equal(db.prepare("SELECT 1 FROM notification_daily_totals").get(), undefined);
        db.exec("DROP TRIGGER reject_daily_cursor");
      });
      await warmAnalyticsDailyIndex(f.database);
      await warmConfirmedTotalsIndex(f.database);
      assert.equal(f.database.read((db) => ensureAnalyticsDailyIndex(db)), true);

      const assertAnalyticsMatchesRaw = (label: string) => {
        const now = f.now();
        for (const clientId of [null, alpha.clientId, beta.clientId]) {
          const actual = systemAnalytics(f.database, 7, now, clientId);
          const raw = f.database.read((db) => {
            const end = Math.floor((now + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS + DAY_MS;
            const start = end - 7 * DAY_MS;
            const orders = db.prepare(`
              SELECT COUNT(*) AS created,
                     COALESCE(SUM(payment_status = 'UNPAID'), 0) AS unpaid,
                     COALESCE(SUM(payment_status = 'CONFIRMED'), 0) AS confirmed,
                     COALESCE(SUM(payment_status = 'DISPUTED'), 0) AS disputed,
                     COALESCE(SUM(payment_status IN ('CONFIRMED', 'DISPUTED')), 0) AS ever_confirmed,
                     COALESCE(SUM(CASE WHEN payment_status = 'CONFIRMED' THEN received_amount_cents ELSE 0 END), 0) AS current_received
                FROM payment_orders
               WHERE created_at >= ? AND created_at < ? AND (? IS NULL OR api_client_id = ?)
            `).get(start, end, clientId, clientId) as Record<string, bigint | number>;
            const notifications = db.prepare(`
              SELECT COALESCE(SUM(status = 'ACKNOWLEDGED'), 0) AS ack,
                     COALESCE(SUM(status = 'DEAD_LETTER'), 0) AS failed,
                     COALESCE(SUM(status IN ('PENDING', 'LEASED', 'RETRY_WAIT')), 0) AS pending
                FROM webhook_deliveries
               WHERE created_at >= ? AND created_at < ?
                 AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))
            `).get(start, end, clientId, clientId) as Record<string, bigint | number>;
            const pendingNotifications = db.prepare(`
              SELECT COUNT(*) AS n FROM webhook_deliveries
               WHERE status IN ('PENDING', 'LEASED', 'RETRY_WAIT')
                 AND (? IS NULL OR target_id IN (SELECT target_id FROM webhook_targets WHERE api_client_id = ?))
            `).get(clientId, clientId) as { n: bigint | number };
            return { orders, notifications, pendingNotifications: Number(pendingNotifications.n) };
          });
          assert.deepEqual(
            actual.orders,
            {
              created: Number(raw.orders.created),
              unpaid: Number(raw.orders.unpaid),
              confirmed: Number(raw.orders.confirmed),
              disputed: Number(raw.orders.disputed),
              ever_confirmed: Number(raw.orders.ever_confirmed),
              current_received_amount_cents: Number(raw.orders.current_received),
            },
            `orders mismatch (${label}, site=${clientId})`,
          );
          assert.deepEqual(
            actual.notifications,
            {
              acknowledged: Number(raw.notifications.ack),
              failed: Number(raw.notifications.failed),
              pending: Number(raw.notifications.pending),
            },
            `notifications mismatch (${label}, site=${clientId})`,
          );
          assert.equal(actual.pending.notifications, raw.pendingNotifications, `pending notifications mismatch (${label}, site=${clientId})`);
        }
      };

      assertAnalyticsMatchesRaw("after warmup");

      // Roll back an order status update -> triggers must revert TEMP TABLE deltas.
      assert.throws(() => {
        f.database.write((db) => {
          db.prepare("UPDATE payment_orders SET payment_status = 'DISPUTED', version = version + 1 WHERE order_id = ?").run(orderBefore.orderId);
          throw new Error("rollback_analytics_update");
        });
      }, /rollback_analytics_update/);
      assertAnalyticsMatchesRaw("after rolled-back status update");

      // Delivery transitions PENDING -> LEASED -> RETRY_WAIT -> DEAD_LETTER.
      const claim = webhooks.claimNext({
        clientId: siteA.clientId,
        siteRevision: siteA.revision,
        now: f.now(),
        leaseMilliseconds: 30_000,
        maximumAttempts: 2,
      })!;
      assertAnalyticsMatchesRaw("after LEASED");
      webhooks.completeAttempt({
        deliveryId: claim.delivery.deliveryId,
        attemptId: claim.attempt.attemptId,
        leaseToken: claim.attempt.leaseToken,
        outcome: "RETRYABLE_FAILURE",
        now: f.now() + 100,
        maximumAttempts: 2,
        retryBaseMilliseconds: 1000,
        retryMaximumMilliseconds: 5000,
        errorCode: "timeout",
      });
      assertAnalyticsMatchesRaw("after RETRY_WAIT");
      const claim2 = webhooks.claimNext({
        clientId: siteA.clientId,
        siteRevision: siteA.revision,
        now: f.now() + 6000,
        leaseMilliseconds: 30_000,
        maximumAttempts: 2,
      })!;
      webhooks.completeAttempt({
        deliveryId: claim2.delivery.deliveryId,
        attemptId: claim2.attempt.attemptId,
        leaseToken: claim2.attempt.leaseToken,
        outcome: "PERMANENT_FAILURE",
        now: f.now() + 6100,
        maximumAttempts: 2,
        retryBaseMilliseconds: 1000,
        retryMaximumMilliseconds: 5000,
        errorCode: "http_client_error",
      });
      assertAnalyticsMatchesRaw("after DEAD_LETTER");

      // Reverse settlement -> order transitions CONFIRMED -> DISPUTED.
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(),
        paymentMatchId: settled1.paymentMatchId,
        actorId: "admin",
        reason: "验证日汇总撤销",
        now: f.now() + 6200,
      });
      assertAnalyticsMatchesRaw("after reversal");
      assert.ok(orderAfter.orderId);
    } finally {
      f.close();
    }
  });
});
