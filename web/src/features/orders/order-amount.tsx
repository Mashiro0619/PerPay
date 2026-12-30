import type { AdminOrderSummary } from "@/api/client";
import { money, signedMoneyDelta } from "@/lib/format";
import { PAYMENT_BASIS_LABEL } from "@/lib/labels";

export function confirmedAmount({ payment }: Pick<AdminOrderSummary, "payment">) {
  return payment.status === "CONFIRMED" ? payment.received_amount_cents : null;
}

export function orderAmount(order: Pick<AdminOrderSummary, "payment" | "payable_amount_cents">) {
  const received = confirmedAmount(order);
  const difference = received == null ? 0 : received - order.payable_amount_cents;
  const label = order.payment.status === "DISPUTED" ? "原应付" : received == null ? "应付" : "实收";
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
  return {
    label,
    amount,
    headline,
    payable: variance ? `应付 ${money(order.payable_amount_cents)}` : null,
    adjustment: variance ? `${variance} · ${PAYMENT_BASIS_LABEL[order.payment.basis]}` : null,
  };
}

export function OrderAmount({ order }: { order: AdminOrderSummary }) {
  const { headline, payable, adjustment } = orderAmountLines(order);
  const offset = order.payable_amount_cents - order.requested_amount_cents;
  return (
    <span className="flex shrink-0 flex-col items-end text-right tabular-nums">
      <span className="text-sm font-medium text-foreground">{headline}</span>
      {payable && <span className="text-xs text-muted-foreground">{payable}</span>}
      {!payable && offset !== 0 && (
        <span className="text-xs text-muted-foreground" title={`原价 ${money(order.requested_amount_cents)}`}>
          调价 {signedMoneyDelta(offset)}
        </span>
      )}
      {adjustment && <span className="text-xs text-warning-foreground">{adjustment}</span>}
    </span>
  );
}
