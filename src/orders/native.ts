// SPDX-License-Identifier: MIT
import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { statementFor } from "../database/statement.ts";
import { ALIPAY_CHANNEL, type OrderProjection } from "./model.ts";

const id = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const limit = z.string().regex(/^[1-9][0-9]?$|^100$/).transform(Number).default(50);
const millis = z.string().regex(/^(0|[1-9][0-9]{0,15})$/).transform(Number).pipe(z.int().nonnegative());
const cursor = z.string().min(1).max(512).optional();
export const orderListQuery = z.object({
  limit, cursor,
  payment_status: z.enum(["UNPAID", "CONFIRMED", "DISPUTED"]).optional(),
  created_from_ms: millis.optional(),
  created_before_ms: millis.optional(),
}).strict().refine(q => q.created_from_ms === undefined || q.created_before_ms === undefined ||
  q.created_from_ms < q.created_before_ms);
export const eventListQuery = z.object({
  limit, cursor, order_id: id.optional(), start: z.literal("now").optional(),
}).strict().refine(q => !q.cursor || !q.start);

export class NativeCursorError extends Error {
  readonly expired: boolean;
  constructor(expired = false) {
    super(expired ? "同步起点已失效，请重新核对订单。" : "游标无效，请检查筛选条件。");
    this.expired = expired;
  }
}

// The stable site, resource and filter set are authenticated together with the
// position. Pagination size and the current signing key may change between pages.
function cursorCodec(db: DatabaseSync, master: Uint8Array, scope: unknown[]) {
  const generation = db.prepare("SELECT value FROM system_metadata WHERE key='native_cursor_generation'").get()?.value;
  if (typeof generation !== "string") throw new Error("missing cursor generation");
  const signature = (value: string) => createHmac("sha256", master).update("perpay:cursor:v2\n")
    .update(JSON.stringify(scope)).update("\n").update(value).digest("hex");
  return {
    encode(position: unknown[]) {
      const text = Buffer.from(JSON.stringify([generation, ...position])).toString("base64url");
      return text + "_" + signature(text);
    },
    decode(value: string): unknown[] {
      const match = /^([a-zA-Z0-9_-]+)_([a-f0-9]{64})$/.exec(value);
      if (!match || !timingSafeEqual(Buffer.from(match[2]!), Buffer.from(signature(match[1]!)))) throw new NativeCursorError();
      const [saved, ...position] = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8")) as unknown[];
      if (saved !== generation) throw new NativeCursorError(true);
      return position;
    },
  };
}

interface PaymentEvidence {
  financial_operation_id: string;
  reverses_operation_id: string | null;
  occurred_at: number | bigint | null;
  occurred_at_precision_ms: number | bigint | null;
  alipay_order_no: string | null;
}

interface PaymentEventRow extends PaymentEvidence {
  sequence: number | bigint;
  event_id: string;
  client_id: string;
  order_id: string;
  event_type: "PAYMENT_CONFIRMED" | "PAYMENT_DISPUTED";
  aggregate_version: number | bigint;
  created_at: number | bigint;
  payload_json: string;
  metadata_json: string;
}

// Never join the latest match to an earlier confirmation. Every event is tied to
// its own financial operation and original evidence, including after reversal.
const eventFields = `log.sequence, log.event_id, log.client_id, log.order_id,
    e.event_type, e.aggregate_version, e.created_at, e.payload_json, o.metadata_json,
    op.financial_operation_id, op.reverses_operation_id, l.occurred_at, l.occurred_at_precision_ms, l.alipay_order_no`;

function eventEvidence(join: "JOIN" | "LEFT JOIN") {
  return `${join} outbox_events e ON e.outbox_event_id = log.event_id AND e.aggregate_id = log.order_id
    ${join} payment_orders o ON o.order_id = log.order_id AND o.api_client_id = log.client_id AND o.order_origin = 'NATIVE'
    ${join} financial_operations op ON op.financial_operation_id = e.financial_operation_id AND op.order_id = o.order_id
    LEFT JOIN ledger_entries l ON l.ledger_entry_id = op.ledger_entry_id`;
}

const eventSelect = `SELECT ${eventFields} FROM native_event_log log ${eventEvidence("JOIN")}`;

