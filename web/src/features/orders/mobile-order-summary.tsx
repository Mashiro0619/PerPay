import type { AdminOrderSummary } from "@/api/client";
import { CompactId } from "@/components/copy-text";
import { StatusDot } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { compactDateTime, preciseDateTime } from "@/lib/format";
import { ORDER_NOTIFICATION_META, orderPrimaryStatus } from "@/lib/labels";
import { orderAmountLines } from "./order-amount";

export function MobileOrderSummary({
  order,
  site,
  showNotification = false,
}: {
  order: AdminOrderSummary;
  site?: string;
  showNotification?: boolean;
}) {
  const { label, amount, detail, detailTitle, adjustment } = orderAmountLines(order);
  const status = orderPrimaryStatus(order.payment.status, order.checkout.status);
  const notification = showNotification && order.notification_summary?.status;
  const notify = notification && notification !== "NO_EVENT" && notification !== "NOT_CONFIGURED"
    ? ORDER_NOTIFICATION_META[notification] ?? { label: notification, tone: "muted" as const }
    : null;
  const orderNo = order.merchant_order_no;

  return (
    <span className="flex min-w-0 flex-col gap-1 text-xs font-normal text-muted-foreground tabular-nums">
      <span className="flex items-baseline justify-between gap-2.5 text-sm font-medium text-foreground">
        <span className="truncate" title={order.product_name}>{order.product_name}</span>
        <span className="shrink-0 font-semibold whitespace-nowrap">
          <span className="text-xs font-normal text-muted-foreground">{label}</span>{" "}{amount}
        </span>
      </span>
      <span className="flex items-center justify-between gap-2">
        <CompactId value={orderNo} />
        {detail && <span className="shrink-0 whitespace-nowrap" title={detailTitle}>{detail}</span>}
      </span>
      {adjustment && <span className="text-right text-warning-foreground">{adjustment}</span>}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatusDot
            {...status}
            pulse={order.payment.status === "UNPAID" && order.checkout.status === "OPEN"}
            className="text-xs"
          />
          {order.refund_mark.marked && <Badge variant="outline" className="h-5 px-1.5 text-xs">已退</Badge>}
          {notify && <StatusDot {...notify} className="text-xs text-muted-foreground" />}
        </span>
        <span className="flex flex-auto items-center gap-2">
          {site && <span className="w-14 grow truncate" title={site}>{site}</span>}
          <span className="ml-auto whitespace-nowrap" title={preciseDateTime(order.created_at)}>
            {compactDateTime(order.created_at)}
          </span>
        </span>
      </span>
    </span>
  );
}
