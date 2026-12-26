import type { DatabaseSync } from "node:sqlite";
import { assertSiteResource } from "../sites/admin-scope.ts";
import {
  buildSiteInClause,
  normalizeSiteClientIds,
  siteClientIdListSchema,
  siteClientIdSchema,
} from "../sites/model.ts";
import {
  ListQueryError,
  normalizeKeyword,
  normalizeListQuery,
  WORK_ITEM_SORT_FIELDS,
  type WorkItemSort,
  type ListQuery,
  type ListPosition,
} from "../shared/list-query.ts";
import { searchRows } from "../database/search.ts";
import { deliverySearch, listKeyset, listSearch } from "../database/list-query.ts";
import type { AppDatabase } from "../database/database.ts";
import {
  ACTIVE_WORK_ITEMS_RUNTIME_CTES,
  activeWorkItemLivePredicate,
  ensureWorkItemsIndex,
  ensureWorkItemsSortIndex,
  warmWorkItemsIndex,
} from "../database/work-items-index.ts";
import {
  actionableNotificationFailureSql,
  endedNotificationFailureSql,
} from "../notifications/failure-state.ts";
export { warmWorkItemsIndex };
import { z } from "zod";
import {
  AdminOperationError,
  adminFingerprint,
  adminOperationIdSchema,
  adminOperationTime,
  recordAdminOperation,
  replayAdminOperation,
  type AdminOperationContext,
} from "../database/admin-operation-store.ts";

export const ADMIN_WORK_ITEM_TYPES = [
  "ALL",
  "FINANCIAL_EXCEPTION",
  "LEDGER_CONFLICT",
  "NOTIFICATION_FAILURE",
] as const;
export const ADMIN_WORK_ITEM_VISIBILITIES = ["ACTIVE", "IGNORED"] as const;
export type AdminWorkItemType = (typeof ADMIN_WORK_ITEM_TYPES)[number];
export type AdminWorkItemKind = Exclude<AdminWorkItemType, "ALL">;
export type AdminWorkItemVisibility =
  (typeof ADMIN_WORK_ITEM_VISIBILITIES)[number];
export const ignoreAllWorkItemsSchema = z
  .object({
    operation_id: adminOperationIdSchema,
    api_client_id: siteClientIdSchema.optional(),
    api_client_ids: siteClientIdListSchema.optional(),
    type: z.enum(ADMIN_WORK_ITEM_TYPES),
    q: z.string().transform(normalizeKeyword).optional(),
    resource_id: adminOperationIdSchema.optional(),
  })
  .strict()
  .refine(input => !(input.api_client_id !== undefined && input.api_client_ids !== undefined), {
    message: "不能同时指定 api_client_id 与 api_client_ids",
    path: ["api_client_ids"],
  })
  .refine(input => !input.resource_id || input.type !== "ALL", { message: "忽略单条提醒时请选择具体类型", path: ["type"] });
export const restoreWorkItemSchema = z
  .object({ operation_id: adminOperationIdSchema })
  .strict();
const kindSchema = z.enum([
  "FINANCIAL_EXCEPTION",
  "LEDGER_CONFLICT",
  "NOTIFICATION_FAILURE",
]);
export const workItemTargetSchema = z
  .object({
    type: kindSchema,
    resource_id: adminOperationIdSchema,
  })
  .strict();
export const ignoreSelectedWorkItemsSchema = z
  .object({
    operation_id: adminOperationIdSchema,
    api_client_id: siteClientIdSchema.optional(),
    api_client_ids: siteClientIdListSchema.optional(),
    items: z.array(workItemTargetSchema).min(1).max(200),
  })
  .strict()
  .refine(input => !(input.api_client_id !== undefined && input.api_client_ids !== undefined), {
    message: "不能同时指定 api_client_id 与 api_client_ids",
    path: ["api_client_ids"],
  })
  .refine(
    (input) =>
      new Set(input.items.map((item) => `${item.type}:${item.resource_id}`)).size ===
      input.items.length,
    { message: "所选提醒包含重复项", path: ["items"] },
  );
export interface AdminWorkItemCursor {
  readonly position?: ListPosition;
  readonly actionableAt: number;
  readonly kind: AdminWorkItemKind;
  readonly itemId: string;
}
interface AdminWorkItemBase {
  readonly kind: AdminWorkItemKind;
  readonly itemId: string;
  readonly providerAccountKey: string;
  readonly createdAt: number;
  readonly actionableAt: number;
  readonly orderId: string | null;
  readonly ledgerEntryId: string | null;
  readonly ignoredAt: number | null;
  readonly ignoredBy: string | null;
  readonly ended: boolean;
}
export interface AdminFinancialExceptionWorkItem extends AdminWorkItemBase {
  readonly kind: "FINANCIAL_EXCEPTION";
  readonly status: "OPEN" | "RESOLVED";
  readonly exceptionType: string;
  readonly candidateId: string | null;
}
export interface AdminLedgerConflictWorkItem extends AdminWorkItemBase {
  readonly kind: "LEDGER_CONFLICT";
  readonly status: "OPEN" | "RESOLVED" | "IGNORED";
  readonly conflictType: string;
  readonly externalEventId: string | null;
}
export interface AdminNotificationFailureWorkItem extends AdminWorkItemBase {
  readonly kind: "NOTIFICATION_FAILURE";
  readonly status:
    "PENDING" | "LEASED" | "RETRY_WAIT" | "ACKNOWLEDGED" | "DEAD_LETTER";
  readonly eventType: string;
  readonly attemptCount: number;
  readonly nextAttemptAt: number;
  readonly lastErrorCode: string | null;
  readonly deadLetteredAt: number | null;
  readonly updatedAt: number;
}
export type AdminWorkItem =
  | AdminFinancialExceptionWorkItem
  | AdminLedgerConflictWorkItem
  | AdminNotificationFailureWorkItem;
