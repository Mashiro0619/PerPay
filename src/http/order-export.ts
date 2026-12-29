import {
  normalizeSiteClientIds,
  siteClientIdListSchema,
  siteClientIdSchema,
} from "../sites/model.ts";
import { z } from "zod";
import type { AppDatabase } from "../database/database.ts";
import { orderSelection } from "../database/order-selection.ts";
import { createdDateRange } from "../shared/created-dates.ts";
import { readOrderCsv } from "../database/search.ts";
import {
  normalizeListQuery,
  ORDER_SORT_FIELDS,
  ListQueryError,
} from "../shared/list-query.ts";
import { orderReport } from "./admin-order-summary.ts";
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
  const siteIds = normalizeSiteClientIds(input.api_client_id, input.api_client_ids);
  const { where, parameters, orderBy } = orderSelection(query, siteIds, {
    ...(input.alipay_account_id ? { alipayAccountId: input.alipay_account_id } : {}),
    paymentStatus: input.payment_status ?? null,
  });
  const checkout =
    "CASE WHEN orders.checkout_status = 'OPEN' AND orders.expires_at <= ? THEN 'EXPIRED' ELSE orders.checkout_status END";
  if (input.checkout_status) {
    where.push(checkout + " = ?");
    parameters.push(now, input.checkout_status);
  }
  const csv = await database.read((db) => {
    const { sql, includeWebsite, includeAccount } = orderReport(db, where.join(" AND "), {
      orderBy,
      columns: `orders.order_origin,
        orders.payable_amount_cents - orders.requested_amount_cents AS adjustment_cents,
        orders.received_amount_cents - orders.payable_amount_cents AS difference_cents,
        orders.currency, orders.payment_status, ${checkout} AS checkout_status, orders.created_at`,
    });
    return readOrderCsv(db, sql, [now, ...parameters, MAX_EXPORT_ORDERS + 1, MAX_EXPORT_ORDERS], signal, {
      includeWebsite, includeAccount, limit: MAX_EXPORT_ORDERS,
    });
  });
  if (csv === null) throw new ListQueryError("导出结果超过 10,000 条，请缩小筛选范围");
  return csv;
}
