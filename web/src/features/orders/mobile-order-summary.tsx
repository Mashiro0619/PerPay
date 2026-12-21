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
  const { label, amount, payable, adjustment } = orderAmountLines(order);
  const status = orderPrimaryStatus(order.payment.status, order.checkout.status);
  const notification = showNotification && order.notification_summary?.status;
  const notify = notification && notification !== "NO_EVENT" && notification !== "NOT_CONFIGURED"
    ? ORDER_NOTIFICATION_META[notification] ?? { label: notification, tone: "muted" as const }
    : null;
  const orderNo = order.merchant_order_no;

  return (
    <span className="@container/order-summary flex w-full min-w-0 flex-col gap-1 text-xs font-normal text-muted-foreground tabular-nums">
      <span className="flex flex-col gap-0.5 text-sm font-medium text-foreground @min-[12rem]/order-summary:flex-row @min-[12rem]/order-summary:items-baseline @min-[12rem]/order-summary:justify-between @min-[12rem]/order-summary:gap-2.5">
        <span
          className="min-w-0 wrap-anywhere @max-[12rem]/order-summary:line-clamp-2 @min-[12rem]/order-summary:truncate"
          title={order.product_name}
        >
          {order.product_name}
        </span>
        <span className="self-end shrink-0 font-semibold whitespace-nowrap @min-[12rem]/order-summary:self-auto">
          <span className="text-xs font-normal text-muted-foreground">{label}</span>{" "}{amount}
        </span>
      </span>
      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <CompactId value={orderNo} className="min-w-0 grow basis-[5rem]" />
        {payable && <span className="ml-auto shrink-0 whitespace-nowrap">{payable}</span>}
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
        <span className="flex flex-auto flex-wrap items-center gap-x-2 gap-y-1">
          {site && (
            <span
              className="min-w-0 grow basis-[3.5rem] wrap-anywhere @min-[12rem]/order-summary:truncate"
              title={site}
            >
              {site}
            </span>
          )}
          <span className="ml-auto whitespace-nowrap" title={preciseDateTime(order.created_at)}>
            {compactDateTime(order.created_at)}
          </span>
        </span>
      </span>
    </span>
  );
}
