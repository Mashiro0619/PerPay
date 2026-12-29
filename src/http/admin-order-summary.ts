import type { DatabaseSync } from "node:sqlite";
import type { AppDatabase } from "../database/database.ts";
import { lastStatement, statementFor } from "../database/statement.ts";

interface OrderIdentity<Cents> {
  order_id: string;
  api_client_id: string;
  site_name: string | null;
  alipay_account_id: string | null;
  alipay_account_name: string | null;
  merchant_order_no: string;
  product_name: string;
  requested_amount_cents: Cents;
  payable_amount_cents: Cents;
  received_amount_cents: Cents | null;
}

export interface OrderIdentitySummary extends OrderIdentity<number> {
  payment_confirmed_at: string | null;
}

interface IdentityRow extends OrderIdentity<number | bigint> {
  confirmed_at: number | bigint | null;
}

const reportTables = statementFor(
  "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('sites', 'alipay_accounts') LIMIT 2",
);
const identityQuery = lastStatement();

// Scope the page first. A site configuration can contain a large embedded logo,
// so decode it once per participating site within the same SQLite snapshot.
export function orderReport(
  db: DatabaseSync,
  where: string,
  csv?: { columns: string; orderBy: string },
) {
  // Some read-only projections have only the orders and events tables.
  const tables = reportTables(db).all().map(row => row.name);
  const includeWebsite = tables.includes("sites");
  const includeAccount = tables.includes("alipay_accounts");
  const siteNames = includeWebsite ? `,
    names AS MATERIALIZED (
      SELECT client_id, json_extract(configuration, '$.name') AS name
        FROM sites WHERE client_id IN (SELECT api_client_id FROM selected)
    )` : "";
  // An export either returns the entire selection or just its count. Limit
  // before sorting and enriching: the overflow row is never rendered.
  const source = csv
    ? "(SELECT COUNT(*) AS total FROM selected) AS page LEFT JOIN selected AS orders ON page.total <= ?"
    : "selected AS orders";
  const sql = `WITH selected AS MATERIALIZED (
    SELECT orders.order_id, orders.api_client_id, orders.merchant_order_no, orders.product_name,
           orders.requested_amount_cents, orders.payable_amount_cents, orders.received_amount_cents,
           ${includeAccount ? "orders.alipay_account_id" : "NULL"} AS alipay_account_id
           ${csv ? ", " + csv.columns : ""}
      FROM payment_orders AS orders WHERE ${where}
      ${csv ? "LIMIT ?" : ""}
  )${siteNames}
  SELECT orders.*, ${csv ? "page.total AS export_count," : ""}
         ${includeWebsite ? "s.name" : "NULL"} AS site_name,
         ${includeAccount ? "a.name" : "NULL"} AS alipay_account_name,
         (SELECT MAX(e.occurred_at) FROM order_events e
           WHERE e.order_id = orders.order_id AND e.event_type = 'PAYMENT_CONFIRMED') AS confirmed_at
    FROM ${source}
    ${includeWebsite ? "LEFT JOIN names s ON s.client_id = orders.api_client_id" : ""}
    ${includeAccount ? "LEFT JOIN alipay_accounts a ON a.account_id = orders.alipay_account_id" : ""}
    ${csv ? "WHERE page.total > 0 ORDER BY " + csv.orderBy : ""}`;
  return { sql, includeWebsite, includeAccount };
}

export function adminOrderIdentities(
  database: AppDatabase,
  orderIds: readonly string[],
): Map<string, OrderIdentitySummary> {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return new Map();
  return database.read((db) => {
    const { sql } = orderReport(db, "orders.order_id IN (SELECT value FROM json_each(?))");
    const rows = identityQuery(db, sql).all(JSON.stringify(ids)) as unknown as IdentityRow[];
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
        payment_confirmed_at: order.confirmed_at === null ? null : new Date(Number(order.confirmed_at)).toISOString(),
      });
    }
    return summaries;
  });
}
