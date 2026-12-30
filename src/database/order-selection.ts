// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { lastStatement, statementFor } from "./statement.ts";
import type { AdminOrderCursor, AdminOrderFilters } from "../orders/model.ts";
import { isDefaultQuery, type ListQuery, type OrderSort } from "../shared/list-query.ts";
import { buildSiteInClause } from "../sites/model.ts";
import { listCreatedDates, listKeyset, listSearch } from "./list-query.ts";

// Checkout expiry belongs to the caller. CSV reads a single snapshot, while
// an administrator page may first have to expire orders and re-read the page.
export function orderSelection(
  query: ListQuery<OrderSort>,
  clientIds: readonly string[],
  filters: Pick<AdminOrderFilters, "alipayAccountId" | "paymentStatus">,
  cursor?: AdminOrderCursor | null,
) {
  // The original newest-first endpoint stores the tie breaker directly on
  // the cursor. Filtered searches and alternative sorts use a list position.
  const standard = !clientIds.length && filters.alipayAccountId === undefined &&
    isDefaultQuery(query, "created_at", "desc");
  const position = standard && cursor
    ? { value: cursor.createdAt, keys: [cursor.orderId] }
    : cursor?.position;
  const seek = listKeyset(
    "orders." + query.sortBy, ["orders.order_id"], query.sortOrder, position,
    query.sortBy === "received_amount_cents",
  );
  const search = listSearch(["orders.order_id", "orders.merchant_order_no", "orders.product_name"], query.q);
  const dates = listCreatedDates("orders.created_at", query.createdFrom, query.createdTo);
  const where = [search.where, seek.where, dates.where].filter(Boolean);
  const parameters = [...search.parameters, ...seek.parameters, ...dates.parameters];
  const sites = buildSiteInClause("orders.api_client_id", clientIds);
  if (sites) {
    where.push(sites.where);
    parameters.push(...sites.parameters);
  }
  if (filters.alipayAccountId !== undefined) {
    where.push("orders.alipay_account_id = ?");
    parameters.push(filters.alipayAccountId);
  }
  if (filters.paymentStatus !== null) {
    where.push("orders.payment_status = ?");
    parameters.push(filters.paymentStatus);
  }
  return { standard, where, parameters, orderBy: seek.orderBy };
}

const reportTables = statementFor(
  "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('sites', ?) LIMIT 2",
);

// Scope the page first. A site configuration can contain a large embedded logo,
// so decode it once per participating site within the same SQLite snapshot.
export function orderReport(
  db: DatabaseSync,
  where: string,
  detail?: { columns: string; orderBy?: string },
) {
  // A review can run on the order projection alone. Summaries and exports
  // require event history and can additionally include the account.
  const review = detail !== undefined && detail.orderBy === undefined;
  const tables = reportTables(db).all(review ? "order_events" : "alipay_accounts").map(row => row.name);
  const includeWebsite = tables.includes("sites");
  const includeAccount = tables.includes("alipay_accounts");
  const confirmedAt = review && !tables.includes("order_events") ? "NULL" : `(
    SELECT MAX(e.occurred_at) FROM order_events e
     WHERE e.order_id = orders.order_id AND e.event_type = 'PAYMENT_CONFIRMED'
  )`;
  const siteNames = includeWebsite ? `,
    names AS MATERIALIZED (
      SELECT client_id, json_extract(configuration, '$.name') AS name
        FROM sites WHERE client_id IN (SELECT api_client_id FROM selected)
    )` : "";
  // An export either returns the entire selection or just its count. Limit
  // before sorting and enriching: the overflow row is never rendered.
  const csvOrder = detail?.orderBy;
  const source = csvOrder
    ? "(SELECT COUNT(*) AS total FROM selected) AS page LEFT JOIN selected AS orders ON page.total <= ?"
    : "selected AS orders";
  const sql = `WITH selected AS MATERIALIZED (
    SELECT orders.order_id, orders.api_client_id, orders.merchant_order_no, orders.product_name,
           orders.requested_amount_cents, orders.payable_amount_cents, orders.received_amount_cents,
           ${includeAccount ? "orders.alipay_account_id" : "NULL"} AS alipay_account_id
           ${detail ? ", " + detail.columns : ""}
      FROM payment_orders AS orders WHERE ${where}
      ${csvOrder ? "LIMIT ?" : ""}
  )${siteNames}
  SELECT orders.*, ${csvOrder ? "page.total AS export_count," : ""}
         ${includeWebsite ? "s.name" : "NULL"} AS site_name,
         ${includeAccount ? "a.name" : "NULL"} AS alipay_account_name,
         ${confirmedAt} AS confirmed_at
    FROM ${source}
    ${includeWebsite ? "LEFT JOIN names s ON s.client_id = orders.api_client_id" : ""}
    ${includeAccount ? "LEFT JOIN alipay_accounts a ON a.account_id = orders.alipay_account_id" : ""}
    ${csvOrder ? "WHERE page.total > 0 ORDER BY " + csvOrder : ""}`;
  return { sql, includeWebsite, includeAccount };
}

// Build one order snapshot for the whole page, even when several matches
// reference the same order. Only prepared statements survive the read.
export function orderPageReader<Row extends {
  order_id: string;
  confirmed_at: number | bigint | null;
}, T>(map: (row: Row, confirmedAt: string | null) => T, detail?: { columns: string }) {
  const query = lastStatement();
  return (db: DatabaseSync, ids: readonly string[]) => {
    const result = new Map<string, T>();
    if (!ids.length) return result;
    const { sql } = orderReport(db, "orders.order_id IN (SELECT value FROM json_each(?))", detail);
    const rows = query(db, sql).all(JSON.stringify(ids)) as unknown as Row[];
    for (const row of rows) {
      const time = row.confirmed_at === null ? null : new Date(Number(row.confirmed_at)).toISOString();
      result.set(row.order_id, map(row, time));
    }
    return result;
  };
}
