import type {
  WebhookBatchRedeliverEnvelope,
  WebhookDeliveryStatus,
  WebhookDeliverySummary,
} from "@/api/client";
import { apiErrorMessage } from "./api-errors";

type DeliveryState = Pick<WebhookDeliverySummary, "is_latest" | "redelivery_blocked_reason">;

export function canRedeliverWebhook(
  item: DeliveryState,
  status: WebhookDeliveryStatus,
  batch = false,
): boolean {
  return item.is_latest && !item.redelivery_blocked_reason &&
    (status === "DEAD_LETTER" || (!batch && status === "ACKNOWLEDGED"));
}

export function batchRedeliveryFeedback(data: WebhookBatchRedeliverEnvelope["data"]) {
  const { created_count: created, replayed_count: replayed, skipped_count: skipped } = data;
  const firstSkipped = data.items.find((item) => item.outcome === "skipped");
  const reason = firstSkipped && apiErrorMessage(firstSkipped.code ?? undefined, firstSkipped.message, undefined);
  const notes = [
    replayed > 0 && `${replayed} 条已安排过，未重复补发`,
    skipped > 0 && `跳过 ${skipped} 条`,
  ].filter(Boolean);
  return {
    title: created > 0 ? `已安排补发 ${created} 条通知` : replayed ? "未重复补发" : "未能补发通知",
    description: [notes.join("，"), reason].filter(Boolean).join("。") || undefined,
    type: skipped > 0 ? "warning" : created > 0 ? "success" : "info",
  };
}
