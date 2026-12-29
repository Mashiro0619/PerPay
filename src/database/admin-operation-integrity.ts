import type { DatabaseSync } from "node:sqlite";
import { normalizeKeyword } from "../shared/list-query.ts";
import { siteClientIdSchema } from "../sites/model.ts";
import { adminFingerprint, adminOperationIdSchema } from "./admin-operation-store.ts";
import { tableExists } from "./connection.ts";
import { refundMarkRequestSchema } from "./admin-refund-mark-store.ts";
import { statementFor } from "./statement.ts";

const tables = ["admin_operation_log", "admin_work_item_operations", "admin_work_item_states", "admin_refund_mark_events", "admin_refund_marks"];
const resources: Record<string, ReturnType<typeof statementFor>> = {
  FINANCIAL_EXCEPTION: statementFor("SELECT 1 FROM financial_exceptions WHERE exception_id = ?"),
  LEDGER_CONFLICT: statementFor("SELECT 1 FROM ledger_conflicts WHERE conflict_id = ?"),
  NOTIFICATION_FAILURE: statementFor("SELECT 1 FROM webhook_deliveries WHERE delivery_id = ?"),
};
interface OperationRow {
  operation_id: string;
  action: string;
  actor_id: string;
  request_fingerprint: string;
  result_json: string;
  created_at: number | bigint;
  order_id: string | null;
  version: number | bigint | null;
  marked: number | bigint | null;
  note: string | null;
}
interface Member { kind: string; item_id: string; }
interface AuditRow {
  actor_id: string;
  action: string;
  subject_id: string;
  occurred_at: number | bigint;
  requestFingerprint: unknown;
  resultFingerprint: unknown;
  membershipFingerprint: unknown;
  duplicate: boolean;
}

