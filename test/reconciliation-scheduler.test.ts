import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import {
  ReconciliationScheduler,
  type ReconciliationStore,
  type ReconciliationSweepCursor,
} from "../src/reconciliation/index.ts";

describe("ReconciliationScheduler", () => {
  it("finishes each requested order independently and resumes its remaining candidates", async () => {
    const good = randomUUID(), bad = randomUUID();
    const cursor = { occurredAt: 1, ledgerEntryId: randomUUID() };
    const visited: string[] = [];
    const scheduler = new ReconciliationScheduler({
      batchSize: 1, maximumEntriesPerRun: 1, maximumOrderRetryAttempts: 0,
      store: {
        reconcileOrder(id: string, limit: number, _now: unknown, position: ReconciliationSweepCursor | null) {
          assert.equal(limit, 1);
          visited.push(id);
          if (id === bad) throw new Error("one order failed");
          if (position) assert.deepEqual(position, cursor);
          return { processed: 1, results: [], hasMore: !position, nextCursor: position ? null : cursor };
        },
      } as unknown as ReconciliationStore,
    });
    try {
      const results = await Promise.allSettled([scheduler.verifyOrder(good), scheduler.verifyOrder(bad)]);
      assert.deepEqual(results.map(result => result.status), ["fulfilled", "rejected"]);
      assert.deepEqual(visited, [good, bad, good]);
      assert.equal(scheduler.health().pendingOrders, 0);
    } finally { await scheduler.stop(); }
  });

  it("does not report other orders' failures to a buyer in the same run", async () => {
    const bad = randomUUID();
    const scheduler = new ReconciliationScheduler({
      store: {
        reconcileOrder(id: string) {
          if (id === bad) throw new Error("one order failed");
          return { processed: 0, results: [], hasMore: false };
        },
      } as unknown as ReconciliationStore,
    });
    try {
      const result = await Promise.allSettled([scheduler.verifyOrder(randomUUID()), scheduler.verifyOrder(bad)]);
      assert.deepEqual(result.map(item => item.status), ["fulfilled", "rejected"]);
      assert.equal(scheduler.health().pendingOrders, 1);
    } finally { await scheduler.stop(); }
  });

  it("continues a bounded cursor sweep without starving later unmatched entries", async () => {
    const ids = Array.from({ length: 7 }, () => randomUUID()).sort();
    const processed: string[] = [];
    const fake = createFakeStore(ids, processed);
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 2,
      maximumEntriesPerRun: 2,
      clock: incrementingClock(2_000_000_000_000),
    });

    const first = await scheduler.start();
    assert.equal(first.processedEntries, 2);
    assert.equal(first.continuationPending, true);
    await waitUntil(() => processed.length === ids.length && !scheduler.health().inFlight);

    assert.deepEqual(processed, ids);
    assert.deepEqual(scheduler.health(), {
      state: "healthy",
      inFlight: false,
      lastAttemptAt: 2_000_000_000_006,
      lastSuccessAt: 2_000_000_000_007,
      lastErrorCode: null,
      consecutiveFailures: 0,
      pendingOrders: 0,
      continuationPending: false,
    });
    await scheduler.stop();
    assert.equal(scheduler.health().state, "stopped");
  });

  it("revisits the head after a backdated receipt arrives during a multi-run sweep", async () => {
    const [late, first, second] = [randomUUID(), randomUUID(), randomUUID()] as const;
    const pending = new Map<string, number>([[first, 2], [second, 3]]);
    const processed: string[] = [];
    const store = {
      pendingLedgerPage(cursor: ReconciliationSweepCursor | null) {
        const rows = [...pending].filter(([, time]) => time > (cursor?.occurredAt ?? 0))
          .sort((a, b) => a[1] - b[1]);
        const row = rows[0];
        return {
          ledgerEntryIds: row ? [row[0]] : [],
          nextCursor: row ? { occurredAt: row[1], ledgerEntryId: row[0] } : null,
          hasMore: rows.length > 1,
        };
      },
      reconcileEntry(id: string) {
        processed.push(id);
        pending.delete(id);
        if (id === first) {
          pending.set(late, 1);
          void scheduler.triggerSweep("ledger_scan");
        }
        return { kind: "unmatched", ledgerEntryId: id, exceptionId: randomUUID() };
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({ store, batchSize: 1, maximumEntriesPerRun: 1 });
    try {
      await scheduler.start();
      await waitUntil(() => !scheduler.health().inFlight && !scheduler.health().continuationPending);
      assert.deepEqual(processed, [first, second, late]);
    } finally { await scheduler.stop(); }
  });

  it("coalesces order triggers and isolates one item failure", async () => {
    const entryIds = [randomUUID(), randomUUID()].sort();
    const processed: string[] = [];
    const failedId = entryIds[0];
    const orderIds = [randomUUID(), randomUUID()];
    const reconciledOrders: string[] = [];
    const entryErrors: string[] = [];
    const fake = createFakeStore(entryIds, processed, {
      failedId,
      reconciledOrders,
    });
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 2,
      maximumEntriesPerRun: 2,
      clock: incrementingClock(2_000_000_100_000),
      onEntryError: (_error, ledgerEntryId) => entryErrors.push(ledgerEntryId),
    });

    const firstOrderRun = scheduler.triggerOrder(orderIds[0]!);
    const secondOrderRun = scheduler.triggerOrder(orderIds[1]!);
    await Promise.all([firstOrderRun, secondOrderRun]);
    await waitUntil(() => reconciledOrders.length === 2 && !scheduler.health().inFlight);
    assert.deepEqual(reconciledOrders.sort(), [...orderIds].sort());

    const sweep = await scheduler.triggerSweep("ledger_scan");
    assert.equal(sweep.processedEntries, 2);
    assert.equal(sweep.failures, 1);
    assert.deepEqual(entryErrors, [failedId]);
    assert.deepEqual(processed, entryIds.filter((id) => id !== failedId));
    assert.equal(scheduler.health().state, "degraded");
    assert.equal(scheduler.health().consecutiveFailures, 1);
    await scheduler.stop();
  });

  it("counts automatic settlements and wakes delivery after store transactions return", async () => {
    const orderId = randomUUID();
    const ledgerEntryId = randomUUID();
    const orderSettlements = [autoSettledResult(orderId), autoSettledResult(orderId)];
    const wakeCounts: number[] = [];
    const fake = {
      pendingLedgerPage() {
        return {
          ledgerEntryIds: [ledgerEntryId],
          nextCursor: null,
          hasMore: false,
        };
      },
      reconcileEntry() {
        return autoSettledResult(orderId, ledgerEntryId);
      },
      reconcileOrder() {
        return { processed: 2, results: orderSettlements, hasMore: false } as const;
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 2,
      maximumEntriesPerRun: 2,
      clock: incrementingClock(2_000_000_125_000),
      onAutoSettled: (count) => wakeCounts.push(count),
    });

    const orderRun = await scheduler.triggerOrder(orderId);
    assert.equal(orderRun.autoSettled, 2);
    assert.deepEqual(wakeCounts, [2]);

    const sweep = await scheduler.triggerSweep("auto_settlement_test");
    assert.equal(sweep.autoSettled, 1);
    assert.deepEqual(wakeCounts, [2, 1]);
    await scheduler.stop();

    const observerFailure = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_126_000),
      onAutoSettled: () => {
        throw new Error("delivery wake failed");
      },
    });
    const unaffected = await observerFailure.triggerSweep("observer_failure");
    assert.equal(unaffected.autoSettled, 1);
    assert.equal(unaffected.failures, 0);
    await observerFailure.stop();
  });

  it("serves queued I/O between a requested order and background transactions without skipping a row", async t => {
    let elapsed = 0;
    t.mock.method(performance, "now", () => elapsed);
    const entries = [randomUUID(), randomUUID()];
    const seen: string[] = [];
    const store = {
      ...createFakeStore(entries, []),
      reconcileOrder() {
        seen.push("order");
        setImmediate(() => seen.push("after-order"));
        return { processed: 0, results: [], hasMore: false };
      },
      reconcileEntry(id: typeof entries[number]) {
        seen.push(id);
        elapsed += 4;
        if (id === entries[0]) setImmediate(() => seen.push("after-entry"));
        return autoSettledResult(randomUUID(), id);
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({ store });
    try {
      const task = scheduler.triggerOrder(randomUUID());
      await Promise.all([task, scheduler.triggerSweep()]);
      assert.deepEqual(seen, ["order", "after-order", entries[0], "after-entry", entries[1]]);
      assert.equal(scheduler.health().continuationPending, false);
    } finally { await scheduler.stop(); }
  });

  it("preserves the last completed run when a sweep stops inside a page", async t => {
    let elapsed = 0;
    t.mock.method(performance, "now", () => elapsed);
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const seen: string[] = [];
    const store = createFakeStore(ids, seen);
    const scheduler = new ReconciliationScheduler({
      batchSize: 2,
      store: {
        ...store,
        reconcileEntry(id: string) {
          const result = store.reconcileEntry(id);
          elapsed += 10;
          setImmediate(() => { void scheduler.stop(); });
          return result;
        },
      } as ReconciliationStore,
    });
    try {
      const result = await scheduler.triggerSweep();
      await scheduler.stop();
      assert.deepEqual(seen, ids.slice(0, 1));
      assert.equal(scheduler.health().lastSuccessAt, null);
      assert.equal(result.continuationPending, false);
      assert.equal(scheduler.health().state, "stopped");
    } finally { await scheduler.stop(); }
  });

  it("does not announce a continuation for a stopped sweep with a saved page cursor", async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const seen: string[] = [];
    const store = createFakeStore(ids, seen);
    const reported: boolean[] = [];
    const scheduler = new ReconciliationScheduler({
      batchSize: 1,
      store: {
        ...store,
        reconcileEntry(id: string) {
          if (id === ids[1]) void scheduler.stop();
          return store.reconcileEntry(id);
        },
      } as ReconciliationStore,
      onResult: (_, health) => reported.push(health.continuationPending),
    });
    try {
      const result = await scheduler.triggerSweep();
      assert.deepEqual(seen, ids.slice(0, 2));
      assert.equal(result.continuationPending, false);
      assert.deepEqual(reported, [false]);
    } finally { await scheduler.stop(); }
  });

  it("serves an order queued between sweep pages before reading the next page", async t => {
    t.mock.method(performance, "now", () => 0);
    const ids = [randomUUID(), randomUUID()];
    const order = randomUUID();
    const seen: string[] = [];
    const store = createFakeStore(ids, seen, { reconciledOrders: seen });
    let check: Promise<void> | undefined;
    const scheduler = new ReconciliationScheduler({
      batchSize: 1,
      store: {
        ...store,
        reconcileEntry(id: string) {
          if (id === ids[0]) setImmediate(() => { check = scheduler.verifyOrder(order); });
          return store.reconcileEntry(id);
        },
      } as ReconciliationStore,
    });
    try {
      await scheduler.triggerSweep();
      assert.ok(check);
      await check;
      assert.deepEqual(seen, [ids[0], order]);
      await waitUntil(() => !scheduler.health().inFlight && !scheduler.health().continuationPending);
      assert.deepEqual(seen, [ids[0], order, ids[1]]);
      assert.equal(scheduler.health().continuationPending, false);
    } finally { await scheduler.stop(); }
  });

  it("yields to timers when pending ledger pages keep failing", async () => {
    let pageAttempts = 0;
    let stoppedForSafety = false;
    const fake = {
      ...createFakeStore([], []),
      pendingLedgerPage() {
        pageAttempts += 1;
        throw new Error("forced persistent page failure");
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      onResult: () => {
        // Bound the old microtask loop so a regression cannot hang the test process.
        if (pageAttempts >= 25) {
          stoppedForSafety = true;
          void scheduler.stop();
        }
      },
    });
    const timerTurn = new Promise<void>((resolve) => setTimeout(resolve, 0));

    try {
      const first = await scheduler.start();
      await timerTurn;

      assert.equal(stoppedForSafety, false, "page retries must let timers run before the safety cap");
      assert.equal(pageAttempts, 1);
      assert.equal(first.failures, 1);
      assert.equal(first.continuationPending, true);
      assert.equal(scheduler.health().state, "degraded");
      assert.equal(scheduler.health().inFlight, false);
      assert.equal(scheduler.health().lastErrorCode, "pending_page_failed");
      assert.equal(scheduler.health().continuationPending, true);
    } finally {
      await scheduler.stop();
    }
  });

  it("delays repeated page failures while coalescing sweep triggers and verifying orders", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const orderIds = [randomUUID(), randomUUID()].sort();
    const reconciledOrders: string[] = [];
    let pageAttempts = 0;
    const fake = {
      ...createFakeStore([], [], { reconciledOrders }),
      pendingLedgerPage() {
        pageAttempts += 1;
        throw new Error("forced persistent page failure");
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      onResult: () => {
        if (pageAttempts >= 25) void scheduler.stop();
      },
    });

    try {
      await scheduler.start();
      await Promise.all([
        scheduler.triggerSweep("ledger_scan"),
        scheduler.verifyOrder(orderIds[0]!),
        scheduler.verifyOrder(orderIds[1]!),
      ]);

      assert.deepEqual(reconciledOrders, orderIds);
      assert.equal(pageAttempts, 1);
      assert.equal(scheduler.health().state, "degraded");
      assert.equal(scheduler.health().lastErrorCode, "pending_page_failed");
      assert.equal(scheduler.health().lastSuccessAt, null);
      assert.equal(scheduler.health().consecutiveFailures, 1);
      assert.equal(scheduler.health().continuationPending, true);
      assert.equal(scheduler.health().pendingOrders, 0);

      for (let attempt = 2; attempt <= 3; attempt += 1) {
        t.mock.timers.tick(59_999);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(pageAttempts, attempt - 1);
        t.mock.timers.tick(1);
        await waitUntil(() => pageAttempts === attempt && !scheduler.health().inFlight);
        assert.equal(scheduler.health().consecutiveFailures, attempt);
      }

      await scheduler.stop();
      t.mock.timers.tick(120_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(pageAttempts, 3);
      assert.equal(scheduler.health().state, "stopped");
      assert.equal(scheduler.health().continuationPending, false);
    } finally {
      await scheduler.stop();
      t.mock.timers.reset();
    }
  });

  it("resumes a failed sweep at its saved cursor after the delay", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
    const processed: string[] = [];
    const pageCursors: Array<string | null> = [];
    const fake = createFakeStore(ids, processed);
    let failed = false;
    const store = {
      ...fake,
      pendingLedgerPage(cursor: ReconciliationSweepCursor | null, limit: number) {
        pageCursors.push(cursor?.ledgerEntryId ?? null);
        if (cursor !== null && !failed) {
          failed = true;
          throw new Error("forced page failure after the first batch");
        }
        return fake.pendingLedgerPage(cursor, limit);
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store,
      intervalMilliseconds: 60_000,
      batchSize: 2,
      maximumEntriesPerRun: 2,
    });

    try {
      await scheduler.triggerSweep("cursor_retry");
      await waitUntil(() => failed && !scheduler.health().inFlight);
      assert.deepEqual(processed, ids.slice(0, 2));
      assert.equal(scheduler.health().lastErrorCode, "pending_page_failed");
      assert.equal(scheduler.health().continuationPending, true);

      t.mock.timers.tick(59_999);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(processed, ids.slice(0, 2));
      t.mock.timers.tick(1);
      await waitUntil(() => processed.length === ids.length && !scheduler.health().inFlight);

      assert.deepEqual(pageCursors, [null, ids[1], ids[1], ids[3]]);
      assert.deepEqual(processed, ids);
      assert.equal(scheduler.health().state, "healthy");
      assert.equal(scheduler.health().lastErrorCode, null);
      assert.equal(scheduler.health().consecutiveFailures, 0);
      assert.equal(scheduler.health().continuationPending, false);
    } finally {
      await scheduler.stop();
      t.mock.timers.reset();
    }
  });

  it("cancels the delayed sweep and saved cursor when stopped", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ids = [randomUUID(), randomUUID()].sort();
    const processed: string[] = [];
    const fake = createFakeStore(ids, processed);
    let pageAttempts = 0;
    const store = {
      ...fake,
      pendingLedgerPage(cursor: ReconciliationSweepCursor | null, limit: number) {
        pageAttempts += 1;
        if (cursor !== null) throw new Error("forced page failure before shutdown");
        return fake.pendingLedgerPage(cursor, limit);
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      onResult: () => {
        if (pageAttempts >= 25) void scheduler.stop();
      },
    });

    try {
      await scheduler.triggerSweep("cancel_page_retry");
      await waitUntil(() => pageAttempts >= 2 && !scheduler.health().inFlight);
      assert.equal(pageAttempts, 2);
      assert.equal(scheduler.health().continuationPending, true);
      await scheduler.stop();
      t.mock.timers.tick(120_000);
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.equal(pageAttempts, 2);
      assert.deepEqual(processed, ids.slice(0, 1));
      assert.equal(scheduler.health().state, "stopped");
      assert.equal(scheduler.health().continuationPending, false);
      await assert.rejects(scheduler.triggerSweep("after_stop"), /scheduler is stopped/);
    } finally {
      await scheduler.stop();
      t.mock.timers.reset();
    }
  });

  it("retries a transient targeted-order failure without waiting for the periodic sweep", async () => {
    const orderId = randomUUID();
    const reasons: string[] = [];
    const orderErrors: string[] = [];
    let attempts = 0;
    const fake = {
      ...createFakeStore([], []),
      reconcileOrder(reconciledOrderId: string) {
        assert.equal(reconciledOrderId, orderId);
        attempts += 1;
        if (attempts < 3) throw new Error("forced transient order failure");
        return { processed: 0, results: [], hasMore: false } as const;
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      orderRetryBaseMilliseconds: 1,
      maximumOrderRetryAttempts: 3,
      clock: incrementingClock(2_000_000_150_000),
      onOrderError: (_error, failedOrderId) => orderErrors.push(failedOrderId),
      onResult: (result) => reasons.push(result.reason),
    });

    const first = await scheduler.triggerOrder(orderId);
    assert.equal(first.failures, 1);
    assert.equal(first.continuationPending, true);
    assert.equal(scheduler.health().pendingOrders, 1);
    await waitUntilWithTimers(
      () => attempts === 3 && !scheduler.health().inFlight && scheduler.health().pendingOrders === 0,
    );

    assert.deepEqual(orderErrors, [orderId, orderId]);
    assert.deepEqual(reasons, ["order_created", "order_retry", "order_retry"]);
    assert.equal(scheduler.health().state, "healthy");
    assert.equal(scheduler.health().continuationPending, false);
    await scheduler.stop();
  });

  it("bounds targeted-order retries and cancels delayed work when stopped", async () => {
    const exhaustedOrderId = randomUUID();
    let exhaustedAttempts = 0;
    const alwaysFailing = {
      ...createFakeStore([], []),
      reconcileOrder() {
        exhaustedAttempts += 1;
        throw new Error("forced persistent order failure");
      },
    } as unknown as ReconciliationStore;
    const exhaustedScheduler = new ReconciliationScheduler({
      store: alwaysFailing,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      orderRetryBaseMilliseconds: 1,
      maximumOrderRetryAttempts: 2,
      clock: incrementingClock(2_000_000_175_000),
    });

    await exhaustedScheduler.triggerOrder(exhaustedOrderId);
    await waitUntilWithTimers(
      () => exhaustedAttempts === 3 &&
        !exhaustedScheduler.health().inFlight &&
        exhaustedScheduler.health().pendingOrders === 0,
    );
    assert.equal(exhaustedScheduler.health().state, "degraded");
    assert.equal(exhaustedScheduler.health().continuationPending, false);
    await exhaustedScheduler.stop();

    let cancelledAttempts = 0;
    const cancelledStore = {
      ...createFakeStore([], []),
      reconcileOrder() {
        cancelledAttempts += 1;
        throw new Error("forced cancelled order failure");
      },
    } as unknown as ReconciliationStore;
    const cancelledScheduler = new ReconciliationScheduler({
      store: cancelledStore,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      orderRetryBaseMilliseconds: 5,
      maximumOrderRetryAttempts: 2,
      clock: incrementingClock(2_000_000_180_000),
    });
    await cancelledScheduler.triggerOrder(randomUUID());
    assert.equal(cancelledScheduler.health().pendingOrders, 1);
    await cancelledScheduler.stop();
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    assert.equal(cancelledAttempts, 1);
    assert.equal(cancelledScheduler.health().pendingOrders, 0);
  });

  it("retries an item that failed during an earlier compensation sweep", async () => {
    const ledgerEntryId = randomUUID();
    const processed: string[] = [];
    const entryErrors: string[] = [];
    const fake = createFakeStore([ledgerEntryId], processed, {
      failedId: ledgerEntryId,
      failuresBeforeSuccess: 1,
    });
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_200_000),
      onEntryError: (_error, failedLedgerEntryId) => entryErrors.push(failedLedgerEntryId),
    });

    const first = await scheduler.start();
    assert.equal(first.processedEntries, 1);
    assert.equal(first.failures, 1);
    assert.deepEqual(processed, []);
    assert.deepEqual(entryErrors, [ledgerEntryId]);
    assert.equal(scheduler.health().state, "degraded");

    const retry = await scheduler.triggerSweep("scheduled_retry");
    assert.equal(retry.processedEntries, 1);
    assert.equal(retry.failures, 0);
    assert.deepEqual(processed, [ledgerEntryId]);
    assert.deepEqual(entryErrors, [ledgerEntryId]);
    assert.equal(scheduler.health().state, "healthy");
    assert.equal(scheduler.health().consecutiveFailures, 0);
    await scheduler.stop();
  });

  it("lets each store operation obtain a fresh database time", async () => {
    const ledgerEntryId = randomUUID();
    const orderId = randomUUID();
    const suppliedTimes: Array<number | undefined> = [];
    const fake = {
      pendingLedgerPage() {
        return {
          ledgerEntryIds: [ledgerEntryId],
          nextCursor: null,
          hasMore: false,
        };
      },
      reconcileEntry(_ledgerEntryId: string, now?: number) {
        suppliedTimes.push(now);
        return { kind: "unmatched", ledgerEntryId, exceptionId: randomUUID() } as const;
      },
      reconcileOrder(_orderId: string, _limit: number, now?: number) {
        suppliedTimes.push(now);
        return { processed: 0, results: [], hasMore: false } as const;
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_300_000),
    });

    await scheduler.triggerOrder(orderId);
    await scheduler.triggerSweep("fresh_store_time");

    assert.deepEqual(suppliedTimes, [undefined, undefined]);
    await scheduler.stop();
  });

  it("reports the current run error code after a failed page is retried", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ledgerEntryId = randomUUID();
    const reportedCodes: Array<string | null> = [];
    let pageAttempts = 0;
    const fake = {
      pendingLedgerPage() {
        pageAttempts += 1;
        if (pageAttempts === 1) throw new Error("forced page failure");
        return {
          ledgerEntryIds: [ledgerEntryId],
          nextCursor: null,
          hasMore: false,
        };
      },
      reconcileEntry() {
        throw new Error("forced item failure");
      },
      reconcileOrder() {
        return { processed: 0, results: [], hasMore: false } as const;
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_400_000),
      onResult: (_result, health) => reportedCodes.push(health.lastErrorCode),
    });

    const first = await scheduler.start();
    assert.equal(first.failures, 1);
    t.mock.timers.tick(60_000);
    await waitUntil(() => reportedCodes.length === 2 && !scheduler.health().inFlight);

    assert.deepEqual(reportedCodes, ["pending_page_failed", "reconciliation_item_failed"]);
    assert.equal(scheduler.health().lastErrorCode, "reconciliation_item_failed");
    await scheduler.stop();
  });

  it("isolates observer failures from reconciliation state and promises", async () => {
    const ledgerEntryId = randomUUID();
    const orderId = randomUUID();
    const fake = {
      pendingLedgerPage() {
        return {
          ledgerEntryIds: [ledgerEntryId],
          nextCursor: null,
          hasMore: false,
        };
      },
      reconcileEntry() {
        throw new Error("forced item failure");
      },
      reconcileOrder() {
        throw new Error("forced order failure");
      },
    } as unknown as ReconciliationStore;
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_500_000),
      onEntryError: () => {
        throw new Error("entry observer failed");
      },
      onOrderError: () => {
        throw new Error("order observer failed");
      },
      onResult: () => {
        throw new Error("result observer failed");
      },
    });

    const orderRun = await scheduler.triggerOrder(orderId);
    assert.equal(orderRun.failures, 1);
    const sweep = await scheduler.triggerSweep("observer_isolation");
    assert.equal(sweep.failures, 1);
    assert.equal(scheduler.health().state, "degraded");
    assert.equal(scheduler.health().consecutiveFailures, 2);
    await scheduler.stop();
  });

  it("reports an in-flight run consistently to result observers", async () => {
    const observedInFlight: boolean[] = [];
    const fake = createFakeStore([], []);
    const scheduler = new ReconciliationScheduler({
      store: fake,
      intervalMilliseconds: 60_000,
      batchSize: 1,
      maximumEntriesPerRun: 1,
      clock: incrementingClock(2_000_000_600_000),
      onResult: (_result, health) => observedInFlight.push(health.inFlight),
    });

    await scheduler.triggerSweep("observer_health");

    assert.deepEqual(observedInFlight, [true]);
    assert.equal(scheduler.health().inFlight, false);
    await scheduler.stop();
  });
});

