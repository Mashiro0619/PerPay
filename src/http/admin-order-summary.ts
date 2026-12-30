import { orderPageReader } from "../database/order-selection.ts";
import type { AppDatabase } from "../database/database.ts";

interface IdentityRow {
  order_id: string;
  api_client_id: string;
  site_name: string | null;
  alipay_account_id: string | null;
  alipay_account_name: string | null;
  merchant_order_no: string;
  product_name: string;
  requested_amount_cents: number | bigint;
  payable_amount_cents: number | bigint;
  received_amount_cents: number | bigint | null;
  confirmed_at: number | bigint | null;
}

function orderIdentity(order: IdentityRow, confirmedAt: string | null) {
  return {
    order_id: order.order_id,
    api_client_id: order.api_client_id,
    site_name: order.site_name,
    alipay_account_id: order.alipay_account_id,
    alipay_account_name: order.alipay_account_name,
    merchant_order_no: order.merchant_order_no,
    product_name: order.product_name,
    requested_amount_cents: Number(order.requested_amount_cents),
    payable_amount_cents: Number(order.payable_amount_cents),
    received_amount_cents: order.received_amount_cents === null ? null : Number(order.received_amount_cents),
    payment_confirmed_at: confirmedAt,
  };
}

export type OrderIdentitySummary = ReturnType<typeof orderIdentity>;
const readIdentities = orderPageReader(orderIdentity);

export function adminOrderIdentities(
  database: AppDatabase,
  orderIds: readonly string[],
): Map<string, OrderIdentitySummary> {
  if (!orderIds.length) return new Map();
  return database.read(db => readIdentities(db, [...new Set(orderIds)]));
}
