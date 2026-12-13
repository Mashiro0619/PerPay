import { describe, expect, it } from "vitest";
import { batchRedeliveryFeedback, canRedeliverWebhook } from "../src/lib/webhook-actions";

describe("notification redelivery", () => {
  it("only offers the latest eligible batch and handles successful deliveries individually", () => {
    const current = { is_latest: true };
    for (const status of ["DEAD_LETTER", "ACKNOWLEDGED"] as const) {
      expect(canRedeliverWebhook(current, status)).toBe(true);
      expect(canRedeliverWebhook(current, status, true)).toBe(status === "DEAD_LETTER");
      expect(canRedeliverWebhook({ is_latest: false }, status)).toBe(false);
      expect(canRedeliverWebhook({ is_latest: false }, status, true)).toBe(false);
      expect(canRedeliverWebhook({ ...current, redelivery_blocked_reason: "payment_confirmation_revoked" }, status)).toBe(false);
    }
    expect(canRedeliverWebhook(current, "RETRY_WAIT")).toBe(false);
  });

  it("distinguishes skipped, replayed and newly scheduled deliveries", () => {
    const skipped = {
      operation_id: "batch", created_count: 0, replayed_count: 0, skipped_count: 1,
      items: [{ source_delivery_id: "old", outcome: "skipped" as const, delivery: null,
        code: "webhook_delivery_state_conflict", message: "只有最新且已停止重试的通知可批量重新发送" }],
    };
    expect(batchRedeliveryFeedback(skipped)).toMatchObject({
      type: "warning", title: "未能补发通知", description: expect.stringContaining("只有最新"),
    });
    const mixed = batchRedeliveryFeedback({ ...skipped, created_count: 2, replayed_count: 1 });
    expect(mixed.title).toContain("2 条");
    expect(mixed.description).toContain("跳过 1 条");
    expect(mixed.description).toContain("未重复补发");
    expect(batchRedeliveryFeedback({ ...skipped, skipped_count: 0, replayed_count: 1, items: [] }))
      .toMatchObject({ type: "info", title: "未重复补发" });
  });
});
