import type { z } from "zod";
import { alipayAccountIdSchema } from "../alipay-accounts/model.ts";
import type { LedgerConflictCursor, LedgerConflictStatus } from "../ledger/model.ts";
import type { WebhookDeliveryCursor, WebhookDeliveryStatus } from "../notifications/index.ts";
import {
  checkoutStatusSchema, paymentStatusSchema, type AdminOrderCursor, type AdminOrderFilters,
} from "../orders/model.ts";
import type {
  FinancialExceptionCursor, PaymentMatchHistoryCursor, PaymentMatchStatus,
} from "../reconciliation/index.ts";
import {
  CONFLICT_SORT_FIELDS, DELIVERY_SORT_FIELDS, EXCEPTION_SORT_FIELDS, MATCH_SORT_FIELDS,
  ORDER_SORT_FIELDS, WORK_ITEM_SORT_FIELDS, ListQueryError, readListQuery, type ListPosition,
} from "../shared/list-query.ts";
import { canonicalSiteFilterScope, parseSiteClientIdFilter } from "../sites/model.ts";
import {
  ADMIN_WORK_ITEM_TYPES, ADMIN_WORK_ITEM_VISIBILITIES,
  type AdminWorkItemCursor, type AdminWorkItemKind,
} from "./admin-work-items.ts";
import { decodeListCursor, encodeListCursor } from "./list-cursor.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PAGE_KEYS = ["limit", "cursor", "q", "sort_by", "sort_order"];
const DATED_PAGE_KEYS = [...PAGE_KEYS, "created_from", "created_to", "api_client_id"];
const DELIVERY_STATUSES: readonly WebhookDeliveryStatus[] = [
  "PENDING", "LEASED", "RETRY_WAIT", "ACKNOWLEDGED", "DEAD_LETTER",
];

function invalid(message = "查询参数校验失败"): never {
  throw new ListQueryError(message);
}

function checkKeys(values: URLSearchParams, allowed: readonly string[]) {
  for (const key of values.keys()) {
    if (!allowed.includes(key)) invalid();
  }
}

function single(values: URLSearchParams, key: string, message?: string) {
  const entries = values.getAll(key);
  if (entries.length > 1) invalid(message);
  return entries[0];
}

function pageLimit(values: URLSearchParams): number {
  const raw = single(values, "limit") ?? "100";
  if (!/^[1-9][0-9]{0,2}$/.test(raw) || Number(raw) > 200) invalid();
  return Number(raw);
}

function choice<T extends string>(value: string, choices: readonly T[]): T {
  if (!choices.includes(value as T)) invalid();
  return value as T;
}

function optionalFilter<T>(values: URLSearchParams, key: string, schema: z.ZodType<T>, message?: string) {
  const value = single(values, key, message);
  if (value === undefined) return null;
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalid(message);
  return parsed.data;
}

export function siteFilter(values: URLSearchParams, message = "网站筛选无效") {
  const raw = single(values, "api_client_id", message);
  if (raw === undefined) return [];
  return parseSiteClientIdFilter(raw) ?? invalid(message);
}

function providerFilter(values: URLSearchParams, active: string | null) {
  const key = single(values, "provider_account_key");
  if (key === undefined) return active;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(key)) invalid();
  return key;
}

// Use exactly the same scope for reading the current position and issuing the next one.
// Store queries with a default sort may return just the row identity and timestamp.
function pageCursor<T extends { readonly position?: ListPosition }>(
  values: URLSearchParams,
  resource: string,
  scope: readonly unknown[],
  defaultPosition: (row: T) => ListPosition | null,
  valueType: "string" | "number" = "number",
  keyCount = 1,
) {
  const raw = single(values, "cursor");
  const position = raw === undefined ? null : decodeListCursor(raw, resource, scope, valueType, keyCount);
  if (raw !== undefined && !position) invalid();
  if (position && !UUID.test(position.keys[keyCount - 1]!)) invalid("分页游标无效");
  return {
    position,
    encode: (next: T | null) =>
      encodeListCursor(resource, scope, next ? next.position ?? defaultPosition(next) : null),
  };
}

