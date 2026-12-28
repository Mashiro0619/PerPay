// SPDX-License-Identifier: MIT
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