export interface AdminWorkItemPageInput {
  readonly apiClientId?: string;
  readonly apiClientIds?: readonly string[];
  readonly query?: ListQuery<WorkItemSort>;
  readonly type: AdminWorkItemType;
  readonly visibility?: AdminWorkItemVisibility;
  readonly cursor: AdminWorkItemCursor | null;
  readonly limit: number;
}
export interface AdminWorkItemPage {
  readonly items: readonly AdminWorkItem[];
  readonly nextCursor: AdminWorkItemCursor | null;
}
interface WorkItemRow {
  readonly kind: AdminWorkItemKind;
  readonly item_id: string;
  readonly provider_account_key: string;
  readonly status: string;
  readonly category: string;
  readonly order_id: string | null;
  readonly ledger_entry_id: string | null;
  readonly candidate_id: string | null;
  readonly external_event_id: string | null;
  readonly attempt_count: number | bigint | null;
  readonly next_attempt_at: number | bigint | null;
  readonly last_error_code: string | null;
  readonly dead_lettered_at: number | bigint | null;
  readonly created_at: number | bigint;
  readonly actionable_at: number | bigint;
  readonly updated_at: number | bigint | null;
  readonly ignored: number | bigint;
  readonly ignored_at: number | bigint | null;
  readonly ignored_by: string | null;
  readonly actionable: number | bigint;
  readonly ended: number | bigint;
  readonly priority: number | bigint;
  readonly sort_at: number | bigint;
}

// One projection drives tabs, home-page reminders, status counts, bulk selection and restore checks.
const targetOriginSchemaCache = new WeakMap<DatabaseSync, boolean>();

function hasTargetOriginSchema(connection: DatabaseSync): boolean {
  if (targetOriginSchemaCache.get(connection) === true) return true;
  const row = connection
    .prepare(
      `SELECT (
         EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites')
         AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name = 'allowed_origin')
         AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name = 'api_client_id')
       ) AS present`,
    )
    .get() as { present?: number | bigint } | undefined;
  const present = Number(row?.present ?? 0) === 1;
  if (present) targetOriginSchemaCache.set(connection, true);
  return present;
}

const deliveryTime = "CASE WHEN delivery.status = 'DEAD_LETTER' THEN COALESCE(delivery.dead_lettered_at, delivery.updated_at) ELSE delivery.updated_at END";

