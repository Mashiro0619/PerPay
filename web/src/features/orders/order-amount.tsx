import type { AdminOrderSummary } from "@/api/client";
import { money, signedMoneyDelta } from "@/lib/format";
import { PAYMENT_BASIS_LABEL } from "@/lib/labels";

export function orderAmount(order: Pick<AdminOrderSummary, "payment" | "payable_amount_cents">) {
  const received = order.payment.status === "CONFIRMED" ? order.payment.received_amount_cents : null;
  const difference = received == null ? 0 : received - order.payable_amount_cents;
  return {
    received,
    headline: received == null ? `应付 ${money(order.payable_amount_cents)}` : `实收 ${money(received)}`,
    variance: difference === 0 ? null : `${difference < 0 ? "少收" : "多收"} ${money(Math.abs(difference))}`,
  };
}

export function OrderAmount({ order }: { order: AdminOrderSummary }) {
  const { headline, variance } = orderAmount(order);
  const offset = order.payable_amount_cents - order.requested_amount_cents;
  return (
    <span className="flex shrink-0 flex-col items-end text-right tabular-nums">
      <span className="text-sm font-medium text-foreground">{headline}</span>
      {variance ? (
        <>
          <span className="text-xs text-muted-foreground">应付 {money(order.payable_amount_cents)}</span>
          <span className="text-xs text-warning-foreground">
            {variance} · {PAYMENT_BASIS_LABEL[order.payment.basis]}
          </span>
        </>
      ) : offset !== 0 ? (
        <span className="text-xs text-muted-foreground" title={`原价 ${money(order.requested_amount_cents)}`}>
          尾数 {signedMoneyDelta(offset)}
        </span>
      ) : null}
    </span>
  );
}