/** Offline/backup checks also bind mutable projections and immutable operation results to the audit chain. */
export function countAdminOperationViolations(connection: DatabaseSync): number {
  const present = tables.filter((table) => tableExists(connection, table));
  if (present.length === 0) return 0; // Pre-schema-23 backups remain verifiable before migration.
  if (present.length !== tables.length) return 1;
  let violations = 0;
  // A duplicate invalidates its operation once. Keep the first audit for
  // subject and membership checks without retaining every duplicate.
  const audits = new Map<string, AuditRow>();
  const records = connection.prepare(`
    SELECT actor_id, action, subject_id, occurred_at, details_json
      FROM audit_events
     WHERE actor_type = 'ADMIN' AND subject_type = 'admin_operation' AND outcome = 'SUCCESS'`);
  for (const row of records.iterate()) {
    const details = JSON.parse(row.details_json as string) as Record<string, unknown> & { operation_id?: string };
    if (!details.operation_id) {
      violations++;
      continue;
    }
    const first = audits.get(details.operation_id);
    if (first) first.duplicate = true;
    else audits.set(details.operation_id, {
      actor_id: row.actor_id as string,
      action: row.action as string,
      subject_id: row.subject_id as string,
      occurred_at: row.occurred_at as number | bigint,
      requestFingerprint: details.request_fingerprint,
      resultFingerprint: details.result_fingerprint,
      membershipFingerprint: details.membership_fingerprint,
      duplicate: false,
    });
  }
  const hasRetiredArchives = Boolean(
    (tableExists(connection, "system_metadata") &&
      connection.prepare("SELECT 1 FROM system_metadata WHERE key = 'legacy_history_archived' AND value = '1'").get()) ||
    (tableExists(connection, "history_archives") &&
      connection.prepare("SELECT 1 FROM history_archives LIMIT 1").get()),
  );
  const membership = connection.prepare("SELECT kind, item_id FROM admin_work_item_operations WHERE operation_id = ? ORDER BY kind, item_id");
  const operations = connection.prepare(`
    SELECT op.*, mark.order_id, mark.version, mark.marked, mark.note
      FROM admin_operation_log AS op
      LEFT JOIN admin_refund_mark_events AS mark ON mark.operation_id = op.operation_id`);
  for (const op of operations.iterate() as Iterable<OperationRow>) {
    const result = JSON.parse(op.result_json) as Record<string, unknown>;
    const members = membership.all(op.operation_id) as unknown as Member[];
    const event = op.order_id === null ? undefined : op;
    const audit = audits.get(op.operation_id);
    audits.delete(op.operation_id);
    if (!adminOperationIdSchema.safeParse(op.operation_id).success || !audit || audit.duplicate ||
        audit.actor_id !== op.actor_id || audit.action !== op.action ||
        Number(audit.occurred_at) !== Number(op.created_at) ||
        audit.requestFingerprint !== op.request_fingerprint ||
        audit.resultFingerprint !== adminFingerprint(result)) {
      violations++;
    }
    let expected: unknown;
    let request: unknown;
    if (op.action === "work_items.ignore_all") {
      if (result.type !== "ALL" && !Object.hasOwn(resources, String(result.type))) violations += 1;
      if (event || members.some(member => result.type !== "ALL" && member.kind !== result.type) ||
          audit?.membershipFingerprint !== adminFingerprint(members)) violations++;
      const hasSite = Object.hasOwn(result, "api_client_id"), hasKeyword = Object.hasOwn(result, "q"), hasResource = Object.hasOwn(result, "resource_id"), hasItems = Object.hasOwn(result, "items");
      if (hasSite && !siteClientIdSchema.safeParse(result.api_client_id).success) violations += 1;
      if (hasKeyword && !isCanonicalKeyword(result.q)) violations += 1;
      if (hasResource && (!adminOperationIdSchema.safeParse(result.resource_id).success || result.type === "ALL" || members.some(member => member.item_id !== result.resource_id))) violations += 1;
      if (hasItems) {
        if (hasKeyword || hasResource || result.type !== "ALL" || !isCanonicalWorkItemTargets(result.items)) {
          violations += 1;
        } else {
          const allowed = new Set(result.items.map(item => `${item.type}:${item.resource_id}`));
          if (members.some(member => !allowed.has(`${member.kind}:${member.item_id}`))) violations += 1;
        }
      }
      // Preserve the writer's optional fields and insertion order; legacy records
      // omitted optional filters, and empty normalized keywords are never persisted.
      const filters = {
        ...(hasSite ? { api_client_id: result.api_client_id } : {}),
        ...(hasKeyword ? { q: result.q } : {}),
        ...(hasResource ? { resource_id: result.resource_id } : {}),
        ...(hasItems ? { items: result.items } : {}),
      };
      expected = { operation_id: op.operation_id, type: result.type, ignored_count: members.length, ...filters };
      request = { type: result.type, ...filters };
    } else if (op.action === "work_items.restore") {
      if (!Object.hasOwn(resources, String(result.type)) || !adminOperationIdSchema.safeParse(result.resource_id).success || typeof result.restored !== "boolean" || event) violations += 1;
      if (result.restored === true ? members.length !== 1 || members[0]?.kind !== result.type || members[0]?.item_id !== result.resource_id : members.length !== 0) violations += 1;
      if (!resourceExists(connection, String(result.type), String(result.resource_id))) violations += 1;
      expected = { operation_id: op.operation_id, type: result.type, resource_id: result.resource_id, restored: result.restored };
      request = { type: result.type, resource_id: result.resource_id };
    } else if (op.action === "orders.refund_mark" && event) {
      const version = Number(event.version), marked = Number(event.marked) === 1;
      const valid = refundMarkRequestSchema.safeParse({ operation_id: op.operation_id, version: version - 1, marked, ...(event.note !== null ? { note: event.note } : {}) });
      if (!valid.success || members.length > 0 || (event.note !== null && (event.note.trim() !== event.note || !event.note))) violations += 1;
      expected = { operation_id: op.operation_id, refund_mark: { marked, version, note: event.note, updated_at: new Date(Number(op.created_at)).toISOString(), updated_by: op.actor_id } };
      request = { order_id: event.order_id, version: version - 1, marked, note: event.note };
    } else { violations += 1; }
    if (audit?.subject_id !== (event?.order_id ?? op.operation_id) || JSON.stringify(result) !== JSON.stringify(expected) || op.request_fingerprint !== adminFingerprint(request)) violations += 1;
    for (const member of members) if (!resourceExists(connection, member.kind, member.item_id)) violations += 1;
  }
  if (!hasRetiredArchives) violations += audits.size;
  const count = (sql: string) => Number((connection.prepare(sql).get() as { count: number | bigint }).count);
  // Count each missing projection once, and each inconsistent state once.
  // Equal timestamps are not evidence that another operation came later.
  violations += count(`WITH history AS (
      SELECT member.kind, member.item_id, MAX(op.created_at) AS latest
        FROM admin_work_item_operations AS member
        LEFT JOIN admin_operation_log AS op ON op.operation_id = member.operation_id
       GROUP BY member.kind, member.item_id
    )
    SELECT COUNT(*) AS count FROM history
      FULL JOIN admin_work_item_states AS state
        ON state.kind = history.kind AND state.item_id = history.item_id
      LEFT JOIN admin_operation_log AS current ON current.operation_id = state.operation_id
     WHERE state.operation_id IS NULL OR (current.operation_id IS NOT NULL AND (
       state.updated_at != current.created_at OR history.latest > current.created_at OR
       current.action != CASE state.ignored WHEN 1 THEN 'work_items.ignore_all' ELSE 'work_items.restore' END
     ))`);
  violations += count(`SELECT COUNT(*) AS count FROM (SELECT event.order_id, MAX(event.version) AS latest, COUNT(*) AS revisions, current.version
    FROM admin_refund_mark_events AS event LEFT JOIN admin_refund_marks AS current ON current.order_id = event.order_id
    GROUP BY event.order_id HAVING current.version IS NULL OR current.version != MAX(event.version) OR COUNT(*) != MAX(event.version))`);
  return violations;
}
function isCanonicalKeyword(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  try { return normalizeKeyword(value) === value; } catch { return false; }
}
function isCanonicalWorkItemTargets(value: unknown): value is readonly { type: string; resource_id: string }[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 200) return false;
  let previousKey = "";
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const keys = Object.keys(item);
    if (keys.length !== 2 || keys[0] !== "type" || keys[1] !== "resource_id") return false;
    const { type, resource_id } = item as { type: unknown; resource_id: unknown };
    if (typeof type !== "string" || !Object.hasOwn(resources, type)) return false;
    if (typeof resource_id !== "string" || !adminOperationIdSchema.safeParse(resource_id).success) return false;
    const key = `${type}\0${resource_id}`;
    if (previousKey && key <= previousKey) return false;
    previousKey = key;
  }
  return true;
}
function resourceExists(connection: DatabaseSync, kind: string, id: string): boolean {
  return Object.hasOwn(resources, kind) && !!resources[kind]!(connection).get(id);
}