export function readAdminWorkItemPageQuery(values: URLSearchParams) {
  checkKeys(values, [...PAGE_KEYS, "api_client_id", "type", "visibility"]);
  // This endpoint rejects duplicates before interpreting any filters.
  for (const key of values.keys()) single(values, key);
  const apiClientIds = siteFilter(values);
  const type = choice(values.get("type") ?? "ALL", ADMIN_WORK_ITEM_TYPES);
  const visibility = choice(values.get("visibility") ?? "ACTIVE", ADMIN_WORK_ITEM_VISIBILITIES);
  const limit = pageLimit(values);
  const query = readListQuery(values, WORK_ITEM_SORT_FIELDS, visibility === "IGNORED" ? "ignored_at" : "actionable_at", "desc");
  const priority = query.sortBy === "priority";
  if (query.sortBy === "ignored_at" && visibility !== "IGNORED") invalid("忽略时间仅能用于已忽略视图");
  if (priority && visibility !== "ACTIVE") invalid("优先级排序仅能用于待处理视图");

  const { position, encode } = pageCursor<AdminWorkItemCursor>(
    values, "work-items", [query, type, visibility, canonicalSiteFilterScope(apiClientIds)],
    row => ({ value: row.actionableAt, keys: [row.kind, row.itemId] }), "number", priority ? 3 : 2,
  );
  let cursor: AdminWorkItemCursor | null = null;
  if (position) {
    const kind = position.keys[priority ? 1 : 0] as AdminWorkItemKind;
    if (
      position.value === null || (priority && !["0", "1"].includes(position.keys[0]!)) ||
      !["FINANCIAL_EXCEPTION", "LEDGER_CONFLICT", "NOTIFICATION_FAILURE"].includes(kind) ||
      (type !== "ALL" && type !== kind)
    ) invalid("分页游标无效");
    cursor = { actionableAt: position.value as number, kind, itemId: position.keys.at(-1)!, position };
  }
  const input = {
    ...(apiClientIds.length === 1 ? { apiClientId: apiClientIds[0]! } : {}),
    ...(apiClientIds.length ? { apiClientIds } : {}),
    query, type, visibility, limit, cursor,
  };
  return { input, encode };
}

export function readAdminOrderPageQuery(values: URLSearchParams) {
  const query = readListQuery(values, ORDER_SORT_FIELDS, "created_at", "desc");
  checkKeys(values, [...DATED_PAGE_KEYS, "checkout_status", "payment_status", "alipay_account_id"]);
  const limit = pageLimit(values);
  const checkoutStatus = optionalFilter(values, "checkout_status", checkoutStatusSchema);
  const paymentStatus = optionalFilter(values, "payment_status", paymentStatusSchema);
  const apiClientIds = siteFilter(values, "网站筛选无效。");
  const alipayAccountId = optionalFilter(values, "alipay_account_id", alipayAccountIdSchema, "收款账号筛选无效。");
  // The property order and single-site representation are part of the cursor binding.
  const filters: AdminOrderFilters = {
    ...(alipayAccountId ? { alipayAccountId } : {}),
    ...(apiClientIds.length === 1 ? { apiClientId: apiClientIds[0]! } : {}),
    ...(apiClientIds.length > 1 ? { apiClientIds } : {}),
    checkoutStatus,
    paymentStatus,
  };
  const { position, encode } = pageCursor<AdminOrderCursor>(
    values, "orders", [query, filters], row => ({ value: row.createdAt, keys: [row.orderId] }),
  );
  if (position?.value === null && query.sortBy !== "received_amount_cents") invalid("分页游标无效");
  const cursor = position && {
    createdAt: query.sortBy === "created_at" ? position.value as number : 0,
    orderId: position.keys[0]!, position,
  };
  return { input: { limit, query, filters, cursor }, encode };
}

export function readLedgerConflictPageQuery(values: URLSearchParams, active: string | null) {
  const query = readListQuery(values, CONFLICT_SORT_FIELDS, "created_at", "asc");
  checkKeys(values, [...PAGE_KEYS, "status", "provider_account_key"]);
  const limit = pageLimit(values);
  const status = choice<LedgerConflictStatus | "ALL">(single(values, "status") ?? "OPEN", [
    "ALL", "OPEN", "IGNORED", "RESOLVED",
  ]);
  const providerAccountKey = providerFilter(values, active);
  const externalId = query.sortBy === "external_event_id";
  const { position, encode } = pageCursor<LedgerConflictCursor>(
    values, "conflicts", [query, status, providerAccountKey],
    row => ({ value: row.createdAt, keys: [row.conflictId] }), externalId ? "string" : "number",
  );
  if (position?.value === null && !externalId) invalid("分页游标无效");
  const cursor = position && {
    createdAt: externalId ? 0 : position.value as number, conflictId: position.keys[0]!, position,
  };
  return { input: { limit, query, status, providerAccountKey, cursor }, encode };
}