// It includes ended records so ignored history survives the underlying resolution.
export function workItemsCte(
  includeInactiveOrigin = false,
  activeOnly = false,
  ignoredOnly = false,
  deliveryKeyword = "",
  prefix?: ReturnType<typeof listKeyset>,
): string {
  // Take one globally ordered prefix. Per-kind limits can skip a match that
  // precedes another kind's results when many early rows are ineligible.
  const leading = prefix ? `leading AS MATERIALIZED (
    SELECT kind, item_id FROM (
      SELECT 'FINANCIAL_EXCEPTION' AS kind, exception_id AS item_id, created_at,
             created_at AS actionable_at, 1 AS priority FROM financial_exceptions
      UNION ALL
      SELECT 'LEDGER_CONFLICT', conflict_id, created_at, created_at, 1 FROM ledger_conflicts
      UNION ALL
      SELECT 'NOTIFICATION_FAILURE', delivery_id, created_at, ${deliveryTime},
             CASE WHEN status = 'DEAD_LETTER' THEN 1 ELSE 0 END FROM webhook_deliveries AS delivery
    ) ${prefix.where ? "WHERE " + prefix.where : ""} ORDER BY ${prefix.orderBy} LIMIT ?
  ),` : "";
  const source = (table: string, alias: string, kind: AdminWorkItemKind, id: string) =>
    prefix ? `(SELECT * FROM ${table} WHERE ${id} IN (SELECT item_id FROM leading WHERE kind = '${kind}')) AS ${alias}`
      : table + " AS " + alias;
  const notificationActionable = actionableNotificationFailureSql(includeInactiveOrigin);
  const matching = deliverySearch(deliveryKeyword, true);
  const notificationWhere = ignoredOnly
    ? "WHERE ig.kind = 'NOTIFICATION_FAILURE' AND ig.ignored = 1"
    : activeOnly
      ? "WHERE " + [matching.where, notificationActionable].filter(Boolean).join(" AND ")
      : "";
  return `
  WITH ${leading} resources AS (
    SELECT 'FINANCIAL_EXCEPTION' AS kind, exception.exception_id AS item_id,
      exception.provider_account_key, exception.status, exception.exception_type AS category,
      exception.order_id, exception.ledger_entry_id, exception.candidate_id,
      NULL AS external_event_id, NULL AS attempt_count, NULL AS next_attempt_at,
      NULL AS last_error_code, NULL AS dead_lettered_at,
      exception.created_at, exception.created_at AS actionable_at, NULL AS updated_at,
      ${activeOnly ? "1" : "CASE WHEN exception.status = 'OPEN' AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND') THEN 1 ELSE 0 END"} AS actionable,
      ${activeOnly ? "0" : "CASE WHEN exception.status = 'OPEN' AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND') THEN 0 ELSE 1 END"} AS ended
    FROM ${ignoredOnly ? "admin_work_item_states AS ig CROSS JOIN financial_exceptions AS exception ON exception.exception_id = ig.item_id WHERE ig.kind = 'FINANCIAL_EXCEPTION' AND ig.ignored = 1" : source("financial_exceptions", "exception", "FINANCIAL_EXCEPTION", "exception_id") + (activeOnly ? "\n    WHERE exception.status = 'OPEN' AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')" : "")}
    UNION ALL
    SELECT 'LEDGER_CONFLICT', conflict.conflict_id, conflict.provider_account_key,
      conflict.status, conflict.conflict_type, NULL, conflict.existing_ledger_entry_id,
      NULL, conflict.external_event_id, NULL, NULL, NULL, NULL,
      conflict.created_at, conflict.created_at, NULL,
      ${activeOnly ? "1" : "CASE WHEN conflict.status = 'OPEN' THEN 1 ELSE 0 END"},
      ${activeOnly ? "0" : "CASE WHEN conflict.status = 'OPEN' THEN 0 ELSE 1 END"}
    FROM ${ignoredOnly ? "admin_work_item_states AS ig CROSS JOIN ledger_conflicts AS conflict ON conflict.conflict_id = ig.item_id WHERE ig.kind = 'LEDGER_CONFLICT' AND ig.ignored = 1" : source("ledger_conflicts", "conflict", "LEDGER_CONFLICT", "conflict_id") + (activeOnly ? "\n    WHERE conflict.status = 'OPEN'" : "")}
    UNION ALL
    SELECT 'NOTIFICATION_FAILURE', delivery.delivery_id,
      COALESCE(account.provider_account_key, profile.provider_account_key),
      delivery.status, outbox.event_type, outbox.aggregate_id, NULL, NULL, NULL,
      delivery.attempt_count, delivery.next_attempt_at, delivery.last_error_code, delivery.dead_lettered_at,
      delivery.created_at,
      ${deliveryTime},
      delivery.updated_at,
      ${activeOnly ? "1" : `CASE WHEN ${notificationActionable} THEN 1 ELSE 0 END`},
      ${activeOnly ? "0" : `CASE WHEN ${endedNotificationFailureSql(includeInactiveOrigin)} THEN 1 ELSE 0 END`}
    FROM ${ignoredOnly ? "admin_work_item_states AS ig CROSS JOIN webhook_deliveries AS delivery ON delivery.delivery_id = ig.item_id" : source("webhook_deliveries", "delivery", "NOTIFICATION_FAILURE", "delivery_id")}
    JOIN webhook_targets AS target ON target.target_id = delivery.target_id
    JOIN outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
    JOIN payment_orders AS orders ON orders.order_id = outbox.aggregate_id
    JOIN collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
    LEFT JOIN collection_profile_provider_accounts AS account ON account.profile_id = profile.profile_id
    ${notificationWhere}
  ), work_items AS (
    SELECT resources.*, COALESCE(state.ignored, 0) AS ignored,
      CASE WHEN resources.kind != 'NOTIFICATION_FAILURE' OR resources.status = 'DEAD_LETTER' THEN 1 ELSE 0 END AS priority,
      CASE WHEN state.ignored = 1 THEN state.updated_at ELSE NULL END AS ignored_at,
      CASE WHEN state.ignored = 1 THEN operation.actor_id ELSE NULL END AS ignored_by
    FROM resources
    LEFT JOIN admin_work_item_states AS state ON state.kind = resources.kind AND state.item_id = resources.item_id
    LEFT JOIN admin_operation_log AS operation ON operation.operation_id = state.operation_id
  )`;
}

export const WORK_ITEMS_CTE = workItemsCte(false);

function workItemsCteFor(
  connection: DatabaseSync,
  activeOnly = false,
  ignoredOnly = false,
): string {
  return workItemsCte(hasTargetOriginSchema(connection), activeOnly, ignoredOnly);
}

const ACTIVE_WORK_ITEMS = "ignored = 0 AND actionable = 1";

export interface AdminWorkItemSummary {
  readonly total: number;
  readonly financial_exceptions: number;
  readonly ledger_conflicts: number;
  readonly notification_failures: number;
}

/** Same ACTIVE view as the list, optionally scoped by one or more websites, without search or pagination. */
export function adminWorkItemSummary(
  database: AppDatabase,
  clientScope: string | readonly string[] | null = null,
): AdminWorkItemSummary {
  const clientIds =
    clientScope === null
      ? []
      : typeof clientScope === "string"
        ? normalizeSiteClientIds(clientScope)
        : normalizeSiteClientIds(undefined, clientScope.length > 0 ? clientScope : undefined);
  const siteFilter = buildSiteInClause("api_client_id", clientIds);
  const indexedSiteFilter = buildSiteInClause("site_id", clientIds);
  return database.read((connection) => {
    const row = (ensureWorkItemsIndex(connection)
      ? connection.prepare(`
          ${ACTIVE_WORK_ITEMS_RUNTIME_CTES},
          grouped AS (
            SELECT site_id, kind, target_site_id, allowed_origin, target_profile_id, COUNT(*) AS n
              FROM active_work_items
             ${indexedSiteFilter ? `WHERE ${indexedSiteFilter.where}` : ""}
             GROUP BY site_id, kind, target_site_id, allowed_origin, target_profile_id
          )
          SELECT COALESCE(SUM(g.n), 0) AS total,
            COALESCE(SUM(CASE WHEN g.kind = 'FINANCIAL_EXCEPTION' THEN g.n ELSE 0 END), 0) AS financial_exceptions,
            COALESCE(SUM(CASE WHEN g.kind = 'LEDGER_CONFLICT' THEN g.n ELSE 0 END), 0) AS ledger_conflicts,
            COALESCE(SUM(CASE WHEN g.kind = 'NOTIFICATION_FAILURE' THEN g.n ELSE 0 END), 0) AS notification_failures
          FROM grouped AS g
          LEFT JOIN active_wi_site_origins AS s
            ON g.kind = 'NOTIFICATION_FAILURE' AND s.client_id = g.target_site_id
         WHERE ${activeWorkItemLivePredicate("g", "s")}
        `).get(...(indexedSiteFilter ? indexedSiteFilter.parameters : []))
      : connection.prepare(workItemsCteFor(connection, true) + `
          SELECT COUNT(*) AS total,
            COALESCE(SUM(kind = 'FINANCIAL_EXCEPTION'), 0) AS financial_exceptions,
            COALESCE(SUM(kind = 'LEDGER_CONFLICT'), 0) AS ledger_conflicts,
            COALESCE(SUM(kind = 'NOTIFICATION_FAILURE'), 0) AS notification_failures
          FROM work_items WHERE ${ACTIVE_WORK_ITEMS}
            ${siteFilter ? `AND order_id IN (SELECT order_id FROM payment_orders WHERE ${siteFilter.where})` : ""}
        `).get(...(siteFilter ? siteFilter.parameters : []))) as Record<keyof AdminWorkItemSummary, number | bigint>;
    return Object.freeze({
      total: safeInteger(row.total),
      financial_exceptions: safeInteger(row.financial_exceptions),
      ledger_conflicts: safeInteger(row.ledger_conflicts),
      notification_failures: safeInteger(row.notification_failures),
    });
  });
}