function createFakeStore(
  ids: readonly string[],
  processed: string[],
  options: {
    readonly failedId?: string | undefined;
    readonly failuresBeforeSuccess?: number | undefined;
    readonly reconciledOrders?: string[] | undefined;
  } = {},
): ReconciliationStore {
  const occurrences = new Map(ids.map((id, index) => [id, 1_000 + index]));
  let failuresRemaining = options.failedId === undefined
    ? 0
    : options.failuresBeforeSuccess ?? Number.POSITIVE_INFINITY;
  return {
    pendingLedgerPage(cursor: ReconciliationSweepCursor | null, limit: number) {
      const start = cursor === null
        ? 0
        : ids.findIndex((id) => id === cursor.ledgerEntryId) + 1;
      const selected = ids.slice(start, start + limit);
      const last = selected.at(-1);
      return {
        ledgerEntryIds: selected,
        nextCursor: last
          ? { occurredAt: occurrences.get(last)!, ledgerEntryId: last }
          : null,
        hasMore: start + selected.length < ids.length,
      };
    },
    reconcileEntry(ledgerEntryId: string) {
      if (ledgerEntryId === options.failedId && failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error("forced reconciliation failure");
      }
      processed.push(ledgerEntryId);
      return { kind: "unmatched", ledgerEntryId, exceptionId: randomUUID() } as const;
    },
    reconcileOrder(orderId: string) {
      options.reconciledOrders?.push(orderId);
      return { processed: 0, results: [], hasMore: false } as const;
    },
  } as unknown as ReconciliationStore;
}

function incrementingClock(initial: number): () => number {
  let current = initial;
  return () => current++;
}

function autoSettledResult(orderId: string, ledgerEntryId = randomUUID()) {
  return {
    kind: "auto_settled" as const,
    ledgerEntryId,
    candidateId: randomUUID(),
    paymentMatchId: randomUUID(),
    orderId,
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("condition was not reached");
}

async function waitUntilWithTimers(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("timer condition was not reached");
}
