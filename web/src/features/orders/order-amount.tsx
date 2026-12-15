import type { AdminOrderSummary } from "@/api/client";
import { money, signedMoneyDelta } from "@/lib/format";
import { PAYMENT_BASIS_LABEL } from "@/lib/labels";

export function orderAmount(order: Pick<AdminOrderSummary, "payment" | "payable_amount_cents">) {
  const received = order.payment.status === "CONFIRMED" ? order.payment.received_amount_cents : null;
  const difference = received == null ? 0 : received - order.payable_amount_cents;
  const label = received == null ? "应付" : "实收";
  const amount = money(received ?? order.payable_amount_cents);
  return {
    received,
    label,
    amount,
    headline: `${label} ${amount}`,
    variance: difference === 0 ? null : `${difference < 0 ? "少收" : "多收"} ${money(Math.abs(difference))}`,
  };
}

export function orderAmountLines(order: AdminOrderSummary) {
  const { label, amount, headline, variance } = orderAmount(order);
  const offset = order.payable_amount_cents - order.requested_amount_cents;
  return {
    label,
    amount,
    headline,
    detail: variance
      ? `应付 ${money(order.payable_amount_cents)}`
      : offset !== 0 ? `尾数 ${signedMoneyDelta(offset)}` : null,
    detailTitle: !variance && offset !== 0 ? `原价 ${money(order.requested_amount_cents)}` : undefined,
    adjustment: variance ? `${variance} · ${PAYMENT_BASIS_LABEL[order.payment.basis]}` : null,
  };
}

export function OrderAmount({ order }: { order: AdminOrderSummary }) {
  const { headline, detail, detailTitle, adjustment } = orderAmountLines(order);
  return (
    <span className="flex shrink-0 flex-col items-end text-right tabular-nums">
      <span className="text-sm font-medium text-foreground">{headline}</span>
      {detail && <span className="text-xs text-muted-foreground" title={detailTitle}>{detail}</span>}
      {adjustment && <span className="text-xs text-warning-foreground">{adjustment}</span>}
    </span>
  );
}