function workItemSearch(q: string) {
  const direct = listSearch(
    [
      "work_items.item_id",
      "work_items.order_id",
      "work_items.ledger_entry_id",
      "work_items.candidate_id",
      "work_items.external_event_id",
      "work_items.category",
      "work_items.last_error_code",
    ],
    q,
  );
  if (!q) return direct;
  const orders = listSearch(
    ["searched_order.merchant_order_no", "searched_order.product_name"],
    q,
  );
  const entries = listSearch(["searched_entry.external_event_id"], q);
  const deliveries = listSearch(
    ["searched_delivery.outbox_event_id", "searched_target.target_url"],
    q,
  );
  return {
    where:
      "(" +
      direct.where +
      " OR EXISTS (SELECT 1 FROM payment_orders AS searched_order WHERE searched_order.order_id = work_items.order_id AND " +
      orders.where +
      ")" +
      " OR EXISTS (SELECT 1 FROM ledger_entries AS searched_entry WHERE searched_entry.ledger_entry_id = work_items.ledger_entry_id AND " +
      entries.where +
      ")" +
      " OR EXISTS (SELECT 1 FROM webhook_deliveries AS searched_delivery JOIN webhook_targets AS searched_target ON searched_target.target_id = searched_delivery.target_id WHERE work_items.kind = 'NOTIFICATION_FAILURE' AND searched_delivery.delivery_id = work_items.item_id AND " +
      deliveries.where +
      ")" +
      ")",
    parameters: [
      ...direct.parameters,
      ...orders.parameters,
      ...entries.parameters,
      ...deliveries.parameters,
    ],
  };
}

export function adminWorkItemPage(
  database: AppDatabase,
  input: AdminWorkItemPageInput,
): AdminWorkItemPage {
  return readWorkItemPage(database, input);
}

export function searchAdminWorkItems(
  database: AppDatabase,
  input: AdminWorkItemPageInput,
  signal: AbortSignal,
): Promise<AdminWorkItemPage> {
  return readWorkItemPage(database, input, signal);
}

