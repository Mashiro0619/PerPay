import { assertSiteOrder } from "../sites/admin-scope.ts";
import { z } from "zod";
import { withinCodePointLimit } from "../shared/text.ts";
import type { AppDatabase } from "./database.ts";
import { AdminOperationError, adminFingerprint, adminOperationIdSchema, adminOperationTime,
  recordAdminOperation, replayAdminOperation, type AdminOperationContext } from "./admin-operation-store.ts";

export const refundMarkRequestSchema = z.object({
  operation_id: adminOperationIdSchema,
  version: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  marked: z.boolean(),
  note: z.string().refine((s) => s.isWellFormed(), "must contain Unicode scalar values")
    .refine((s) => withinCodePointLimit(s, 500), "must contain at most 500 characters")
    .refine((s) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(s), "must not contain non-whitespace control characters").trim().optional(),
}).strict();
export const reviewedRefundMarkRequestSchema = refundMarkRequestSchema.extend({
  order_version: z.number().int().positive(),
  payment_match_id: adminOperationIdSchema,
});
export interface AdminRefundMark {
  readonly marked: boolean; readonly version: number; readonly note: string | null;
  readonly updated_at: string | null; readonly updated_by: string | null;
}
export interface AdminRefundMarkEvent extends AdminRefundMark { readonly operation_id: string; }
const EMPTY_MARK: AdminRefundMark = Object.freeze({ marked: false, version: 0, note: null, updated_at: null, updated_by: null });
interface MarkRow { order_id: string; operation_id: string; marked: number | bigint; version: number | bigint; note: string | null; created_at: number | bigint; actor_id: string; }
const EVENT_SELECT = `SELECT event.order_id, event.operation_id, event.version, event.marked, event.note, op.created_at, op.actor_id
  FROM admin_refund_mark_events AS event JOIN admin_operation_log AS op ON op.operation_id = event.operation_id`;

export function adminRefundMarks(database: AppDatabase, orderIds: readonly string[]): ReadonlyMap<string, AdminRefundMark> {
  if (!orderIds.length) return new Map();
  return database.read((connection) => {
    const rows = connection.prepare(EVENT_SELECT + " JOIN admin_refund_marks AS current ON current.order_id = event.order_id AND current.version = event.version WHERE event.order_id IN (" + orderIds.map(() => "?").join(",") + ")")
      .all(...orderIds) as unknown as MarkRow[];
    const values = new Map<string, AdminRefundMark>(orderIds.map((id) => [id, EMPTY_MARK]));
    for (const row of rows) values.set(row.order_id, mapMark(row));
    return values;
  });
}
export function adminRefundMarkHistory(database: AppDatabase, orderId: string): readonly AdminRefundMarkEvent[] {
  return database.read((connection) => (connection.prepare(EVENT_SELECT + " WHERE event.order_id = ? ORDER BY event.version DESC")
    .all(orderId) as unknown as MarkRow[]).map((row) => ({ ...mapMark(row), operation_id: row.operation_id })));
}
export function setAdminRefundMark(
  database: Pick<AppDatabase, "write">,
  orderId: string,
  input: z.infer<typeof refundMarkRequestSchema>,
  context: AdminOperationContext,
  reviewed?: { orderVersion: number; paymentMatchId: string },
): { operation_id: string; refund_mark: AdminRefundMark } {
  adminOperationIdSchema.parse(orderId);
  const request = refundMarkRequestSchema.parse(input);
  const note = request.note || null;
  const fingerprint = adminFingerprint({ order_id: orderId, version: request.version, marked: request.marked, note });
  return database.write((connection) => {
    assertSiteOrder(connection, context.expectedClientId, orderId);
    const replay = replayAdminOperation<{ operation_id: string; refund_mark: AdminRefundMark }>(connection, request.operation_id, "orders.refund_mark", fingerprint, context.actorId);
    if (replay) return replay;
    // A disputed order retains the receipt from its last confirmation. Sequence
    // also orders multiple confirmations that share the same timestamp.
    const order = connection.prepare(`
      SELECT o.payment_status, o.received_amount_cents, o.version, mark.version AS mark_version,
             (SELECT json_extract(details_json, '$.payment_match_id') FROM order_events
               WHERE order_id = o.order_id AND event_type = 'PAYMENT_CONFIRMED'
               ORDER BY sequence DESC LIMIT 1) AS payment_match_id
        FROM payment_orders o LEFT JOIN admin_refund_marks mark ON mark.order_id = o.order_id
       WHERE o.order_id = ?`).get(orderId);
    if (!order) throw new AdminOperationError(404, "order_not_found", "订单不存在");
    const version = Number(order.mark_version ?? 0);
    if (version !== request.version) throw new AdminOperationError(409, "refund_mark_version_conflict", "退款标记已变化，请刷新后重试");
    if (request.marked && ((order.payment_status !== "CONFIRMED" && order.payment_status !== "DISPUTED") || Number(order.received_amount_cents ?? 0) <= 0)) {
      throw new AdminOperationError(409, "refund_mark_not_allowed", "只有存在实收金额的已确认或争议订单可以标记退款");
    }
    if (reviewed && (Number(order.version) !== reviewed.orderVersion || order.payment_match_id !== reviewed.paymentMatchId)) {
      throw new AdminOperationError(409, "refund_mark_version_conflict", "收款关联已变化，请重新核对实收流水");
    }
    const now = adminOperationTime(connection, context.now);
    const result = { operation_id: request.operation_id, refund_mark: { marked: request.marked, version: version + 1, note,
      updated_at: new Date(now).toISOString(), updated_by: context.actorId } };
    recordAdminOperation(connection, { operationId: request.operation_id, action: "orders.refund_mark", requestFingerprint: fingerprint,
      result, now, context, subjectId: orderId });
    connection.prepare("INSERT INTO admin_refund_mark_events(operation_id, order_id, version, marked, note) VALUES (?, ?, ?, ?, ?)")
      .run(request.operation_id, orderId, version + 1, request.marked ? 1 : 0, note);
    if (version === 0) {
      connection.prepare("INSERT INTO admin_refund_marks(order_id, version) VALUES (?, 1)").run(orderId);
    } else {
      connection.prepare("UPDATE admin_refund_marks SET version = ? WHERE order_id = ? AND version = ?").run(version + 1, orderId, version);
    }
    return result;
  });
}
function mapMark(row: MarkRow): AdminRefundMark {
  return { marked: Number(row.marked) === 1, version: Number(row.version), note: row.note,
    updated_at: new Date(Number(row.created_at)).toISOString(), updated_by: row.actor_id };
}
