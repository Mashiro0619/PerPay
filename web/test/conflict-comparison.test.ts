import { describe, expect, it } from "vitest";
import type { LedgerConflictDetail } from "../src/api/client";
import {
  buildConflictComparison,
  comparisonAmount,
  comparisonDirection,
  comparisonTime,
} from "../src/lib/conflict-comparison";

describe("conflict-comparison helpers", () => {
  it("parses amounts, directions, and timestamp precisions accurately", () => {
    expect(comparisonAmount("12.34")).toBe(1234);
    expect(comparisonAmount("0.01")).toBe(1);
    expect(comparisonAmount("bad")).toBeNull();

    expect(comparisonDirection("收入")).toBe("CREDIT");
    expect(comparisonDirection("DEBIT")).toBe("DEBIT");
    expect(comparisonDirection("unknown")).toBeNull();

    expect(comparisonTime("2026-10-01 12:00:00")?.precision).toBe(1000);
    expect(comparisonTime("2026-10-01 12:00:00.250")?.precision).toBe(1);
    expect(comparisonTime("not-a-date")).toBeNull();
  });

  it("highlights differing fields and marks invalid isolated fields", () => {
    const detail = {
      conflict: {
        conflict_id: "c1",
        conflict_type: "DUPLICATE_EXTERNAL_ID",
        status: "OPEN",
        created_at: "2026-10-01T04:00:00Z",
        resolved_at: null,
        resolution_action: null,
        external_event_id: "ext-1",
        conflict_fingerprint: "fp",
        reminder_ignored: false,
        details: {},
      },
      existing_ledger_entry: {
        ledger_entry_id: "le1",
        external_event_id: "ext-1",
        amount_cents: 1000,
        direction: "CREDIT",
        occurred_at: "2026-10-01T04:00:00.000Z",
        occurred_at_precision_milliseconds: 1000,
        alipay_order_no: "ali-1",
        merchant_order_no: "m-1",
        other_account: "Alice",
        trans_memo: "Order A",
      },
      incoming_event: {
        external_event_id: "ext-1",
        amount_text: "12.00",
        direction_text: "收入",
        occurred_at_text: "2026-10-01 12:00:00",
        alipay_order_no: "ali-1",
        merchant_order_no: "m-1",
        other_account: "Alice",
        trans_memo: "Order B",
      },
      raw_page: null,
      resolution_operation: null,
    } as unknown as LedgerConflictDetail;

    const rows = buildConflictComparison(detail);
    const amountRow = rows.find((r) => r.name === "支付宝交易金额");
    const memoRow = rows.find((r) => r.name === "备注");
    const extRow = rows.find((r) => r.name === "外部流水号");

    expect(amountRow?.differs).toBe(true);
    expect(amountRow?.invalid).toBe(false);
    expect(memoRow?.differs).toBe(true);
    expect(extRow?.differs).toBe(false);
  });
});