function readWorkItemPage(database: AppDatabase, input: AdminWorkItemPageInput): AdminWorkItemPage;
function readWorkItemPage(database: AppDatabase, input: AdminWorkItemPageInput, signal: AbortSignal): Promise<AdminWorkItemPage>;
function readWorkItemPage(
  database: AppDatabase,
  input: AdminWorkItemPageInput,
  signal?: AbortSignal,
): AdminWorkItemPage | Promise<AdminWorkItemPage> {
  validateInput(input);
  const clientIds = normalizeSiteClientIds(input.apiClientId, input.apiClientIds);
  const siteFilter = buildSiteInClause("api_client_id", clientIds);
  const visibility = input.visibility ?? "ACTIVE";
  const defaultSort = visibility === "IGNORED" ? "ignored_at" : "actionable_at";
  const query = normalizeListQuery(
    input.query,
    WORK_ITEM_SORT_FIELDS,
    defaultSort,
    "desc",
  );
  if (query.sortBy === "ignored_at" && visibility !== "IGNORED")
    throw new ListQueryError("忽略时间仅能用于已忽略视图");
  if (query.sortBy === "priority" && visibility !== "ACTIVE")
    throw new ListQueryError("优先级排序仅能用于待处理视图");
  const priority = query.sortBy === "priority";
  const sort = priority ? "actionable_at" : query.sortBy;
  const position =
    input.cursor?.position ??
    (input.cursor
      ? {
          value: input.cursor.actionableAt,
          keys: [input.cursor.kind, input.cursor.itemId],
        }
      : null);
  const seek = priority
    ? priorityKeyset(position, query.sortOrder)
    : listKeyset(sort, ["kind", "item_id"], query.sortOrder, position);
  const indexedSiteFilter = buildSiteInClause("work_items.site_id", clientIds);
  return database.read((connection) => {
    const search = workItemSearch(query.q);
    const toPage = (rows: WorkItemRow[]): AdminWorkItemPage => {
      const selected = rows.slice(0, input.limit);
      const last = selected.at(-1);
      return {
        items: Object.freeze(selected.map(mapWorkItem)),
        nextCursor:
          rows.length > input.limit && last
            ? {
                actionableAt: safeInteger(last.sort_at),
                kind: last.kind,
                itemId: last.item_id,
                ...(input.query
                  ? {
                      position: {
                        value: safeInteger(last.sort_at),
                        keys: priority
                          ? [String(safeInteger(last.priority)), last.kind, last.item_id]
                          : [last.kind, last.item_id],
                      },
                    }
                  : {}),
              }
            : null,
      };
    };
    // A separate read-only connection cannot see the writer's temporary tables.
    if (!signal && visibility === "ACTIVE" && ensureWorkItemsIndex(connection)) {
      ensureWorkItemsSortIndex(connection, query.sortBy);
      const typeClause = input.type === "ALL" ? "" : "AND work_items.kind = ?";
      const rows = connection
        .prepare(`
          ${ACTIVE_WORK_ITEMS_RUNTIME_CTES}
          SELECT work_items.*,
                 0 AS ignored,
                 NULL AS ignored_at,
                 NULL AS ignored_by,
                 1 AS actionable,
                 0 AS ended,
                 work_items.${sort} AS sort_at
            FROM active_work_items AS work_items
            LEFT JOIN active_wi_site_origins AS active_site
              ON work_items.kind = 'NOTIFICATION_FAILURE' AND active_site.client_id = work_items.target_site_id
           WHERE ${activeWorkItemLivePredicate("work_items", "active_site")}
             ${typeClause}
             ${seek.where ? "AND " + seek.where : ""}
             ${search.where ? "AND " + search.where : ""}
             ${indexedSiteFilter ? "AND " + indexedSiteFilter.where : ""}
           ORDER BY ${seek.orderBy} LIMIT ?
        `)
        .all(
          ...(input.type === "ALL" ? [] : [input.type]),
          ...seek.parameters,
          ...search.parameters,
          ...(indexedSiteFilter ? indexedSiteFilter.parameters : []),
          input.limit + 1,
        ) as unknown as WorkItemRow[];
      return toPage(rows);
    }
    const active = visibility === "ACTIVE";
    // Active notifications are filtered before the joins. Other kinds still use
    // the full work-item predicate, including ledger and candidate identifiers.
    const keyword = active && (input.type === "ALL" || input.type === "NOTIFICATION_FAILURE") ? query.q : "";
    const remainingSearch = keyword ? `(kind = 'NOTIFICATION_FAILURE' OR ${search.where})` : search.where;
    const listing = (filter: string) => `
      SELECT *, ${sort} AS sort_at FROM work_items
      WHERE (? = 'ALL' OR kind = ?) AND ${active ? ACTIVE_WORK_ITEMS : "ignored = 1"}
        ${seek.where ? "AND " + seek.where : ""}
        ${filter ? "AND " + filter : ""}
        ${siteFilter ? `AND order_id IN (SELECT order_id FROM payment_orders WHERE ${siteFilter.where})` : ""}
      ORDER BY ${seek.orderBy} LIMIT ?`;
    const scope = hasTargetOriginSchema(connection);
    const sql = workItemsCte(scope, active, !active, keyword) + listing(remainingSearch);
    const filters = [
      input.type,
      input.type,
      ...seek.parameters,
      ...search.parameters,
      ...(siteFilter ? siteFilter.parameters : []),
      input.limit + 1,
    ];
    const parameters = [...deliverySearch(keyword, true).parameters, ...filters];
    const prefix = signal && active && query.q ? {
      sql: workItemsCte(scope, true, false, "", seek) + listing(search.where),
      parameters: [...seek.parameters, Math.max(64, input.limit + 1), ...filters],
      limit: input.limit,
    } : undefined;
    return signal
      ? searchRows<WorkItemRow>(connection, sql, parameters, signal, prefix).then(toPage)
      : toPage(connection.prepare(sql).all(...parameters) as unknown as WorkItemRow[]);
  });
}

function priorityKeyset(position: ListPosition | null, order: "asc" | "desc") {
  const direction = order === "asc" ? "ASC" : "DESC";
  const orderBy = ["priority", "actionable_at", "kind", "item_id"]
    .map((column) => column + " " + direction).join(", ");
  if (!position) return { orderBy, where: "", parameters: [] as Array<string | number> };
  const [priority, kind, itemId] = position.keys;
  if (
    position.keys.length !== 3 || (priority !== "0" && priority !== "1") ||
    typeof position.value !== "number" || !Number.isSafeInteger(position.value) || position.value < 0 ||
    !kindSchema.safeParse(kind).success || !adminOperationIdSchema.safeParse(itemId).success
  ) throw new ListQueryError("分页游标无效");
  return {
    orderBy,
    where: "(priority, actionable_at, kind, item_id) " + (order === "asc" ? ">" : "<") + " (?, ?, ?, ?)",
    parameters: [Number(priority), position.value, kind!, itemId!],
  };
}

/** Read reminder visibility in one query without changing the underlying resource state. */
export function adminIgnoredWorkItemIds(
  database: AppDatabase,
  kind: AdminWorkItemKind,
  ids: readonly string[],
): ReadonlySet<string> {
  if (ids.length === 0) return new Set();
  return database.read(
    (connection) =>
      new Set(
        (
          connection
            .prepare(
              "SELECT item_id FROM admin_work_item_states WHERE kind = ? AND ignored = 1 AND item_id IN (SELECT value FROM json_each(?))",
            )
            .all(kind, JSON.stringify(ids)) as Array<{ item_id: string }>
        ).map((row) => row.item_id),
      ),
  );
}