export function readPaymentMatchHistoryPageQuery(values: URLSearchParams) {
  const query = readListQuery(values, MATCH_SORT_FIELDS, "event_sequence", "asc");
  checkKeys(values, [...PAGE_KEYS, "status"]);
  const limit = pageLimit(values);
  const status = choice<PaymentMatchStatus>(single(values, "status") ?? "SETTLED", ["SETTLED", "REVERSED"]);
  const { position, encode } = pageCursor<PaymentMatchHistoryCursor>(
    values, "matches", [query, status], () => null,
  );
  const sequence = query.sortBy === "event_sequence";
  if (position && (position.value === null || (sequence && Number(position.value) < 1))) invalid("分页游标无效");
  const cursor = position && { eventSequence: sequence ? position.value as number : 1, position };
  return { input: { limit, query, status, cursor }, encode };
}

export function readExceptionPageQuery(values: URLSearchParams, active: string | null) {
  const query = readListQuery(values, EXCEPTION_SORT_FIELDS, "created_at", "asc");
  checkKeys(values, [...PAGE_KEYS, "provider_account_key"]);
  const limit = pageLimit(values);
  const providerAccountKey = providerFilter(values, active);
  const { position, encode } = pageCursor<FinancialExceptionCursor>(
    values, "exceptions", [query, providerAccountKey], row => ({ value: row.createdAt, keys: [row.exceptionId] }),
  );
  if (position?.value === null) invalid("分页游标无效");
  const cursor = position && {
    createdAt: position.value as number, exceptionId: position.keys[0]!, position,
  };
  return { input: { limit, query, providerAccountKey, cursor }, encode };
}

export function readWebhookDeliveryPageQuery(values: URLSearchParams) {
  const query = readListQuery(values, DELIVERY_SORT_FIELDS, "created_at", "asc");
  checkKeys(values, [...DATED_PAGE_KEYS, "status", "latest_only"]);
  const latestOnly = choice(single(values, "latest_only") ?? "false", ["true", "false"]) === "true";
  const clientIds = siteFilter(values);
  const limit = pageLimit(values);
  const raw = single(values, "status");
  const status = raw === undefined ? null : choice(raw, DELIVERY_STATUSES);
  // Unfiltered deliveries predate latest_only and must keep their original scope.
  const scope = [query, status, canonicalSiteFilterScope(clientIds)];
  if (latestOnly) scope.push("latest");
  const { position, encode } = pageCursor<WebhookDeliveryCursor>(
    values, "deliveries", scope, row => ({ value: row.createdAt, keys: [row.deliveryId] }),
  );
  if (position?.value === null && query.sortBy !== "next_attempt_at") invalid("分页游标无效");
  const cursor = position && {
    createdAt: query.sortBy === "created_at" ? position.value as number : 0,
    deliveryId: position.keys[0]!, position,
  };
  return { input: { limit, clientIds, query, latestOnly, status, cursor }, encode };
}

const ORDER_DELIVERIES_PREFIX = "perpay:order-webhook-deliveries:v1";

export function readOrderWebhookDeliveryPageQuery(values: URLSearchParams, orderId: string) {
  checkKeys(values, ["limit", "cursor"]);
  const limit = pageLimit(values);
  const raw = single(values, "cursor");
  const cursor = raw === undefined ? null : decodeOrderDelivery(raw, orderId);
  return {
    input: { limit, cursor },
    encode: (next: WebhookDeliveryCursor | null) => next && Buffer.from(
      [ORDER_DELIVERIES_PREFIX, orderId, next.createdAt, next.deliveryId].join("\n"), "ascii",
    ).toString("base64url"),
  };
}

function decodeOrderDelivery(value: string, orderId: string) {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(value)) invalid();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value || bytes.some(byte => byte > 0x7f)) invalid();
  const [prefix, order, time, deliveryId, extra] = bytes.toString("ascii").split("\n");
  if (
    prefix !== ORDER_DELIVERIES_PREFIX || order !== orderId || !UUID.test(order) ||
    !time || !/^(0|[1-9][0-9]*)$/.test(time) || !Number.isSafeInteger(Number(time)) ||
    !deliveryId || !UUID.test(deliveryId) || extra !== undefined
  ) invalid();
  return { createdAt: Number(time), deliveryId };
}
