import {
  buildSiteInClause,
  normalizeSiteClientIds,
  siteClientIdListSchema,
  siteClientIdSchema,
} from "../sites/model.ts";
import { z } from "zod";
import type { AppDatabase } from "../database/database.ts";
import {
  listCreatedDates,
  listKeyset,
  listSearch,
} from "../database/list-query.ts";
import { createdDateRange } from "../shared/created-dates.ts";
import { readOrderCsv } from "../database/search.ts";
import {
  normalizeListQuery,
  ORDER_SORT_FIELDS,
  ListQueryError,
} from "../shared/list-query.ts";
export { csvCell } from "./order-csv.ts";

export const orderExportSchema = z
  .object({
    q: z.string().optional(),
    api_client_id: siteClientIdSchema.optional(),
    api_client_ids: siteClientIdListSchema.optional(),
    alipay_account_id: siteClientIdSchema.optional(),
    sort_by: z.enum(ORDER_SORT_FIELDS).optional(),
    sort_order: z.enum(["asc", "desc"]).optional(),
    payment_status: z.enum(["UNPAID", "CONFIRMED", "DISPUTED"]).optional(),
    checkout_status: z.enum(["OPEN", "CLOSED", "EXPIRED"]).optional(),
    created_from: z.string(),
    created_to: z.string(),
  })
  .strict()
  .refine(
    (input) => !(input.api_client_id !== undefined && input.api_client_ids !== undefined),
    { message: "不能同时指定 api_client_id 与 api_client_ids", path: ["api_client_ids"] },
  );
export type OrderExportInput = z.infer<typeof orderExportSchema>;
export const MAX_EXPORT_ORDERS = 10_000;
/** A single SELECT is one SQLite read snapshot, including historical confirmations.
 * Never use adminPage here: it performs an expiry sweep and changes financial records.
 */
export async function exportOrders(
  database: AppDatabase,
  input: OrderExportInput,
  now: number,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
  const query = normalizeListQuery(
    {
      q: input.q ?? "",
      sortBy: input.sort_by ?? "created_at",
      sortOrder: input.sort_order ?? "desc",
      createdFrom: input.created_from,
      createdTo: input.created_to,
    },
    ORDER_SORT_FIELDS,
    "created_at",
    "desc",
  );
  const range = createdDateRange(query.createdFrom, query.createdTo)!;
  if (range.days > 366)
    throw new ListQueryError("导出创建日期跨度最多 366 天，请缩小范围");
  const search = listSearch(
    ["orders.order_id", "orders.merchant_order_no", "orders.product_name"],
    query.q,
  );
  const dates = listCreatedDates(
    "orders.created_at",
    query.createdFrom,
    query.createdTo,
  );
  const sort = listKeyset(
    "orders." + query.sortBy,
    ["orders.order_id"],
    query.sortOrder,
    null,
    query.sortBy === "received_amount_cents",
  );
  const where = [search.where, dates.where].filter(Boolean);
  const parameters: Array<string | number> = [
    ...search.parameters,
    ...dates.parameters,
  ];
  const siteIds = normalizeSiteClientIds(input.api_client_id, input.api_client_ids);
  const siteFilter = buildSiteInClause("orders.api_client_id", siteIds);
  if (siteFilter) {
    where.push(siteFilter.where);
    parameters.push(...siteFilter.parameters);
  }
  if (input.alipay_account_id) {
    where.push("orders.alipay_account_id = ?"); parameters.push(input.alipay_account_id);
  }
  if (input.payment_status) {
    where.push("orders.payment_status = ?");
    parameters.push(input.payment_status);
  }
  const checkout =
    "CASE WHEN orders.checkout_status = 'OPEN' AND orders.expires_at <= ? THEN 'EXPIRED' ELSE orders.checkout_status END";
  if (input.checkout_status) {
    where.push(checkout + " = ?");
    parameters.push(now, input.checkout_status);
  }
  const csv = await database.read((db) => {
    const includeWebsite = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites'").get() !== undefined;
    const includeAccount = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_accounts'").get() !== undefined;
    const sql = `SELECT orders.api_client_id, ${includeWebsite ? "(SELECT json_extract(configuration, '$.name') FROM sites WHERE client_id = orders.api_client_id)" : "NULL"} AS site_name, orders.merchant_order_no, orders.order_id, orders.product_name,
      orders.requested_amount_cents, orders.payable_amount_cents, orders.received_amount_cents,
      orders.order_origin,
      orders.payable_amount_cents - orders.requested_amount_cents AS adjustment_cents,
      orders.received_amount_cents - orders.payable_amount_cents AS difference_cents,
      orders.currency, orders.payment_status, ${checkout} AS checkout_status, orders.created_at,
      ${includeAccount ? "orders.alipay_account_id, (SELECT name FROM alipay_accounts WHERE account_id = orders.alipay_account_id)" : "NULL AS alipay_account_id, NULL"} AS alipay_account_name,
      (SELECT MAX(e.occurred_at) FROM order_events e WHERE e.order_id = orders.order_id AND e.event_type = 'PAYMENT_CONFIRMED') AS confirmed_at
    FROM payment_orders AS orders WHERE ${where.join(" AND ")} ORDER BY ${sort.orderBy} LIMIT ?`;
    return readOrderCsv(db, sql, [now, ...parameters, MAX_EXPORT_ORDERS + 1], signal, {
      includeWebsite, includeAccount, limit: MAX_EXPORT_ORDERS,
    });
  });
  if (csv === null) throw new ListQueryError("导出结果超过 10,000 条，请缩小筛选范围");
  return csv;
}
