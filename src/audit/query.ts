// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { lastStatement, statementFor } from "../database/statement.ts";
import type { AppDatabase } from "../database/database.ts";
import { normalizeIpAddress } from "../infrastructure/network/ip-policy.ts";
import { csvCell } from "../http/order-csv.ts";
import { cursorFingerprint, decodeCursorParts, encodeCursorParts } from "../http/list-cursor.ts";
import { ACTIVITY_RETENTION_DAYS, ACTIVITY_RETENTION_MILLISECONDS, type ActivityCaptureStatus } from "./activity.ts";
import { SENSITIVE_AUDIT_FIELD } from "./context.ts";
import { createdDateRange, CreatedDateError } from "../shared/created-dates.ts";
import { ListQueryError, normalizeKeyword } from "../shared/list-query.ts";
import {
  AUDIT_ACTOR_TYPES, AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS, AUDIT_OUTCOMES, AUDIT_SOURCES,
  AUDIT_UNASSOCIATED_SITE, type AuditActorType, type AuditCaptureState, type AuditCategory,
  type AuditChange, type AuditEventDetail, type AuditEventItem, type AuditEventPage,
  type AuditFilters, type AuditJsonValue, type AuditMetadata,
  type AuditOutcome, type AuditRelatedEvent, type AuditSnapshot, type AuditSource,
} from "../shared/audit.ts";

type ReadDatabase = Pick<AppDatabase, "read">;
export const MAX_AUDIT_EXPORT_ROWS = 10_000;
const CURSOR_PREFIX = "perpay:audit:v1";
const FILTER_KEYS = ["source", "category", "action", "outcome", "actor_type", "site_id", "source_address", "created_from", "created_to", "q", "deduplicate_http"] as const;
const QUERY_KEYS = new Set<string>([...FILTER_KEYS, "limit", "cursor"]);
const actionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const siteFilterSchema = z.string().refine(value => {
  const ids = value.split(",");
  return ids.length <= 100 && ids.every(id => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id));
});
const filterSchema = z.object({
  source: z.enum(AUDIT_SOURCES).optional(), category: z.enum(AUDIT_CATEGORIES).optional(),
  action: actionSchema.optional(), outcome: z.enum(AUDIT_OUTCOMES).optional(),
  actor_type: z.enum(AUDIT_ACTOR_TYPES).optional(), site_id: siteFilterSchema.optional(),
  source_address: z.string().max(128).optional(), created_from: z.string().optional(),
  created_to: z.string().optional(), q: z.string().optional(),
  deduplicate_http: z.boolean().optional(),
}).strict();
const pageFilterSchema = filterSchema.extend({
  deduplicate_http: z.enum(["true", "false"]).transform(value => value === "true").optional(),
});
export const auditExportSchema = filterSchema.extend({ created_from: z.string(), created_to: z.string() });
interface Position { readonly occurredAt: number; readonly source: AuditSource; readonly sequence: number }
interface AuditCursor { readonly snapshot: AuditSnapshot; readonly position: Position }
export interface AuditPageQuery {
  readonly filters: AuditFilters;
  readonly limit: number;
  readonly cursor: AuditCursor | null;
}
export interface AuditExportSummary {
  readonly row_count: number;
  readonly snapshot: AuditSnapshot;
  /** Raw free-text search is deliberately excluded from the generated-export audit event. */
  readonly filters: Omit<AuditFilters, "q"> & { readonly q_fingerprint: string | null };
}
export interface AuditExportResult { readonly csv: string; readonly summary: AuditExportSummary }
export class AuditQueryError extends Error {
  readonly status: 404 | 503;
  readonly code: "audit_event_not_found" | "audit_query_unavailable";
  constructor(status: 404 | 503, code: AuditQueryError["code"], message: string) {
    super(message); this.name = "AuditQueryError"; this.status = status; this.code = code;
  }
}
function unavailable(): AuditQueryError { return new AuditQueryError(503, "audit_query_unavailable", "审计记录暂时无法读取，请稍后重试"); }
const auditTables = statementFor(`SELECT count(*) AS count FROM sqlite_schema
  WHERE type = 'table' AND name IN ('audit_events', 'audit_event_context', 'activity_events')`);