/** Read non-ended ignored reminder IDs using the shared work-item projection. */
export function adminActiveIgnoredWorkItemIds(
  database: AppDatabase,
  kind: AdminWorkItemKind,
  ids: readonly string[],
): ReadonlySet<string> {
  if (ids.length === 0) return new Set();
  return database.read(
    (connection) =>
      new Set(
        (
          connection
            .prepare(
              workItemsCteFor(connection) +
                "SELECT item_id FROM work_items WHERE kind = ? AND ignored = 1 AND ended = 0 AND item_id IN (SELECT value FROM json_each(?))",
            )
            .all(kind, JSON.stringify(ids)) as Array<{ item_id: string }>
        ).map((row) => row.item_id),
      ),
  );
}

type WorkItemTarget = z.infer<typeof workItemTargetSchema>;
type WorkItemMember = Pick<WorkItemRow, "kind" | "item_id">;
type WorkItemState = Pick<WorkItemRow, "order_id" | "ignored" | "ended" | "actionable"> & {
  readonly site_id: string | null;
};

function hasSites(connection: DatabaseSync) {
  return !!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites'").get();
}

function assertScopedKind(kind: AdminWorkItemKind) {
  if (kind === "LEDGER_CONFLICT") {
    throw new AdminOperationError(404, "work_item_not_found", "账本冲突请到「待处理（全部网站）」处理");
  }
}

function assertSiteTarget(
  connection: DatabaseSync,
  clientId: string,
  target: WorkItemTarget,
  sites: boolean,
) {
  assertScopedKind(target.type);
  if (sites) {
    assertSiteResource(connection, clientId, target.type === "NOTIFICATION_FAILURE" ? "delivery" : "exception", target.resource_id);
    return;
  }
  const row = connection.prepare(workItemsCteFor(connection) + `
    SELECT 1 FROM work_items w JOIN payment_orders o ON o.order_id = w.order_id
     WHERE w.kind = ? AND w.item_id = ? AND o.api_client_id = ?`,
  ).get(target.type, target.resource_id, clientId);
  if (!row) throw new AdminOperationError(404, "order_not_found", "当前网站下不存在该记录");
}

// A site path must authorize every item before replay. A global filter applies only to a new selection.
function assertSiteTargets(connection: DatabaseSync, clientId: string, targets: readonly WorkItemTarget[]) {
  const sites = hasSites(connection);
  for (const target of targets) assertSiteTarget(connection, clientId, target, sites);
}

function mutableWorkItems(
  connection: DatabaseSync,
  targets: readonly WorkItemTarget[],
  filters: readonly string[],
  action: "ignore" | "restore",
) {
  const sites = hasSites(connection);
  const lookup = connection.prepare(workItemsCteFor(connection) + `
    SELECT order_id, ignored, ended, actionable,
           ${sites ? "(SELECT api_client_id FROM payment_orders o WHERE o.order_id = w.order_id)" : "NULL"} AS site_id
      FROM work_items w WHERE kind = ? AND item_id = ?`);
  return targets.map(target => {
    if (filters.length === 1) assertSiteTarget(connection, filters[0]!, target, sites);
    if (filters.length > 1) assertScopedKind(target.type);
    const row = lookup.get(target.type, target.resource_id) as WorkItemState | undefined;
    if (filters.length > 1 && (!row?.site_id || !filters.includes(row.site_id))) {
      throw new AdminOperationError(404, "order_not_found", "所选网站筛选范围内不存在该记录");
    }
    if (!row) throw new AdminOperationError(404, "work_item_not_found", "提醒对应的记录不存在");
    if (Number(row.ended) === 1) {
      throw new AdminOperationError(409, "work_item_ended",
        action === "ignore" ? "提醒已结束，无需忽略" : "提醒已结束，无需恢复提醒");
    }
    if (Number(row.ignored) === 0 && Number(row.actionable) === 0) {
      throw new AdminOperationError(404, "work_item_not_found",
        action === "ignore" ? "该记录当前没有可忽略的待处理提醒" : "该记录当前没有可恢复的提醒");
    }
    return { ...row, kind: target.type, item_id: target.resource_id };
  });
}

function siteScopeFields(siteIds: readonly string[]) {
  if (siteIds.length === 1) return { api_client_id: siteIds[0]! };
  return siteIds.length > 1 ? { api_client_ids: siteIds } : {};
}

function recordIgnored(
  connection: DatabaseSync,
  context: AdminOperationContext,
  fingerprint: string,
  result: IgnoreAllResult | IgnoreSelectedResult,
  members: readonly WorkItemMember[],
  auditSiteId: string | null,
  auditDetails: Readonly<Record<string, unknown>>,
) {
  const now = adminOperationTime(connection, context.now);
  recordAdminOperation(connection, {
    operationId: result.operation_id,
    action: "work_items.ignore_all",
    requestFingerprint: fingerprint,
    result,
    now,
    context,
    membershipFingerprint: adminFingerprint(members),
    ...(auditSiteId ? { auditSiteId } : {}),
    auditDetails,
  });
  if (!members.length) return;
  const member = connection.prepare(
    "INSERT INTO admin_work_item_operations(operation_id, kind, item_id) VALUES (?, ?, ?)",
  );
  const state = connection.prepare(`
    INSERT INTO admin_work_item_states(kind, item_id, ignored, operation_id, updated_at)
    VALUES (?, ?, 1, ?, ?)
    ON CONFLICT(kind, item_id) DO UPDATE SET ignored = 1, operation_id = excluded.operation_id, updated_at = excluded.updated_at`);
  for (const item of members) {
    member.run(result.operation_id, item.kind, item.item_id);
    state.run(item.kind, item.item_id, result.operation_id, now);
  }
}

