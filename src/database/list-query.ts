import { createdDateRange } from "../shared/created-dates.ts";
import type { ListPosition, SortOrder } from "../shared/list-query.ts";
import { ListQueryError } from "../shared/list-query.ts";

/** SQL expressions and tie-break columns must come only from application whitelists. */
export function listKeyset(
  expression: string,
  keys: readonly string[],
  order: SortOrder,
  position: ListPosition | null | undefined,
  nullable = false,
) {
  const direction = order === "asc" ? "ASC" : "DESC";
  const compare = order === "asc" ? ">" : "<";
  const orderBy =
    expression +
    " " +
    direction +
    (nullable ? " NULLS LAST" : "") +
    ", " +
    keys.map((key) => key + " " + direction).join(", ");
  if (!position)
    return { orderBy, where: "", parameters: [] as Array<string | number> };
  const value = position.value;
  if (
    position.keys.length !== keys.length ||
    position.keys.some((key) => typeof key !== "string") ||
    (value !== null &&
      typeof value !== "string" &&
      !(typeof value === "number" && Number.isSafeInteger(value))) ||
    (!nullable && value === null)
  )
    throw new ListQueryError("分页游标无效");
  const tie = keys.length === 1 ? keys[0]! : "(" + keys.join(", ") + ")";
  const slots =
    keys.length === 1 ? "?" : "(" + keys.map(() => "?").join(", ") + ")";
  const tail = tie + " " + compare + " " + slots;
  if (value === null)
    return {
      orderBy,
      where: "(" + expression + " IS NULL AND " + tail + ")",
      parameters: [...position.keys],
    };
  return {
    orderBy,
    where:
      "(" +
      expression +
      " " +
      compare +
      " ? OR (" +
      expression +
      " = ? AND " +
      tail +
      ")" +
      (nullable ? " OR " + expression + " IS NULL" : "") +
      ")",
    parameters: [value, value, ...position.keys],
  };
}
/** instr uses literal text; percent, underscore and quotes never become LIKE patterns. */
export function listSearch(columns: readonly string[], q: string) {
  return q
    ? {
        where:
          "(" +
          columns
            .map((column) => "instr(COALESCE(" + column + ", ''), ?) > 0")
            .join(" OR ") +
          ")",
        parameters: columns.map(() => q),
      }
    : { where: "", parameters: [] as string[] };
}

// Match literal keywords in each source once, before joining full notification
// details. The work queue also searches the event type (its category).
export function deliverySearch(q: string, includeEventType = false) {
  if (!q) return { where: "", parameters: [] as string[] };
  const deliveries = listSearch(["d.delivery_id", "d.outbox_event_id", "d.last_error_code"], q);
  const events = listSearch(includeEventType ? ["e.aggregate_id", "e.event_type"] : ["e.aggregate_id"], q);
  const orders = listSearch(["o.merchant_order_no", "o.product_name"], q);
  return {
    where: `delivery.rowid IN (
      SELECT d.rowid FROM webhook_deliveries AS d
       WHERE ${deliveries.where}
          OR d.target_id IN (SELECT t.target_id FROM webhook_targets AS t WHERE instr(t.target_url, ?) > 0)
          OR d.outbox_event_id IN (
            SELECT e.outbox_event_id FROM outbox_events AS e
             WHERE ${events.where}
                OR e.aggregate_id IN (SELECT o.order_id FROM payment_orders AS o WHERE ${orders.where})
          )
    )`,
    parameters: [...deliveries.parameters, q, ...events.parameters, ...orders.parameters],
  };
}

export function listCreatedDates(column: string, from?: string, to?: string) {
  const dates = createdDateRange(from, to);
  return dates ? {where: column + " >= ? AND " + column + " < ?", parameters: [dates.start, dates.end]} : {where:"",parameters:[]};
}