// Drive inspection from distinct posted bodies. Missing evidence must stay
// visible as a failed lookup, even if the log itself is missing.
export function postedWebhookEventsV2(db: DatabaseSync) {
  const rows = db.prepare(`
    SELECT posted.request_body_fingerprint, ${eventFields}
      FROM (
        SELECT DISTINCT t.api_client_id, d.outbox_event_id, a.request_body_fingerprint
          FROM webhook_attempts a JOIN webhook_deliveries d ON d.delivery_id = a.delivery_id
          JOIN webhook_targets t ON t.target_id = d.target_id WHERE a.native_version = 2
      ) posted
      LEFT JOIN native_event_log log ON log.event_id = posted.outbox_event_id AND log.client_id = posted.api_client_id
      ${eventEvidence("LEFT JOIN")}`);
  return rows.iterate() as Iterable<{ request_body_fingerprint: string } &
    (PaymentEventRow | { financial_operation_id: null })>;
}

function evidenceV2(row: PaymentEvidence | undefined, confirmed: boolean) {
  if (confirmed && (!row || row.reverses_operation_id)) throw new Error("missing active payment evidence");
  return {
    confirmed_by_operation_id: confirmed ? row!.financial_operation_id : null,
    paid_at_ms: row?.occurred_at == null ? null : Number(row.occurred_at),
    paid_at_precision_ms: row?.occurred_at_precision_ms == null ? null : Number(row.occurred_at_precision_ms),
    alipay_order_no: row?.alipay_order_no ?? null,
  };
}

// Frozen for webhook_attempts.native_version = 2. Field order, nulls, and
// evidence are part of the stored digest. Extend read APIs outside this function.
function projectEventV2(row: PaymentEventRow) {
  const facts = JSON.parse(row.payload_json) as Record<string, string | number | null>;
  const disputed = row.event_type === "PAYMENT_DISPUTED";
  if (disputed !== Boolean(row.reverses_operation_id)) throw new Error("invalid payment reversal evidence");
  return {
    schema: "perpay:event:v2",
    event_id: row.event_id,
    event_type: row.event_type,
    site_id: row.client_id,
    occurred_at_ms: Number(row.created_at),
    financial_operation_id: row.financial_operation_id,
    order_id: row.order_id,
    order_version: Number(row.aggregate_version),
    merchant_order_no: facts.merchant_order_no,
    product_name: facts.product_name,
    note: facts.note ?? null,
    currency: facts.currency,
    payment_channel: ALIPAY_CHANNEL,
    requested_amount_cents: facts.requested_amount_cents,
    payable_amount_cents: facts.payable_amount_cents,
    received_amount_cents: facts.received_amount_cents,
    payment_status: facts.payment_status,
    payment_basis: facts.payment_basis,
    refund_status: facts.refund_status,
    metadata: JSON.parse(row.metadata_json) as Record<string, string>,
    ...evidenceV2(row, !disputed),
    ...(disputed ? { reverses_operation_id: row.reverses_operation_id, reason: "MATCH_REVERSED" } : {}),
  };
}

const oneEvent = statementFor(eventSelect + " WHERE log.client_id = ? AND log.event_id = ?");

function readEvent(db: DatabaseSync, siteId: string, eventId: string) {
  return oneEvent(db).get(siteId, eventId) as unknown as PaymentEventRow | undefined;
}

export function serializeWebhookBodyV2(row: PaymentEventRow) {
  return JSON.stringify(projectEventV2(row));
}

export function webhookBodyV2(db: DatabaseSync, siteId: string, eventId: string) {
  const row = readEvent(db, siteId, eventId);
  return row ? serializeWebhookBodyV2(row) : null;
}

export function nativeEvent(db: DatabaseSync, siteId: string, eventId: string) {
  const row = readEvent(db, siteId, eventId);
  return row ? projectEventV2(row) : null;
}

export function nativeOrderId(db: DatabaseSync, siteId: string, identifier: string, byNumber: boolean): string | null {
  const field = byNumber ? "merchant_order_no" : "order_id";
  const row = db.prepare(`SELECT order_id FROM payment_orders
    WHERE api_client_id = ? AND order_origin = 'NATIVE' AND ${field} = ?`).get(siteId, identifier);
  return row ? String(row.order_id) : null;
}