export interface IgnoreAllResult {
  readonly api_client_id?: string;
  readonly api_client_ids?: readonly string[];
  readonly operation_id: string;
  readonly type: AdminWorkItemType;
  readonly ignored_count: number;
  readonly q?: string;
  readonly resource_id?: string;
}
export function ignoreAllAdminWorkItems(
  database: AppDatabase,
  input: z.infer<typeof ignoreAllWorkItemsSchema>,
  context: AdminOperationContext,
): IgnoreAllResult {
  const parsed = ignoreAllWorkItemsSchema.parse(input);
  const siteIds = normalizeSiteClientIds(parsed.api_client_id, parsed.api_client_ids);
  const scope = siteScopeFields(siteIds);
  const target = parsed.resource_id
    ? { type: parsed.type as AdminWorkItemKind, resource_id: parsed.resource_id }
    : null;
  const q = parsed.q ?? "";
  const fingerprint = adminFingerprint({
    type: parsed.type,
    ...scope,
    ...(q ? { q } : {}),
    ...(parsed.resource_id ? { resource_id: parsed.resource_id } : {}),
  });
  return database.write((connection) => {
    if (
      context.expectedClientId !== undefined &&
      (siteIds.length !== 1 || siteIds[0] !== context.expectedClientId)
    ) {
      throw new AdminOperationError(409, "site_scope_conflict", "批量忽略范围与当前网站不一致");
    }
    if (target && context.expectedClientId) assertSiteTargets(connection, context.expectedClientId, [target]);
    const replay = replayAdminOperation<IgnoreAllResult>(
      connection,
      parsed.operation_id,
      "work_items.ignore_all",
      fingerprint,
      context.actorId,
    );
    if (replay) return replay;
    const singleRow = target
      ? mutableWorkItems(connection, [target], context.expectedClientId ? [] : siteIds, "ignore")[0]
      : undefined;
    let members: WorkItemMember[];
    if (singleRow && !q) {
      members = Number(singleRow.ignored) === 0 ? [{ kind: singleRow.kind, item_id: singleRow.item_id }] : [];
    } else {
      const search = workItemSearch(q);
      const siteFilter = buildSiteInClause("api_client_id", siteIds);
      members = connection.prepare(
        workItemsCteFor(connection, true) +
        "SELECT kind, item_id FROM work_items WHERE ignored = 0 AND actionable = 1 AND (? = 'ALL' OR kind = ?)" +
        (search.where ? " AND " + search.where : "") +
        (siteFilter ? ` AND order_id IN (SELECT order_id FROM payment_orders WHERE ${siteFilter.where})` : "") +
        (parsed.resource_id ? " AND item_id = ?" : "") +
        " ORDER BY kind, item_id",
      ).all(
        parsed.type, parsed.type, ...search.parameters, ...(siteFilter?.parameters ?? []),
        ...(parsed.resource_id ? [parsed.resource_id] : []),
      ) as WorkItemMember[];
    }
    const result: IgnoreAllResult = {
      operation_id: parsed.operation_id,
      type: parsed.type,
      ignored_count: members.length,
      ...scope,
      ...(q ? { q } : {}),
      ...(parsed.resource_id ? { resource_id: parsed.resource_id } : {}),
    };
    const auditSiteId = scope.api_client_id ?? singleRow?.site_id ?? null;
    recordIgnored(connection, context, fingerprint, result, members, auditSiteId, {
      ignore_scope: parsed.resource_id ? "single" : "all",
      type: parsed.type,
      ignored_count: members.length,
      ...scope,
      ...(parsed.resource_id ? { resource_id: parsed.resource_id } : {}),
    });
    return result;
  });
}