function requireAuditTables(db: DatabaseSync): void {
  const count = auditTables(db).get()?.count;
  if (Number(count) !== 3) throw unavailable();
}
function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}
function safeInteger(value: unknown): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw unavailable();
  return number;
}
function iso(value: unknown, offset = 0): string {
  const time = safeInteger(value);
  if (time > 8_640_000_000_000_000) throw unavailable();
  return new Date(time + offset).toISOString();
}
function textOrNull(value: unknown): string | null { return typeof value === "string" ? value : null; }
function isObject(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw unavailable(); }
  if (!isObject(parsed)) throw unavailable();
  return parsed;
}
function normalizeFilters(input: z.infer<typeof filterSchema>): AuditFilters {
  try { createdDateRange(input.created_from, input.created_to); } catch (error) {
    if (error instanceof CreatedDateError) throw new ListQueryError(error.message);
    throw error;
  }
  const address = input.source_address === undefined ? undefined : normalizeIpAddress(input.source_address);
  if (input.source_address !== undefined && !address) throw new ListQueryError("来源 IP 须为有效的 IPv4 或 IPv6 地址");
  const normalized = {
    ...input,
    site_id: input.site_id && [...new Set(input.site_id.split(","))].sort().join(","),
    source_address: address,
    q: normalizeKeyword(input.q ?? ""),
  };
  return Object.fromEntries(Object.entries(normalized).filter(([, item]) => item !== undefined && item !== "" && item !== false));
}
export function readAuditPageQuery(values: URLSearchParams): AuditPageQuery {
  for (const key of values.keys()) if (!QUERY_KEYS.has(key) || values.getAll(key).length !== 1) {
    throw new ListQueryError("审计筛选条件无效或重复，请重新设置");
  }
  const { limit: limitText = "20", cursor, ...raw } = Object.fromEntries(values);
  const parsed = pageFilterSchema.safeParse(raw);
  if (!parsed.success) throw new ListQueryError("审计筛选条件无效，请重新设置");
  const filters = normalizeFilters(parsed.data);
  if (!/^[1-9][0-9]{0,2}$/.test(limitText) || Number(limitText) > 100) throw new ListQueryError("审计每页条数须为 1 至 100");
  const limit = Number(limitText);
  return { filters, limit, cursor: cursor === undefined ? null : decodeCursor(cursor, filters, limit) };
}
function queryFingerprint(filters: AuditFilters, limit: number): string {
  return cursorFingerprint([FILTER_KEYS.map(key => filters[key] ?? null), limit]);
}
function encodeCursor(cursor: AuditCursor, filters: AuditFilters, limit: number): string {
  return encodeCursorParts([
    CURSOR_PREFIX, queryFingerprint(filters, limit),
    cursor.snapshot.core_sequence, cursor.snapshot.activity_sequence, cursor.snapshot.captured_at,
    cursor.position.occurredAt, cursor.position.source, cursor.position.sequence,
  ]);
}
function decodeCursor(value: string, filters: AuditFilters, limit: number): AuditCursor {
  const invalid = () => new ListQueryError("分页信息无效或不属于当前筛选，请返回第一页");
  const parts = decodeCursorParts(value, 2048, invalid);
  if (!Array.isArray(parts) || parts.length !== 8 || parts[0] !== CURSOR_PREFIX || parts[1] !== queryFingerprint(filters, limit) ||
    ![2, 3, 4, 5, 7].every(index => Number.isSafeInteger(parts[index]) && parts[index] >= 0) ||
    parts[4] > 8_640_000_000_000_000 || parts[5] > 8_640_000_000_000_000 ||
    !AUDIT_SOURCES.includes(parts[6]) || parts[7] < 1 || parts[7] > parts[parts[6] === "core" ? 2 : 3]) throw invalid();
  return { snapshot: { core_sequence: parts[2], activity_sequence: parts[3], captured_at: parts[4] },
    position: { occurredAt: parts[5], source: parts[6], sequence: parts[7] } };
}
const auditHeads = statementFor(`
  SELECT (SELECT COALESCE(MAX(sequence), 0) FROM audit_events) AS core,
         (SELECT COALESCE(MAX(sequence), 0) FROM activity_events) AS activity`);
function snapshot(db: DatabaseSync, now: number): AuditSnapshot {
  const row = auditHeads(db).get()!;
  return { core_sequence: safeInteger(row.core), activity_sequence: safeInteger(row.activity), captured_at: safeInteger(now) };
}
/** Category rules are shared by filtering, list projections and historical action metadata. */
const CORE_CATEGORY = `CASE
  WHEN e.action LIKE 'audit.%' THEN 'audit'
  WHEN e.action LIKE 'admin.%' OR e.action = 'api.authentication' THEN 'identity'
  WHEN e.action LIKE 'settings.%' OR e.action LIKE 'site.%' OR e.action LIKE 'site_defaults.%' OR e.action LIKE 'alipay_account.%' OR e.action LIKE 'api_client.%' OR e.action LIKE 'epay.%' THEN 'configuration'
  WHEN e.action LIKE 'orders.%' OR e.action LIKE 'order.%' THEN 'orders'
  WHEN e.action LIKE 'ledger.%' OR e.action LIKE 'reconciliation.%' OR e.action LIKE 'financial.%' OR e.action LIKE 'work_items.%' THEN 'reconciliation'
  WHEN e.action LIKE 'webhook.%' OR e.action LIKE 'notification.%' THEN 'notifications'
  WHEN e.action LIKE 'backup.%' OR e.action LIKE 'maintenance.%' OR e.action LIKE 'history.archive.%' OR e.action = 'system.update_requested' THEN 'maintenance'
  ELSE 'other' END`;
const ACTIVITY_CATEGORY = `CASE WHEN action LIKE 'backup.%' OR action LIKE 'maintenance.%' OR action LIKE 'history.archive.%' OR action = 'system.update_requested' THEN 'maintenance' WHEN source_type = 'HTTP' THEN 'requests' WHEN source_type = 'BACKGROUND' THEN 'background' WHEN source_type = 'MAINTENANCE' THEN 'maintenance' ELSE 'other' END`;
const CORE_ACTION = `CASE
  WHEN e.action = 'work_items.ignore_all'
   AND (
     json_extract(e.details_json, '$.ignore_scope') = 'single'
     OR (json_extract(e.details_json, '$.ignore_scope') = 'selected'
         AND json_extract(e.details_json, '$.selected_count') = 1)
   ) THEN 'work_items.ignore'
  WHEN e.action = 'work_items.ignore_all'
   AND json_extract(e.details_json, '$.ignore_scope') = 'selected' THEN 'work_items.ignore_selected'
  ELSE e.action END`;
