import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationType } from "react-router";
import {
  canNavigateBackInApp,
  inferRecordIdsFromPath,
  markReturningToAddress,
  readListReturnSnapshot,
  recordHistoryEntry,
  resetListReturnStoreForTests,
  saveListReturnSnapshot,
} from "@/lib/list-return";
import { formatBackLabel } from "@/navigation";

describe("list-return core helpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    resetListReturnStoreForTests();
  });

  afterEach(() => {
    resetListReturnStoreForTests();
    vi.useRealTimers();
  });

  it("saves snapshots, merges same-record patches within 600ms, and splits distinct records", () => {
    const loc = { pathname: "/orders", search: "?payment=CONFIRMED", key: "k1" };
    const first = saveListReturnSnapshot(loc, {
      recordId: "ord_1",
      scrollY: 720,
      uiState: { tab: "all" },
    });

    vi.advanceTimersByTime(200);
    const merged = saveListReturnSnapshot(loc, {
      recordId: "ord_1",
      altRecordIds: ["ORDER:ord_1"],
      recordLabel: "订单 #1",
    });
    expect(merged.id).toBe(first.id);
    expect(merged.scrollY).toBe(720);
    expect(merged.uiState).toEqual({ tab: "all" });
    expect(merged.altRecordIds).toEqual(["ORDER:ord_1"]);

    // Rapidly navigating to a *different* record within 600ms must create a fresh snapshot id.
    vi.advanceTimersByTime(100);
    const second = saveListReturnSnapshot(loc, {
      recordId: "ord_2",
      scrollY: 960,
    });
    expect(second.id).not.toBe(first.id);
    expect(second.recordId).toBe("ord_2");
    expect(second.scrollY).toBe(960);
    expect(second.altRecordIds).toBeUndefined();
  });

  it("reads snapshots on POP or explicit return intent and expires them after 30 minutes", () => {
    const loc = { pathname: "/orders", search: "", key: "k-orders" };
    const saved = saveListReturnSnapshot(loc, { recordId: "ord_7", scrollY: 880 });

    // Forward PUSH without return intent must not restore.
    expect(readListReturnSnapshot({ ...loc, state: null }, NavigationType.Push)).toBeNull();

    // Browser POP restores saved snapshot by key.
    expect(readListReturnSnapshot({ ...loc, state: null }, NavigationType.Pop)?.id).toBe(saved.id);

    // Explicit return mark restores even on PUSH fallback navigation.
    markReturningToAddress("/orders", saved.id);
    expect(
      readListReturnSnapshot(
        { pathname: "/orders", search: "", key: "k-new", state: null },
        NavigationType.Push,
      )?.recordId,
    ).toBe("ord_7");

    // Expired snapshots (> 30 min TTL) are discarded.
    vi.advanceTimersByTime(31 * 60 * 1000);
    expect(readListReturnSnapshot({ ...loc, state: null }, NavigationType.Pop)).toBeNull();
  });

  it("infers primary and alternate record IDs across global and single-site detail routes", () => {
    expect(inferRecordIdsFromPath("/orders", "/orders/ord_123")).toEqual({
      recordId: "ord_123",
    });
    expect(inferRecordIdsFromPath("/sites/demo/orders", "/sites/demo/orders/ord%2F9")).toEqual({
      recordId: "ord/9",
    });
    expect(inferRecordIdsFromPath("/work-items", "/notifications/del_42")).toEqual({
      recordId: "del_42",
      altRecordIds: ["NOTIFICATION_FAILURE:del_42", "WEBHOOK_FAILURE:del_42"],
    });
    expect(inferRecordIdsFromPath("/work-items", "/reconciliation/exceptions/ex_9")).toEqual({
      recordId: "FINANCIAL_EXCEPTION:ex_9",
      altRecordIds: ["ex_9"],
    });
    expect(inferRecordIdsFromPath("/work-items", "/reconciliation/conflicts/cf_3")).toEqual({
      recordId: "LEDGER_CONFLICT:cf_3",
      altRecordIds: ["cf_3"],
    });
    expect(inferRecordIdsFromPath("/reconciliation", "/reconciliation/transactions/le_7")).toEqual({
      recordId: "le_7",
    });
    expect(inferRecordIdsFromPath("/audit", "/audit/core/ev_88")).toEqual({
      recordId: "core:ev_88",
    });
    expect(inferRecordIdsFromPath("/sites", "/sites/shop-a")).toEqual({
      recordId: "shop-a",
    });
    expect(inferRecordIdsFromPath("/settings/archives", "/settings/archives/arc_1")).toEqual({
      recordId: "arc_1",
    });
    expect(
      inferRecordIdsFromPath("/settings/archives/arc_1", "/settings/archives/arc_1/orders/ord_5"),
    ).toEqual({
      recordId: "ord_5",
    });
  });

  it("tracks in-session history trail safely so deep links never pop outside /admin", () => {
    recordHistoryEntry("deep-1", NavigationType.Pop);
    expect(canNavigateBackInApp("deep-1")).toBe(false);

    recordHistoryEntry("detail-2", NavigationType.Push);
    expect(canNavigateBackInApp("detail-2")).toBe(true);
    expect(canNavigateBackInApp("detail-2", "deep-1")).toBe(true);
    expect(canNavigateBackInApp("detail-2", "other")).toBe(false);

    recordHistoryEntry("detail-3", NavigationType.Replace);
    expect(canNavigateBackInApp("detail-3", "deep-1")).toBe(true);

    recordHistoryEntry("deep-1", NavigationType.Pop);
    expect(canNavigateBackInApp("deep-1")).toBe(false);
  });

  it("formats workspace-accurate back labels for global and single-site routes", () => {
    expect(formatBackLabel("/")).toBe("返回概览");
    expect(formatBackLabel("/orders")).toBe("返回交易订单");
    expect(formatBackLabel("/orders/ord_1")).toBe("返回订单详情");
    expect(formatBackLabel("/work-items")).toBe("返回待办收件箱");
    expect(formatBackLabel("/reconciliation")).toBe("返回支付宝流水");
    expect(formatBackLabel("/reconciliation/transactions/le_1")).toBe("返回流水详情");
    expect(formatBackLabel("/audit")).toBe("返回审计日志");

    expect(formatBackLabel("/sites/shop-a")).toBe("返回网站概览");
    expect(formatBackLabel("/sites/shop-a/orders")).toBe("返回本站订单");
    expect(formatBackLabel("/sites/shop-a/work-items")).toBe("返回本站待办");
    expect(formatBackLabel("/sites/shop-a/notifications")).toBe("返回本站回调");
    expect(formatBackLabel("/sites/shop-a/settings/orders")).toBe("返回网站设置");
  });
});