export interface IgnoreSelectedResult {
  readonly operation_id: string;
  readonly type: "ALL";
  readonly ignored_count: number;
  readonly api_client_id?: string;
  readonly api_client_ids?: readonly string[];
  readonly items: readonly { readonly type: AdminWorkItemKind; readonly resource_id: string }[];
}
export function ignoreSelectedAdminWorkItems(
  database: AppDatabase,
  input: z.infer<typeof ignoreSelectedWorkItemsSchema>,
  context: AdminOperationContext,
): IgnoreSelectedResult {
  const parsed = ignoreSelectedWorkItemsSchema.parse(input);
  const siteIds = normalizeSiteClientIds(parsed.api_client_id, parsed.api_client_ids);
  const scope = siteScopeFields(siteIds);
  const canonicalItems = [...parsed.items]
    .map((item) => ({ type: item.type, resource_id: item.resource_id }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.resource_id.localeCompare(b.resource_id));
  const fingerprint = adminFingerprint({
    type: "ALL",
    ...scope,
    items: canonicalItems,
  });
  return database.write((connection) => {
    if (
      context.expectedClientId !== undefined &&
      (siteIds.length !== 1 || siteIds[0] !== context.expectedClientId)
    ) {
      throw new AdminOperationError(409, "site_scope_conflict", "选择忽略范围与当前网站不一致");
    }
    if (context.expectedClientId) assertSiteTargets(connection, context.expectedClientId, canonicalItems);
    const replay = replayAdminOperation<IgnoreSelectedResult>(
      connection,
      parsed.operation_id,
      "work_items.ignore_all",
      fingerprint,
      context.actorId,
    );
    if (replay) return replay;
    const rows = mutableWorkItems(connection, canonicalItems, context.expectedClientId ? [] : siteIds, "ignore");
    const members = rows
      .filter((row) => Number(row.ignored) === 0)
      .map((row) => ({ kind: row.kind, item_id: row.item_id }));
    const result: IgnoreSelectedResult = {
      operation_id: parsed.operation_id,
      type: "ALL",
      ignored_count: members.length,
      ...scope,
      items: canonicalItems,
    };
    const owners = new Set(rows.map(row => row.site_id).filter(id => id !== null));
    const auditSiteId = scope.api_client_id ??
      (owners.size === 1 && rows.every(row => row.order_id !== null) ? [...owners][0]! : null);
    recordIgnored(connection, context, fingerprint, result, members, auditSiteId, {
      ignore_scope: "selected",
      type: "ALL",
      selected_count: canonicalItems.length,
      ignored_count: members.length,
      ...scope,
    });
    return result;
  });
}

export interface RestoreWorkItemResult {
  readonly operation_id: string;
  readonly type: AdminWorkItemKind;
  readonly resource_id: string;
  readonly restored: boolean;
}
export function restoreAdminWorkItem(
  database: AppDatabase,
  input: { operation_id: string; type: AdminWorkItemKind; resource_id: string },
  context: AdminOperationContext,
): RestoreWorkItemResult {
  adminOperationIdSchema.parse(input.operation_id);
  kindSchema.parse(input.type);
  adminOperationIdSchema.parse(input.resource_id);
  const fingerprint = adminFingerprint({
    type: input.type,
    resource_id: input.resource_id,
  });
  return database.write((connection) => {
    if (context.expectedClientId) assertSiteTargets(connection, context.expectedClientId, [input]);
    const replay = replayAdminOperation<RestoreWorkItemResult>(
      connection,
      input.operation_id,
      "work_items.restore",
      fingerprint,
      context.actorId,
    );
    if (replay) return replay;
    const item = mutableWorkItems(connection, [input], [], "restore")[0]!;
    const now = adminOperationTime(connection, context.now);
    const result = {
      operation_id: input.operation_id,
      type: input.type,
      resource_id: input.resource_id,
      restored: Number(item.ignored) === 1,
    };
    const inferredSiteId = context.expectedClientId ?? item.site_id;
    recordAdminOperation(connection, {
      operationId: input.operation_id,
      action: "work_items.restore",
      requestFingerprint: fingerprint,
      result,
      now,
      context,
      ...(inferredSiteId ? { auditSiteId: inferredSiteId } : {}),
      auditDetails: {
        type: input.type,
        resource_id: input.resource_id,
        restored: result.restored,
      },
    });
    if (result.restored) {
      connection
        .prepare(
          "INSERT INTO admin_work_item_operations(operation_id, kind, item_id) VALUES (?, ?, ?)",
        )
        .run(input.operation_id, input.type, input.resource_id);
      connection
        .prepare(
          "UPDATE admin_work_item_states SET ignored = 0, operation_id = ?, updated_at = ? WHERE kind = ? AND item_id = ?",
        )
        .run(input.operation_id, now, input.type, input.resource_id);
    }
    return result;
  });
}

function validateInput(input: AdminWorkItemPageInput): void {
  if (!ADMIN_WORK_ITEM_TYPES.includes(input.type))
    throw new RangeError("administrator work item type is invalid");
  if (!ADMIN_WORK_ITEM_VISIBILITIES.includes(input.visibility ?? "ACTIVE"))
    throw new RangeError("administrator work item visibility is invalid");
  if (
    !Number.isSafeInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > 200
  )
    throw new RangeError("administrator work item page limit is invalid");
  if (
    input.cursor &&
    (!Number.isSafeInteger(input.cursor.actionableAt) ||
      input.cursor.actionableAt < 0 ||
      !kindSchema.safeParse(input.cursor.kind).success ||
      !adminOperationIdSchema.safeParse(input.cursor.itemId).success)
  ) {
    throw new RangeError("administrator work item cursor is invalid");
  }
}
function mapWorkItem(row: WorkItemRow): AdminWorkItem {
  const base = {
    itemId: row.item_id,
    providerAccountKey: row.provider_account_key,
    createdAt: safeInteger(row.created_at),
    actionableAt: safeInteger(row.actionable_at),
    orderId: row.order_id,
    ledgerEntryId: row.ledger_entry_id,
    ignoredAt: nullableInteger(row.ignored_at),
    ignoredBy: row.ignored_by,
    ended: Number(row.ended) === 1,
  };
  switch (row.kind) {
    case "FINANCIAL_EXCEPTION":
      if (row.status !== "OPEN" && row.status !== "RESOLVED")
        throw new Error("financial work item status is invalid");
      return {
        ...base,
        kind: row.kind,
        status: row.status,
        exceptionType: row.category,
        candidateId: row.candidate_id,
      };
    case "LEDGER_CONFLICT":
      if (!["OPEN", "RESOLVED", "IGNORED"].includes(row.status))
        throw new Error("ledger work item status is invalid");
      return {
        ...base,
        kind: row.kind,
        status: row.status as AdminLedgerConflictWorkItem["status"],
        conflictType: row.category,
        externalEventId: row.external_event_id,
      };
    case "NOTIFICATION_FAILURE":
      if (
        ![
          "PENDING",
          "LEASED",
          "RETRY_WAIT",
          "ACKNOWLEDGED",
          "DEAD_LETTER",
        ].includes(row.status)
      )
        throw new Error("notification work item status is invalid");
      return {
        ...base,
        kind: row.kind,
        status: row.status as AdminNotificationFailureWorkItem["status"],
        eventType: row.category,
        attemptCount: safeInteger(row.attempt_count),
        nextAttemptAt: safeInteger(row.next_attempt_at),
        lastErrorCode: row.last_error_code,
        deadLetteredAt: nullableInteger(row.dead_lettered_at),
        updatedAt: safeInteger(row.updated_at),
      };
  }
}
function safeInteger(value: number | bigint | null): number {
  if (
    value === null ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 0
  )
    throw new Error("administrator work item value is invalid");
  return Number(value);
}
function nullableInteger(value: number | bigint | null): number | null {
  return value === null ? null : safeInteger(value);
}