function coreProjection(includeEvidence: boolean, boundActivitySequence: boolean): string {
  const activityBound = boundActivitySequence ? " AND a2.sequence <= ?" : "";
  return `SELECT 'core' AS source, e.sequence, e.event_id, e.occurred_at, e.occurred_at AS first_occurred_at, e.occurred_at AS last_occurred_at,
    ${CORE_CATEGORY} AS category, ${CORE_ACTION} AS action, e.outcome, e.actor_type, e.actor_id, e.subject_type, e.subject_id,
    e.request_id, c.activity_id, COALESCE(c.site_id, CASE WHEN e.subject_type = 'website' AND e.subject_id != 'defaults' THEN e.subject_id END) AS site_id,
    c.site_name, c.source_address, c.user_agent, CASE WHEN c.event_id IS NOT NULL THEN 1 ELSE 0 END AS context_recorded,
    'CORE' AS source_type, 1 AS event_count, 0 AS is_aggregate, a.duration_ms AS duration_ms,
    a.http_method AS http_method, a.route AS route, a.http_status AS http_status${includeEvidence ? ", e.details_json, c.context_json, c.context_fingerprint, '[]' AS core_event_ids_json" : ", '[]' AS core_event_ids_json"}
    FROM audit_events e
    LEFT JOIN audit_event_context c ON c.event_id = e.event_id
    LEFT JOIN activity_events a ON a.sequence = (
      SELECT a2.sequence FROM activity_events a2
      WHERE a2.activity_id = c.activity_id
        AND a2.source_type = 'HTTP'
        AND a2.action = 'http.request'
        AND a2.occurred_at >= ?${activityBound}
      ORDER BY a2.sequence DESC LIMIT 1
    )`;
}
function activityProjection(includeEvidence: boolean): string {
  return `SELECT 'activity' AS source, sequence, event_id, occurred_at, COALESCE(first_occurred_at, occurred_at) AS first_occurred_at, last_occurred_at,
    ${ACTIVITY_CATEGORY} AS category, action, outcome, actor_type, actor_id, subject_type, subject_id,
    request_id, activity_id, site_id, site_name, source_address, user_agent, 1 AS context_recorded,
    source_type, event_count, is_aggregate, duration_ms, http_method, route, http_status${includeEvidence ? ", details_json, NULL AS context_json, NULL AS context_fingerprint, core_event_ids_json" : ", core_event_ids_json"}
    FROM activity_events`;
}
type AuditRow = Record<string, unknown>;
function buildFilterConditions(filters: AuditFilters): { conditions: string[]; parameters: SQLInputValue[] } {
  const conditions: string[] = [];
  const parameters: SQLInputValue[] = [];
  for (const key of ["category", "action", "outcome", "actor_type", "source_address"] as const) {
    if (filters[key] !== undefined) { conditions.push(`${key} = ?`); parameters.push(filters[key]!); }
  }
  if (filters.site_id !== undefined) {
    const parts = filters.site_id.split(",");
    const concrete = parts.filter(id => id !== AUDIT_UNASSOCIATED_SITE);
    const sites: string[] = [];
    if (parts.includes(AUDIT_UNASSOCIATED_SITE)) sites.push("site_id IS NULL");
    if (concrete.length) {
      sites.push(`site_id IN (${concrete.map(() => "?").join(", ")})`);
      parameters.push(...concrete);
    }
    conditions.push(`(${sites.join(" OR ")})`);
  }
  const dates = createdDateRange(filters.created_from, filters.created_to);
  if (dates) { conditions.push("occurred_at >= ? AND occurred_at < ?"); parameters.push(dates.start, dates.end); }
  if (filters.q) {
    const search = "%" + filters.q.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_") + "%";
    const columns = ["event_id", "action", "actor_id", "subject_id", "request_id", "activity_id", "site_id", "site_name", "source_address", "route"];
    conditions.push("(" + columns.map(column => `${column} LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
    parameters.push(...columns.map(() => search));
  }
  return { conditions, parameters };
}

const pageQuery = lastStatement();
const exportQuery = lastStatement();
function selectRows(db: DatabaseSync, filters: AuditFilters, boundary: AuditSnapshot, position: Position | null, limit: number, evidence: boolean, now: number): AuditRow[] {
  const { conditions, parameters } = buildFilterConditions(filters);
  // Snapshot filters also decide whether an HTTP activity has a visible core
  // counterpart. Page boundaries must not hide one of those counterparts.
  const cutoff = Math.max(0, Math.max(now, boundary.captured_at) - ACTIVITY_RETENTION_MILLISECONDS);
  const sources: readonly AuditSource[] = filters.source ? [filters.source] : AUDIT_SOURCES;
  const bindings: SQLInputValue[] = [];
  const matches = sources.map(source => {
    const core = source === "core";
    const projection = core ? coreProjection(evidence, true) : activityProjection(evidence);
    const where = ["sequence <= ?", ...conditions];
    if (core) bindings.push(cutoff, boundary.activity_sequence);
    bindings.push(boundary[`${source}_sequence`], ...parameters);
    if (!core) {
      where.push("occurred_at >= ?");
      bindings.push(cutoff);
      if (filters.deduplicate_http && !filters.source && filters.category !== "requests" &&
          filters.category !== "background" && filters.action !== "http.request") {
        // Drive the lookup from the linked IDs even when actor or outcome has its own index.
        where.push(`NOT (rows.source_type = 'HTTP' AND rows.action = 'http.request' AND rows.core_event_ids_json != '[]'
          AND EXISTS (SELECT 1 FROM json_each(rows.core_event_ids_json) AS link
            CROSS JOIN core_matches AS ce WHERE ce.event_id = link.value))`);
      }
    }
    return `${source}_rows AS NOT MATERIALIZED (${projection}),
      ${source}_matches AS NOT MATERIALIZED (SELECT * FROM ${source}_rows AS rows WHERE ${where.join(" AND ")})`;
  });

  const statement = evidence ? exportQuery : pageQuery;
  if (evidence && sources.reduce((n, source) => n + boundary[`${source}_sequence`], 0) >= limit) {
    // Count only matching IDs, in the same SQLite snapshot. On overflow, one
    // row carrying the count is enough to reject the whole export.
    const keys = sources.map(source => `SELECT source, sequence FROM ${source}_matches`).join(" UNION ALL ");
    const expand = sources.map(source => `
      SELECT r.*, k.total FROM picked k CROSS JOIN ${source}_rows r
      WHERE k.source = '${source}' AND k.sequence = r.sequence`);
    return statement(db, `WITH ${matches.join(", ")},
      keys AS MATERIALIZED (${keys} LIMIT ?),
      size AS (SELECT count(*) AS total FROM keys),
      picked AS (
        SELECT * FROM keys CROSS JOIN size
        LIMIT (SELECT CASE WHEN total = ? THEN 1 ELSE -1 END FROM size)
      )
      ${expand.join(" UNION ALL ")}
      ORDER BY occurred_at DESC, source DESC, sequence DESC`)
      .all(...bindings, limit, limit) as AuditRow[];
  }
  const pages = sources.map(source => {
    let seek = "";
    if (position) {
      bindings.push(position.occurredAt);
      if (source === position.source) {
        seek = "WHERE (occurred_at, sequence) < (?, ?)";
        bindings.push(position.sequence);
      } else {
        seek = source < position.source ? "WHERE occurred_at <= ?" : "WHERE occurred_at < ?";
      }
    }
    bindings.push(limit);
    return `SELECT * FROM (SELECT * FROM ${source}_matches ${seek} ORDER BY occurred_at DESC, sequence DESC LIMIT ?)`;
  });
  return statement(db, `WITH ${matches.join(", ")}
    ${pages.join(" UNION ALL ")}
    ORDER BY occurred_at DESC, source DESC, sequence DESC LIMIT ?`).all(...bindings, limit) as AuditRow[];
}
function item(row: AuditRow, formatInterval = iso): AuditEventItem {
  return {
    source: row.source as AuditSource, event_id: String(row.event_id), sequence: safeInteger(row.sequence),
    occurred_at: iso(row.occurred_at), first_occurred_at: formatInterval(row.first_occurred_at), last_occurred_at: formatInterval(row.last_occurred_at), category: row.category as AuditCategory,
    action: String(row.action), outcome: row.outcome as AuditOutcome, actor_type: row.actor_type as AuditActorType,
    actor_id: textOrNull(row.actor_id), subject_type: textOrNull(row.subject_type), subject_id: textOrNull(row.subject_id),
    request_id: textOrNull(row.request_id), activity_id: textOrNull(row.activity_id), site_id: textOrNull(row.site_id),
    site_name: textOrNull(row.site_name), source_address: textOrNull(row.source_address), user_agent: textOrNull(row.user_agent),
    context_recorded: Number(row.context_recorded) === 1, source_type: row.source_type as AuditEventItem["source_type"],
    event_count: safeInteger(row.event_count), is_aggregate: Number(row.is_aggregate) === 1,
    duration_ms: row.duration_ms === null ? null : safeInteger(row.duration_ms), http_method: textOrNull(row.http_method),
    route: textOrNull(row.route), http_status: row.http_status === null ? null : safeInteger(row.http_status),
  };
}
export function queryAuditEvents(database: ReadDatabase, query: AuditPageQuery, now = Date.now()): AuditEventPage {
  return database.read(db => {
    requireAuditTables(db);
    const boundary = query.cursor?.snapshot ?? snapshot(db, now);
    const rows = selectRows(db, query.filters, boundary, query.cursor?.position ?? null, query.limit + 1, false, now);
    const selected = rows.slice(0, query.limit);
    const last = selected.at(-1);
    return { data: selected.map(row => item(row)), page: { snapshot_at: iso(boundary.captured_at), next_cursor: rows.length > query.limit && last ? encodeCursor({ snapshot: boundary,
      position: { occurredAt: safeInteger(last.occurred_at), source: last.source as AuditSource, sequence: safeInteger(last.sequence) } }, query.filters, query.limit) : null } };
  });
}
const SAFE_DETAIL_KEYS = new Set([
  "reason", "error_code", "stage", "status", "generation", "session_generation", "revision", "settings_revision", "payment_revision", "payment_revision_changed",
  "key_version", "version", "purpose", "field", "enabled", "cidrs", "name", "system_name", "checkout_show_brand", "checkout_show_product_name", "checkout_not_found_detail", "dashboard_chart_type", "dashboard_sections", "dashboard_work_items_layout", "summary_cards", "trend", "site_overview", "work_items", "recent_orders", "checkout_desktop_layout", "checkout_brand_accent", "checkout_locale", "checkout_show_locale_toggle", "checkout_auto_return_seconds", "checkout_help_url", "checkout_help_label", "checkout_show_merchant_order_no", "checkout_show_countdown", "checkout_show_amount_adjustment", "checkout_show_qr_tools", "checkout_show_alipay_launch", "checkout_show_theme_toggle", "checkout_show_payment_instructions", "checkout_show_expired_detail", "checkout_show_disputed_detail", "checkout_show_closed_detail", "checkout_payment_instructions", "checkout_adjustment_hint", "checkout_notice", "checkout_confirmed_detail", "checkout_expired_detail", "checkout_disputed_detail", "checkout_closed_detail",
  "target_version", "previous_version", "create_backup", "kind", "before", "archive_id", "sha256", "size_bytes", "order_count", "ledger_count", "safety_backup_name", "requires_login", "scan_request_id", "connected",
  "operation_id", "financial_operation_id", "reverses_operation_id", "order_id", "order_version", "ledger_entry_id", "payment_match_id", "candidate_id", "conflict_id", "conflict_operation_id", "delivery_id", "redelivery_id", "event_id", "external_event_id", "account_id", "alipay_account_id", "client_id", "api_client_id", "api_client_ids", "site_id", "site_name", "change_id",
  "ignore_scope", "type", "resource_id", "ignored_count", "selected_count", "restored",
  "request_fingerprint", "result_fingerprint", "membership_fingerprint", "q_fingerprint", "row_count", "snapshot", "filters", "source", "category", "action", "outcome", "actor_type", "source_address", "created_from", "created_to", "deduplicate_http", "core_sequence", "activity_sequence", "captured_at",
  "revoked_sessions", "revoked_count", "session_id", "current_session_revoked", "conflict_type", "resolution_action", "terminal_status", "suppressed_since_previous",
  "requested_amount_cents", "payable_amount_cents", "received_amount_cents", "amount_cents", "currency", "payment_status", "checkout_status", "operation_type", "replayed",
  "scan_mode", "scan_interval_milliseconds", "provider_account_key", "ingest_run_id", "pages", "created_entries", "duplicate_entries", "isolated_details", "conflicts", "consecutive_failures",
  "processed_entries", "processed_orders", "auto_settled", "failures", "continuation_pending", "processed", "acknowledged", "failed", "pending", "dead_letters",
  "attempt_number", "delivery_outcome",
  "delivery_count", "accepted_count", "queued_count", "skipped_count", "created_count", "replayed_count",
  "backup_name", "backup_size_bytes", "backup_sha256", "instance_id", "schema_version", "duration_ms", "count", "retained_count", "deleted_count", "deleted_backups", "recovered_temporary_files",
  "quarantine_name", "quarantine_sha256", "quarantine_size_bytes", "quarantined_database_name", "restore_completed",
  "database_bytes_before", "database_bytes_after", "reclaimed_bytes",
  "lock_kind", "lock_fingerprint", "lock_created_at", "lock_readable", "force_abandon_lease", "finalize_interrupted_restore",
  "command", "exit_code", "rebuild_state", "quarantine_unreadable", "force_unreadable_lock",
  "source_id", "source_sequence", "gap_count", "missing_events", "after_sequence", "through_sequence", "pruned_through_at", "signal",
]);
function safeJsonValue(value: unknown, depth = 0): AuditJsonValue | undefined {
  if (depth > 8) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) return value.map(entry => safeJsonValue(entry, depth + 1) ?? null);
  if (!isObject(value)) return undefined;
  const output: Record<string, AuditJsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_AUDIT_FIELD.test(key) || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const safe = safeJsonValue(entry, depth + 1);
    if (safe !== undefined) output[key] = safe;
  }
  return output;
}
/** Old metadata was never a public schema. Expose a bounded, explicit projection. */
function safeDetails(raw: unknown): Readonly<Record<string, AuditJsonValue>> {
  const value = jsonObject(raw);
  const output: Record<string, AuditJsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!SAFE_DETAIL_KEYS.has(key) || (SENSITIVE_AUDIT_FIELD.test(key) && key !== "field")) continue;
    if (isObject(entry)) {
      const projected: Record<string, AuditJsonValue> = {};
      for (const [nestedKey, nestedValue] of Object.entries(entry)) if (SAFE_DETAIL_KEYS.has(nestedKey) && !SENSITIVE_AUDIT_FIELD.test(nestedKey)) {
        const safe = safeJsonValue(nestedValue);
        if (safe !== undefined) projected[nestedKey] = safe;
      }
      output[key] = projected;
    } else {
      const safe = safeJsonValue(entry);
      if (safe !== undefined) output[key] = safe;
    }
  }
  return output;
}
function changes(raw: unknown): readonly AuditChange[] {
  if (raw === null || raw === undefined) return [];
  const context = jsonObject(raw);
  if (context.version !== 1 || !Array.isArray(context.changes)) throw unavailable();
  const result: AuditChange[] = [];
  for (const change of context.changes) {
    if (!isObject(change) || typeof change.field !== "string" || !["value", "redacted_change"].includes(String(change.kind))) throw unavailable();
    const redacted = change.kind === "redacted_change" || SENSITIVE_AUDIT_FIELD.test(change.field);
    const before = redacted ? undefined : safeJsonValue(change.before);
    const after = redacted ? undefined : safeJsonValue(change.after);
    result.push({ field: change.field, kind: redacted ? "redacted_change" : "value",
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
      ...(typeof change.configured_before === "boolean" ? { configured_before: change.configured_before } : {}),
      ...(typeof change.configured_after === "boolean" ? { configured_after: change.configured_after } : {}) });
  }
  return result;
}
function relatedProjection(row: AuditRow): AuditRelatedEvent {
  return { source: row.source as AuditSource, event_id: String(row.event_id), action: String(row.action),
    occurred_at: iso(row.occurred_at), outcome: row.outcome as AuditOutcome };
}
const coreDetail = statementFor(`${coreProjection(true, false)} WHERE e.event_id = ?`);
const activityDetail = statementFor(`${activityProjection(true)} WHERE event_id = ? AND occurred_at >= ?`);
const relatedEvents = statementFor(`
  SELECT 'core' AS source, e.event_id, ${CORE_ACTION} AS action, e.occurred_at, e.outcome
    FROM audit_events e WHERE e.event_id IN (
      SELECT event_id FROM audit_event_context WHERE activity_id = ?
      UNION ALL SELECT value FROM json_each(?))
  UNION ALL
  SELECT 'activity', event_id, action, occurred_at, outcome FROM activity_events
   WHERE activity_id = ? AND occurred_at >= ?`);

export function queryAuditEvent(database: ReadDatabase, source: string, eventId: string, now = Date.now()): AuditEventDetail {
  const missing = () => new AuditQueryError(404, "audit_event_not_found", "审计记录不存在，或活动记录已按保留期限清理");
  if (!AUDIT_SOURCES.includes(source as AuditSource) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(eventId)) throw missing();
  return database.read(db => {
    requireAuditTables(db);
    const activityCutoff = Math.max(0, now - ACTIVITY_RETENTION_MILLISECONDS);
    const row = (source === "core"
      ? coreDetail(db).get(activityCutoff, eventId)
      : activityDetail(db).get(eventId, activityCutoff)) as AuditRow | undefined;
    if (!row) throw missing();
    const activityId = textOrNull(row.activity_id);
    // An activity can link to the same core event by activity ID and by explicit ID.
    // An IN subquery returns each event once while keeping the lookup on the event key.
    let explicit = "[]";
    if (source === "activity") {
      let ids: unknown;
      try { ids = JSON.parse(String(row.core_event_ids_json)); } catch { throw unavailable(); }
      if (!Array.isArray(ids) || ids.length > 10_000 || ids.some(id => typeof id !== "string" || id.length > 128)) throw unavailable();
      const unique = new Set(ids);
      explicit = unique.size === ids.length ? String(row.core_event_ids_json) : JSON.stringify([...unique]);
    }
    const links = !activityId && source === "core"
      ? []
      : relatedEvents(db).all(activityId || null, explicit, activityId || null, activityCutoff);
    const related = links.filter(entry => entry.source !== source || entry.event_id !== eventId).map(relatedProjection);
    related.sort((left, right) => right.occurred_at.localeCompare(left.occurred_at) || right.source.localeCompare(left.source) || right.event_id.localeCompare(left.event_id));
    return { ...item(row), details: safeDetails(row.details_json), changes: changes(row.context_json),
      context_fingerprint: textOrNull(row.context_fingerprint),
      related_events: related, related_activity_available: activityId === null ? null : source === "activity" || related.some(entry => entry.source === "activity") };
  });
}
export interface RawAuditCaptureState extends Omit<ActivityCaptureStatus, "lastDroppedAt" | "retentionDays"> {
  readonly lastDroppedAt?: number | null;
}
export function projectAuditCaptureState(value: RawAuditCaptureState | null | undefined): AuditCaptureState {
  if (!value) return { state: "unavailable", buffered_events: 0, dropped_events: 0, write_failures: 0,
    last_dropped_at: null, last_flush_at: null, last_error_code: null };
  return { state: value.state, buffered_events: safeInteger(value.bufferedEvents), dropped_events: safeInteger(value.droppedEvents), write_failures: safeInteger(value.writeFailures),
    last_dropped_at: value.lastDroppedAt == null ? null : iso(value.lastDroppedAt),
    last_flush_at: value.lastFlushAt === null ? null : iso(value.lastFlushAt), last_error_code: value.lastErrorCode };
}
interface MetadataFact {
  readonly sequence: number; readonly eventId: string; readonly occurredAt: number;
  readonly action: string; readonly category: AuditCategory;
  readonly siteId: string | null; readonly siteName: string | null;
}
interface MetadataSource {
  readonly sequence: number; readonly headEventId: string | null;
  readonly actions: Map<string, MetadataFact>; readonly sites: Map<string, MetadataFact>;
}
interface MetadataCatalog {
  readonly dataVersion: number; readonly schemaVersion: number; readonly cutoff: number;
  readonly core: MetadataSource; readonly activity: MetadataSource;
}
// The connection owns its catalog: closing/replacing it cannot retain an old
// instance's historical choices or keep a global collection of databases alive.
const metadataCatalogs = new WeakMap<DatabaseSync, MetadataCatalog>();
function metadataFact(row: AuditRow): MetadataFact {
  return { sequence: safeInteger(row.sequence), eventId: String(row.event_id), occurredAt: safeInteger(row.occurred_at),
    action: String(row.action), category: row.category as AuditCategory, siteId: textOrNull(row.site_id), siteName: textOrNull(row.site_name) };
}
function laterFact(left: MetadataFact, right: MetadataFact): boolean {
  return left.occurredAt > right.occurredAt || (left.occurredAt === right.occurredAt && left.sequence > right.sequence);
}
function rememberFact(map: Map<string, MetadataFact>, key: string, fact: MetadataFact): void {
  const previous = map.get(key);
  if (!previous || laterFact(fact, previous)) map.set(key, fact);
}
function metadataProjection(source: AuditSource): string {
  return source === "core"
    ? `SELECT e.sequence, e.event_id, e.occurred_at, ${CORE_ACTION} AS action, ${CORE_CATEGORY} AS category,
        COALESCE(c.site_id, CASE WHEN e.subject_type = 'website' AND e.subject_id != 'defaults' THEN e.subject_id END) AS site_id, c.site_name
        FROM audit_events e LEFT JOIN audit_event_context c USING(event_id)`
    : `SELECT sequence, event_id, occurred_at, action, ${ACTIVITY_CATEGORY} AS category, site_id, site_name FROM activity_events`;
}
function activityWitnessesPresent(db: DatabaseSync, state: MetadataSource): boolean {
  // Normal minute-counter updates do not change metadata. Verify just the
  // representative events so local retention/deletions cannot leave ghost
  // choices, without counting or rescanning the retained activity table.
  const facts = new Map([...state.actions.values(), ...state.sites.values()].map(fact => [fact.sequence, fact]));
  const sequences = [...facts.keys()];
  for (let offset = 0; offset < sequences.length; offset += 500) {
    const chunk = sequences.slice(offset, offset + 500);
    const rows = db.prepare(`${metadataProjection("activity")} WHERE sequence IN (${chunk.map(() => "?").join(",")})`).all(...chunk);
    if (rows.length !== chunk.length) return false;
    for (const row of rows) if (JSON.stringify(metadataFact(row)) !== JSON.stringify(facts.get(safeInteger(row.sequence)))) return false;
  }
  return true;
}
function readMetadataSource(db: DatabaseSync, source: AuditSource, cutoff: number, previous?: MetadataSource): MetadataSource {
  const table = source === "core" ? "audit_events" : "activity_events";
  const head = db.prepare(`SELECT sequence, event_id FROM ${table} ORDER BY sequence DESC LIMIT 1`).get();
  const sequence = head ? safeInteger(head.sequence) : 0, headEventId = head ? String(head.event_id) : null;
  let saved = previous;
  if (saved && (sequence < saved.sequence || (sequence === saved.sequence && headEventId !== saved.headEventId))) saved = undefined;
  if (saved && sequence > saved.sequence && saved.sequence > 0 &&
    db.prepare(`SELECT event_id FROM ${table} WHERE sequence = ?`).get(saved.sequence)?.event_id !== saved.headEventId) saved = undefined;
  if (saved && source === "activity") {
    saved = { ...saved,
      actions: new Map([...saved.actions].filter(([, fact]) => fact.occurredAt >= cutoff)),
      sites: new Map([...saved.sites].filter(([, fact]) => fact.occurredAt >= cutoff)) };
    if (!activityWitnessesPresent(db, saved)) saved = undefined;
  }
  const actions = new Map(saved?.actions), sites = new Map(saved?.sites);
  if (!saved || sequence > saved.sequence) {
    const minimum = saved?.sequence ?? 0;
    const where = "sequence > ? AND sequence <= ?" + (source === "activity" ? " AND occurred_at >= ?" : "");
    const values = source === "activity" ? [minimum, sequence, cutoff] : [minimum, sequence];
    const projection = metadataProjection(source);
    // A cold connection builds the historical catalog once. All subsequent
    // appends are read by sequence, including delayed events with old timestamps.
    // SQLite's single MAX selects a representative row at that latest time.
    for (const row of db.prepare(`SELECT *, MAX(occurred_at) AS occurred_at FROM (${projection}) WHERE ${where} GROUP BY action, category`).all(...values)) {
      const fact = metadataFact(row);
      rememberFact(actions, JSON.stringify([fact.category, fact.action]), fact);
    }
    // On a cold activity catalog, enumerate the small site-key index and seek
    // each site's latest retained event. Sorting every activity row by site
    // would otherwise dominate the first metadata request on busy instances.
    const siteRows = source === "activity" && !saved
      ? db.prepare(`${projection} WHERE sequence IN (
          SELECT (SELECT sequence FROM activity_events recent WHERE recent.site_id = keys.site_id
            AND occurred_at >= ? AND sequence <= ? ORDER BY occurred_at DESC, sequence DESC LIMIT 1)
          FROM (SELECT DISTINCT site_id FROM activity_events WHERE site_id IS NOT NULL) keys
        )`).all(cutoff, sequence)
      : db.prepare(`SELECT * FROM (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY occurred_at DESC, sequence DESC) AS site_rank
          FROM (${projection}) WHERE ${where} AND site_id IS NOT NULL
        ) WHERE site_rank = 1`).all(...values);
    for (const row of siteRows) {
      const fact = metadataFact(row);
      rememberFact(sites, fact.siteId!, fact);
    }
  }
  return { sequence, headEventId, actions, sites };
}
export function queryAuditMetadata(database: ReadDatabase, capture?: AuditCaptureState, now = Date.now()): AuditMetadata {
  return database.read(db => {
    requireAuditTables(db);
    const cutoff = Math.max(0, now - ACTIVITY_RETENTION_MILLISECONDS);
    const dataVersion = Number(db.prepare("PRAGMA data_version").get()!.data_version);
    const schemaVersion = Number(db.prepare("PRAGMA schema_version").get()!.schema_version);
    // Never publish uncommitted facts. An external writer/schema replacement or
    // backwards clock movement invalidates the catalog before its next use.
    const cached = db.isTransaction ? undefined : metadataCatalogs.get(db);
    const previous = cached?.dataVersion === dataVersion && cached.schemaVersion === schemaVersion && cached.cutoff <= cutoff ? cached : undefined;
    const core = readMetadataSource(db, "core", cutoff, previous?.core);
    const activity = readMetadataSource(db, "activity", cutoff, previous?.activity);
    if (!db.isTransaction) metadataCatalogs.set(db, { dataVersion, schemaVersion, cutoff, core, activity });
    const actionFacts = new Map([...core.actions, ...activity.actions]);
    const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
    const actions = [...actionFacts.values()].map(fact => ({ action: fact.action, category: fact.category }))
      .sort((left, right) => compare(left.category, right.category) || compare(left.action, right.action));
    const siteFacts = new Map(core.sites);
    for (const [id, fact] of activity.sites) {
      const coreFact = siteFacts.get(id);
      if (!coreFact || fact.occurredAt > coreFact.occurredAt) siteFacts.set(id, fact);
    }
    const sites = new Map([...siteFacts].map(([id, fact]) => [id, { site_id: id, site_name: fact.siteName, deleted: true }]));
    if (hasTable(db, "sites")) for (const row of db.prepare("SELECT client_id, json_extract(configuration, '$.name') AS name, deleted_at FROM sites").all()) {
      sites.set(String(row.client_id), { site_id: String(row.client_id), site_name: textOrNull(row.name), deleted: row.deleted_at !== null });
    }
    return { actions, sites: [...sites.values()].sort((left, right) => (left.site_name ?? left.site_id).localeCompare(right.site_name ?? right.site_id)),
      capture: capture ?? projectAuditCaptureState(null), retention: { activity_days: ACTIVITY_RETENTION_DAYS, core: "indefinite" } };
  });
}
function csvTimestamp(value: unknown): string { return iso(value, 8 * 3_600_000).replace("T", " ").replace("Z", " +08:00"); }
export function exportAuditEvents(database: ReadDatabase, input: unknown, now = Date.now()): AuditExportResult {
  const parsed = auditExportSchema.safeParse(input);
  if (!parsed.success) throw new ListQueryError("请选择有效的审计导出范围");
  const filters = normalizeFilters(parsed.data);
  const dates = createdDateRange(filters.created_from, filters.created_to)!;
  if (dates.days > 366) throw new ListQueryError("审计导出日期跨度最多 366 天，请缩小范围");
  const result = database.read(db => {
    requireAuditTables(db);
    const boundary = snapshot(db, now);
    // One SELECT materializes a consistent SQLite read snapshot, including open minute counters.
    return { boundary, rows: selectRows(db, filters, boundary, null, MAX_AUDIT_EXPORT_ROWS + 1, true, now) };
  });
  const count = safeInteger(result.rows[0]?.total ?? result.rows.length);
  if (count > MAX_AUDIT_EXPORT_ROWS) throw new ListQueryError("导出结果超过 10,000 条，请缩小筛选范围");
  if (count !== result.rows.length) throw unavailable();
  const header = ["来源", "记录编号", "首次发生时间", "最后发生时间", "类别", "动作", "结果", "操作者类型", "操作者", "关联类型", "关联编号", "业务网站ID", "业务网站名称", "来源IP", "设备User-Agent", "请求ID", "内部活动ID", "次数", "累计耗时ms", "HTTP方法", "路由", "HTTP状态", "安全详情", "字段变化", "上下文指纹"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of result.rows) {
    const entry = item(row, csvTimestamp);
    lines.push([entry.source === "core" ? "核心审计" : "运行活动", entry.event_id, entry.first_occurred_at, entry.last_occurred_at, AUDIT_CATEGORY_LABELS[entry.category], entry.action,
      entry.outcome === "SUCCESS" ? "成功" : "失败", entry.actor_type, entry.actor_id ?? "", entry.subject_type ?? "", entry.subject_id ?? "", entry.site_id ?? "", entry.site_name ?? "",
      entry.source_address ?? "", entry.user_agent ?? "", entry.request_id ?? "", entry.activity_id ?? "", String(entry.event_count), entry.duration_ms === null ? "" : String(entry.duration_ms),
      entry.http_method ?? "", entry.route ?? "", entry.http_status === null ? "" : String(entry.http_status), JSON.stringify(safeDetails(row.details_json)), JSON.stringify(changes(row.context_json)),
      textOrNull(row.context_fingerprint) ?? ""].map(csvCell).join(","));
  }
  const { q, ...safeFilters } = filters;
  return { csv: "\uFEFF" + lines.join("\r\n") + "\r\n",
    summary: { row_count: result.rows.length, snapshot: result.boundary, filters: { ...safeFilters, q_fingerprint: q ? createHash("sha256").update(q).digest("hex") : null } } };
}