export function nativeOrder(db: DatabaseSync, siteId: string, order: OrderProjection, publicOrigin: string) {
  const row = db.prepare(`SELECT metadata_json FROM payment_orders
    WHERE api_client_id = ? AND order_id = ? AND version = ? AND order_origin = 'NATIVE'`)
    .get(siteId, order.orderId, order.version);
  if (!row) throw new Error("native order projection mismatch");
  const payment = order.payment.status === "UNPAID" ? undefined :
    db.prepare(eventSelect + " WHERE log.client_id = ? AND log.order_id = ? ORDER BY log.sequence DESC LIMIT 1")
      .get(siteId, order.orderId) as unknown as PaymentEventRow | undefined;
  return {
    site_id: siteId, order_id: order.orderId, merchant_order_no: order.merchantOrderNo,
    product_name: order.productName, note: order.note, currency: order.currency, payment_channel: ALIPAY_CHANNEL,
    requested_amount_cents: order.requestedAmountCents, payable_amount_cents: order.payableAmountCents,
    received_amount_cents: order.receivedAmountCents,
    metadata: JSON.parse(String(row.metadata_json)) as Record<string, string>,
    payment_status: order.payment.status, payment_basis: order.payment.basis, refund_status: order.refund.status,
    order_version: order.version, created_at_ms: order.createdAt, updated_at_ms: order.updatedAt,
    ...evidenceV2(payment, order.payment.status === "CONFIRMED"),
    checkout: {
      status: order.checkout.status, expires_at_ms: order.checkout.expiresAt, closed_at_ms: order.checkout.closedAt,
      checkout_url: order.checkout.status === "OPEN" && order.payment.status === "UNPAID"
        ? new URL("/checkout/" + encodeURIComponent(order.checkoutToken), publicOrigin).href : null,
    },
  };
}

export function nativeOrders(db: DatabaseSync, siteId: string, master: Uint8Array, q: z.infer<typeof orderListQuery>) {
  const codec = cursorCodec(db, master, ["orders", siteId, q.payment_status, q.created_from_ms, q.created_before_ms]);
  const where = ["api_client_id = ?", "order_origin = 'NATIVE'"];
  const args: SQLInputValue[] = [siteId];
  if (q.payment_status) { where.push("payment_status = ?"); args.push(q.payment_status); }
  if (q.created_from_ms !== undefined) { where.push("created_at >= ?"); args.push(q.created_from_ms); }
  if (q.created_before_ms !== undefined) { where.push("created_at < ?"); args.push(q.created_before_ms); }
  if (q.cursor) {
    const [created, orderId] = codec.decode(q.cursor) as [number, string];
    where.push("(created_at, order_id) < (?, ?)"); args.push(created, orderId);
  }
  const rows = db.prepare(`SELECT api_client_id AS site_id, order_id, merchant_order_no, currency,
    ? AS payment_channel, requested_amount_cents, payable_amount_cents, received_amount_cents, payment_status,
    version AS order_version, created_at AS created_at_ms FROM payment_orders WHERE ${where.join(" AND ")}
    ORDER BY created_at DESC, order_id DESC LIMIT ?`).all(ALIPAY_CHANNEL, ...args, q.limit + 1);
  const data = rows.slice(0, q.limit).map(row => Object.fromEntries(Object.entries(row).map(
    ([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])));
  const last = data.at(-1);
  const more = rows.length > q.limit;
  return { data, page: { has_more: more, next_cursor: more ? codec.encode([last!.created_at_ms, last!.order_id]) : null } };
}

export function nativeEvents(db: DatabaseSync, siteId: string, master: Uint8Array, q: z.infer<typeof eventListQuery>) {
  const codec = cursorCodec(db, master, ["events", siteId, q.order_id]);
  const [after, savedUpper] = q.cursor ? codec.decode(q.cursor) as [number, number | null] : [0, null];
  const current = Number(db.prepare("SELECT coalesce(max(sequence),0) AS n FROM native_event_log WHERE client_id = ?").get(siteId)!.n);
  if (current < after || (savedUpper !== null && savedUpper > current)) throw new NativeCursorError(true);
  const upper = savedUpper ?? current;
  const data: ReturnType<typeof projectEventV2>[] = [];
  let last = after, more = false, bytes = 0;
  if (q.start !== "now") {
    const sql = eventSelect + " WHERE log.client_id = ? AND log.sequence > ? AND log.sequence <= ?" +
      (q.order_id ? " AND log.order_id = ?" : "") + " ORDER BY log.sequence LIMIT ?";
    const rows = db.prepare(sql).iterate(siteId, after, upper, ...(q.order_id ? [q.order_id] : []), q.limit + 1);
    for (const raw of rows) {
      if (data.length === q.limit) { more = true; break; }
      const row = raw as unknown as PaymentEventRow;
      const event = projectEventV2(row);
      // Reserve more than the largest encoded cursor and page envelope.
      bytes += Buffer.byteLength(JSON.stringify(event)) + 1;
      if (bytes > 256 * 1024 - 640) {
        if (!data.length) throw new Error("single event exceeds page limit");
        more = true;
        break;
      }
      last = Number(row.sequence);
      data.push(event);
    }
  }
  return { data, page: { has_more: more, next_cursor: codec.encode(more ? [last, upper] : [upper, null]) } };
}
