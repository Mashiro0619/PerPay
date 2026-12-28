import { useState } from "react";
import { RefreshCwIcon, SendIcon } from "lucide-react";
import type { WebhookDeliveryDetail } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { safeUrlOrigin } from "@/components/detail-layout";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { useDetailActions } from "@/lib/detail-actions";
import { useOperationKey } from "@/lib/idempotency";
import { webhookEventLabel } from "@/lib/labels";
import { redeliverWebhook, retryWebhook } from "@/lib/site-api";
import { canRedeliverWebhook } from "@/lib/webhook-actions";

// Each delivery row owns its request and confirmation, even when other rows are busy.
export function DeliveryAction({
  siteId,
  detail,
  siteName,
  orderNo,
  compact = false,
}: {
  siteId: string | null;
  detail: WebhookDeliveryDetail;
  siteName: string;
  orderNo: string;
  compact?: boolean;
}) {
  const { delivery, target, event } = detail;
  const { delivery_id: id, status } = delivery;
  const [actions, run] = useDetailActions("delivery", siteId, id);
  const pending = actions.length > 0;
  const [open, setOpen] = useState(false);
  const getKey = useOperationKey();
  const size = compact ? "xs" : "sm";

  if (status === "RETRY_WAIT" && detail.is_latest && !detail.redelivery_blocked_reason) {
    const RetryIcon = pending ? Spinner : RefreshCwIcon;
    function retry() {
      if (pending) return;
      return run("send", "重试失败", async () => {
        await retryWebhook(siteId, id);
        toast.add({ title: compact ? "已安排立即重试通知" : "已安排立即重试", type: "success" });
      });
    }
    return (
      <Button variant={compact ? "outline" : "default"} size={size} disabled={pending} onClick={retry}>
        <RetryIcon data-icon="inline-start" aria-hidden="true" />
        {compact ? "重试" : "立即重试"}
      </Button>
    );
  }

  if (!canRedeliverWebhook(detail, status)) return null;

  function redeliver(reason: string) {
    if (pending) return;
    return run("send", "补发失败", async () => {
      const redelivery_id = getKey({ siteId, id, reason });
      await redeliverWebhook(siteId, id, { redelivery_id, reason });
      setOpen(false);
      getKey.reset();
      toast.add({ title: compact ? "已创建补发通知任务" : "已安排补发", type: "success" });
    });
  }

  return (
    <>
      <Button
        variant={compact || status === "ACKNOWLEDGED" ? "outline" : "default"}
        size={size}
        onClick={() => setOpen(true)}
      >
        <SendIcon data-icon="inline-start" aria-hidden="true" />
        {compact ? "补发" : "补发通知"}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="补发回调通知"
        description="将向业务网站再次发送这条通知。请先确认商户不会重复发货或充值。"
        summary={
          <>
            <span>{siteName} · {webhookEventLabel(event.event_type)}</span>
            <span className="font-mono text-xs">{orderNo}</span>
            <span className="text-xs text-muted-foreground">
              目标域名{" "}
              <span className="font-mono text-foreground">
                {target.allowed_origin?.trim() || safeUrlOrigin(target.target_url) || "—"}
              </span>
            </span>
          </>
        }
        confirmLabel="确认补发"
        pending={pending}
        reasonLabel="补发原因"
        reasonRequired
        reasonPlaceholder={compact ? "例如：业务站短暂故障已恢复" : "例如：业务端回调接口已修复"}
        onConfirm={redeliver}
      />
    </>
  );
}
