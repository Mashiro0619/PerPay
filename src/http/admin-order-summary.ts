import type { AppDatabase } from "../database/database.ts";
export interface OrderIdentitySummary {
  order_id: string;
  api_client_id: string;
  site_name: string | null;
  alipay_account_id: string | null;
  alipay_account_name: string | null;
  merchant_order_no: string;
  product_name: string;
  requested_amount_cents: number;
  payable_amount_cents: number;
  received_amount_cents: number | null;
  payment_confirmed_at: string | null;
}
/** One bounded batch; never loads secrets, capabilities, notes or complete event histories. */
export function adminOrderIdentities(
  database: AppDatabase,
  orderIds: readonly string[],
): Map<string, OrderIdentitySummary> {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return new Map();
  return database.read((db) => {
    // Some read projections have only orders and events.
    const tables = db.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('sites', 'alipay_accounts') LIMIT 2",
    ).all().map(row => row.name);
    const sites = tables.includes("sites");
    const accounts = tables.includes("alipay_accounts");
    const rows = db.prepare(
      `SELECT o.order_id, o.api_client_id,
              ${sites ? "json_extract(s.configuration, '$.name')" : "NULL"} AS site_name,
              ${accounts ? "o.alipay_account_id" : "NULL"} AS alipay_account_id,
              ${accounts ? "a.name" : "NULL"} AS alipay_account_name,
              o.merchant_order_no, o.product_name,
              o.requested_amount_cents, o.payable_amount_cents, o.received_amount_cents,
              (SELECT MAX(e.occurred_at) FROM order_events e
                WHERE e.order_id = o.order_id AND e.event_type = 'PAYMENT_CONFIRMED') AS confirmed
         FROM payment_orders o
         ${sites ? "LEFT JOIN sites s ON s.client_id = o.api_client_id" : ""}
         ${accounts ? "LEFT JOIN alipay_accounts a ON a.account_id = o.alipay_account_id" : ""}
        WHERE o.order_id IN (${ids.map(() => "?").join(",")})`,
    ).all(...ids) as unknown as Array<
      Omit<OrderIdentitySummary, "payment_confirmed_at"> & { confirmed: number | bigint | null }
    >;
    const summaries = new Map<string, OrderIdentitySummary>();
    for (const order of rows) {
      summaries.set(order.order_id, {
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
        payment_confirmed_at: order.confirmed === null ? null : new Date(Number(order.confirmed)).toISOString(),
      });
    }
    return summaries;
  });
}
