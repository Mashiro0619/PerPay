import type { DatabaseSync } from "node:sqlite";
import { LEDGER_CONFLICT_STATUSES } from "../ledger/model.ts";
import { WEBHOOK_DELIVERY_STATUSES } from "../notifications/model.ts";
import { FINANCIAL_EXCEPTION_STATUSES } from "../reconciliation/model.ts";
import { prepareSiteResourceCheck } from "../sites/admin-scope.ts";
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
import { deliveryColumns, deliveryPriority, deliveryTime, issueColumns, issueSources } from "../database/work-item-source.ts";
import type { AppDatabase } from "../database/database.ts";
import {
  ACTIVE_WORK_ITEMS_RUNTIME_CTES,
  activeWorkItemLivePredicate,
  ensureWorkItemsIndex,
  ensureWorkItemsSortIndex,
  targetOriginRequirement,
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

const workSources = {
  FINANCIAL_EXCEPTION: issueSources.fe,
  LEDGER_CONFLICT: issueSources.lc,
  NOTIFICATION_FAILURE: {
    kind: "NOTIFICATION_FAILURE", table: "webhook_deliveries", alias: "delivery", id: "delivery_id",
  },
} as const;
const allSources = Object.values(workSources);
const kindSchema = z.enum(allSources.map(source => source.kind));
export const ADMIN_WORK_ITEM_TYPES = ["ALL", ...kindSchema.options] as const;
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

// The row decoder is the boundary between nullable SQL columns and typed work items.
export type AdminWorkItem = ReturnType<typeof mapWorkItem>;
export type AdminFinancialExceptionWorkItem = Extract<AdminWorkItem, { type: "FINANCIAL_EXCEPTION" }>;
export type AdminLedgerConflictWorkItem = Extract<AdminWorkItem, { type: "LEDGER_CONFLICT" }>;
export type AdminNotificationFailureWorkItem = Extract<AdminWorkItem, { type: "NOTIFICATION_FAILURE" }>;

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

const deliveryJoins = `
    JOIN webhook_targets AS target ON target.target_id = delivery.target_id
    JOIN outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
    JOIN payment_orders AS orders ON orders.order_id = outbox.aggregate_id
    JOIN collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
    LEFT JOIN collection_profile_provider_accounts AS account ON account.profile_id = profile.profile_id`;

// Direct reads share one projection. For ignored history the driving row is
// already the state, including the time and operation that hid the reminder.
export function workItemsCte(
  includeInactiveOrigin = false,
  activeOnly = false,
  ignoredOnly = false,
  deliveryKeyword = "",
  prefix?: ReturnType<typeof listKeyset>,
  type: AdminWorkItemType = "ALL",
): string {
  const sources = type === "ALL" ? allSources : [workSources[type]];
  const ignoredBy = "(SELECT actor_id FROM admin_operation_log WHERE operation_id = state.operation_id)";
  // A single source can use the driving state directly. Across a union,
  // project the actor only after search has narrowed the candidate rows.
  const directHistory = ignoredOnly && sources.length === 1;
  const leading: string[] = [];
  const rows = sources.map(source => {
    const { table, alias, kind, id } = source;
    const delivery = kind === "NOTIFICATION_FAILURE";
    const priority = delivery ? deliveryPriority : "1";
    const active = delivery ? actionableNotificationFailureSql(includeInactiveOrigin) : source.active;
    const ended = delivery ? endedNotificationFailureSql(includeInactiveOrigin) : `(${active}) IS NOT TRUE`;
    const flags = activeOnly
      ? "1 AS actionable, 0 AS ended"
      : `CASE WHEN ${active} THEN 1 ELSE 0 END AS actionable,
         CASE WHEN ${ended} THEN 1 ELSE 0 END AS ended`;

    if (prefix) {
      leading.push(`SELECT '${kind}' AS kind, ${id} AS item_id, created_at,
          ${delivery ? deliveryTime : "created_at"} AS actionable_at, ${priority} AS priority
        FROM ${table} AS ${alias}`);
    }
    const data = prefix
      ? `(SELECT * FROM ${table} WHERE ${id} IN (SELECT item_id FROM leading WHERE kind = '${kind}'))`
      : table;
    const from = ignoredOnly
      ? `admin_work_item_states AS state CROSS JOIN ${table} AS ${alias} ON ${alias}.${id} = state.item_id`
      : `${data} AS ${alias}`;
    const keyword = delivery && deliveryKeyword ? deliverySearch(deliveryKeyword, true).where : "";
    const where = ignoredOnly ? `state.kind = '${kind}' AND state.ignored = 1`
      : activeOnly ? [keyword, active].filter(Boolean).join(" AND ") : "";
    const history = directHistory ? `,
        1 AS ignored, ${priority} AS priority, state.updated_at AS ignored_at,
        ${ignoredBy} AS ignored_by` : "";
    return `SELECT ${delivery ? deliveryColumns : issueColumns(source)}, ${flags}${history}
      FROM ${from} ${delivery ? deliveryJoins : ""}
      ${where ? "WHERE " + where : ""}`;
  });

  // The prefix must be ordered across all requested kinds before applying a limit.
  const leadingCte = prefix ? `leading AS MATERIALIZED (
    SELECT kind, item_id FROM (${leading.join(" UNION ALL ")})
    ${prefix.where ? "WHERE " + prefix.where : ""} ORDER BY ${prefix.orderBy} LIMIT ?
  ),` : "";
  const resources = rows.join(" UNION ALL ");
  if (directHistory) return `WITH ${leadingCte} work_items AS (${resources})`;
  return `WITH ${leadingCte} resources AS (${resources}), work_items AS (
    SELECT resources.*, COALESCE(state.ignored, 0) AS ignored,
      CASE WHEN resources.kind != 'NOTIFICATION_FAILURE' OR resources.status = 'DEAD_LETTER' THEN 1 ELSE 0 END AS priority,
      CASE WHEN state.ignored = 1 THEN state.updated_at END AS ignored_at,
      CASE WHEN state.ignored = 1 THEN ${ignoredBy} END AS ignored_by
    FROM resources
    LEFT JOIN admin_work_item_states AS state ON state.kind = resources.kind AND state.item_id = resources.item_id
  )`;
}

function workItemsCteFor(
  connection: DatabaseSync,
  { type, visibility, keyword, prefix }: {
    type?: AdminWorkItemType;
    visibility?: AdminWorkItemVisibility;
    keyword?: string;
    prefix?: ReturnType<typeof listKeyset>;
  } = {},
): string {
  return workItemsCte(
    targetOriginRequirement.supports(connection), visibility === "ACTIVE", visibility === "IGNORED",
    keyword, prefix, type,
  );
}

const ACTIVE_WORK_ITEMS = "ignored = 0 AND actionable = 1";

export interface AdminWorkItemSummary {
  readonly total: number;
  readonly financial_exceptions: number;
  readonly ledger_conflicts: number;
  readonly notification_failures: number;
}

// Group by the covering index first. Site and sandbox eligibility can change without a delivery update.
export function indexedWorkItemCounts(siteFilter?: string) {
  const filter = siteFilter ? "WHERE " + siteFilter : "";
  return `
    ${ACTIVE_WORK_ITEMS_RUNTIME_CTES},
    grouped AS (
      SELECT site_id, kind, target_site_id, allowed_origin, target_profile_id, COUNT(*) AS n
        FROM active_work_items ${filter}
       GROUP BY site_id, kind, target_site_id, allowed_origin, target_profile_id
    )
    SELECT g.site_id, g.kind, g.n FROM grouped g
    LEFT JOIN active_wi_site_origins s ON g.kind = 'NOTIFICATION_FAILURE' AND s.client_id = g.target_site_id
    WHERE ${activeWorkItemLivePredicate("g", "s")}`;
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
  return database.read(connection => {
    const indexed = ensureWorkItemsIndex(connection);
    const filter = buildSiteInClause(indexed ? "site_id" : "api_client_id", clientIds);
    const counts = indexed ? indexedWorkItemCounts(filter?.where) : `
      ${workItemsCteFor(connection, { visibility: "ACTIVE" })}
      SELECT kind, 1 AS n FROM work_items WHERE ${ACTIVE_WORK_ITEMS}
        ${filter ? `AND order_id IN (SELECT order_id FROM payment_orders WHERE ${filter.where})` : ""}`;
    const row = connection.prepare(`
      SELECT COALESCE(SUM(n), 0) AS total,
             COALESCE(SUM(n) FILTER (WHERE kind = 'FINANCIAL_EXCEPTION'), 0) AS financial_exceptions,
             COALESCE(SUM(n) FILTER (WHERE kind = 'LEDGER_CONFLICT'), 0) AS ledger_conflicts,
             COALESCE(SUM(n) FILTER (WHERE kind = 'NOTIFICATION_FAILURE'), 0) AS notification_failures
        FROM (${counts})
    `).get(...(filter?.parameters ?? [])) as Record<keyof AdminWorkItemSummary, number | bigint>;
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
  const orders = listSearch(["searched_order.merchant_order_no", "searched_order.product_name"], q);
  const entries = listSearch(["searched_entry.external_event_id"], q);
  const deliveries = listSearch(["searched_delivery.outbox_event_id", "searched_target.target_url"], q);
  return {
    where: `(${direct.where}
      OR EXISTS (SELECT 1 FROM payment_orders AS searched_order
                  WHERE searched_order.order_id = work_items.order_id AND ${orders.where})
      OR EXISTS (SELECT 1 FROM ledger_entries AS searched_entry
                  WHERE searched_entry.ledger_entry_id = work_items.ledger_entry_id AND ${entries.where})
      OR EXISTS (SELECT 1 FROM webhook_deliveries AS searched_delivery
                   JOIN webhook_targets AS searched_target ON searched_target.target_id = searched_delivery.target_id
                  WHERE work_items.kind = 'NOTIFICATION_FAILURE'
                    AND searched_delivery.delivery_id = work_items.item_id AND ${deliveries.where}))`,
    parameters: [...direct.parameters, ...orders.parameters, ...entries.parameters, ...deliveries.parameters],
  };
}

export function adminWorkItemPage(database: Pick<AppDatabase, "read">, input: AdminWorkItemPageInput): AdminWorkItemPage;
export function adminWorkItemPage(database: Pick<AppDatabase, "read">, input: AdminWorkItemPageInput, signal: AbortSignal): Promise<AdminWorkItemPage>;
export function adminWorkItemPage(
  database: Pick<AppDatabase, "read">,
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
      const items = Object.freeze(selected.map(mapWorkItem));
      const last = selected.at(-1);
      if (rows.length <= input.limit || !last) return { items, nextCursor: null };
      const actionableAt = safeInteger(last.sort_at);
      const keys = [last.kind, last.item_id];
      if (priority && input.query) keys.unshift(String(safeInteger(last.priority)));
      const nextCursor = {
        actionableAt,
        kind: last.kind,
        itemId: last.item_id,
        ...(input.query ? { position: { value: actionableAt, keys } } : {}),
      };
      return { items, nextCursor };
    };
    // A separate read-only connection cannot see the writer's temporary tables.
    if (!signal && visibility === "ACTIVE" && ensureWorkItemsIndex(connection)) {
      ensureWorkItemsSortIndex(connection, query.sortBy);
      const limit = input.limit + 1;
      const windowSize = limit * 6;
      const readIndexed = (prefix: boolean) => {
        const source = prefix ? `(
          SELECT rowid AS rid FROM active_work_items ${seek.where ? "WHERE " + seek.where : ""}
          ORDER BY ${seek.orderBy} LIMIT ?
        ) AS page CROSS JOIN active_work_items AS work_items ON work_items.rowid = page.rid` : "active_work_items AS work_items";
        return connection.prepare(`
          ${ACTIVE_WORK_ITEMS_RUNTIME_CTES}
          SELECT work_items.*,
                 0 AS ignored,
                 NULL AS ignored_at,
                 NULL AS ignored_by,
                 1 AS actionable,
                 0 AS ended,
                 work_items.${sort} AS sort_at
            FROM ${source}
            LEFT JOIN active_wi_site_origins AS active_site
              ON work_items.kind = 'NOTIFICATION_FAILURE' AND active_site.client_id = work_items.target_site_id
           WHERE ${activeWorkItemLivePredicate("work_items", "active_site")}
             ${!prefix && seek.where ? "AND " + seek.where : ""}
             ${input.type === "ALL" ? "" : "AND work_items.kind = ?"}
             ${search.where ? "AND " + search.where : ""}
             ${indexedSiteFilter ? "AND " + indexedSiteFilter.where : ""}
           ORDER BY ${seek.orderBy} LIMIT ?
        `).all(
          ...seek.parameters,
          ...(prefix ? [windowSize] : []),
          ...(input.type === "ALL" ? [] : [input.type]),
          ...search.parameters,
          ...(indexedSiteFilter?.parameters ?? []),
          limit,
        ) as unknown as WorkItemRow[];
      };
      // Small scopes are cheaper to sort directly. For a large scope, read a
      // bounded prefix in cursor order. Only a full page plus one proves it is sufficient.
      if (indexedSiteFilter && !query.q && !connection.isTransaction) {
        const largeScope = connection.prepare(`
          SELECT 1 FROM active_work_items AS work_items
          WHERE ${indexedSiteFilter.where} LIMIT 1 OFFSET ?
        `).get(...indexedSiteFilter.parameters, windowSize);
        if (largeScope) {
          const rows = readIndexed(true);
          if (rows.length === limit) return toPage(rows);
        }
      }
      return toPage(readIndexed(false));
    }
    const active = visibility === "ACTIVE";
    // Active notifications are filtered before the joins. Other kinds still use
    // the full work-item predicate, including ledger and candidate identifiers.
    const keyword = active && (input.type === "ALL" || input.type === "NOTIFICATION_FAILURE") ? query.q : "";
    const remainingSearch = keyword ? `(kind = 'NOTIFICATION_FAILURE' OR ${search.where})` : search.where;
    const listing = (filter: string) => `
      SELECT *, ${sort} AS sort_at FROM work_items
      WHERE ${active ? ACTIVE_WORK_ITEMS : "ignored = 1"}
        ${seek.where ? "AND " + seek.where : ""}
        ${filter ? "AND " + filter : ""}
        ${siteFilter ? `AND order_id IN (SELECT order_id FROM payment_orders WHERE ${siteFilter.where})` : ""}
      ORDER BY ${seek.orderBy} LIMIT ?`;
    const scope = { type: input.type, visibility };
    const sql = workItemsCteFor(connection, { ...scope, keyword }) + listing(remainingSearch);
    const filters = [
      ...seek.parameters,
      ...search.parameters,
      ...(siteFilter ? siteFilter.parameters : []),
      input.limit + 1,
    ];
    const parameters = [...deliverySearch(keyword, true).parameters, ...filters];
    const prefix = signal && active && query.q ? {
      sql: workItemsCteFor(connection, { ...scope, prefix: seek }) + listing(search.where),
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

/** Only ignored reminders on this page need the live resource check. */
function liveReminder(connection: DatabaseSync, kind: AdminWorkItemKind) {
  const source = workSources[kind];
  const { table, alias, id } = source;
  const delivery = source.kind === "NOTIFICATION_FAILURE";
  const live = delivery
    ? `${endedNotificationFailureSql(targetOriginRequirement.supports(connection))} IS NOT TRUE`
    : source.active;
  return `SELECT 1 FROM ${table} AS ${alias} ${delivery ? deliveryJoins : ""}
           WHERE ${alias}.${id} = state.item_id AND ${live}`;
}

export function adminIgnoredWorkItemIds(
  database: AppDatabase,
  kind: AdminWorkItemKind,
  ids: readonly string[],
  activeOnly = false,
): ReadonlySet<string> {
  if (!ids.length) return new Set();
  return database.read(connection => {
    // Keep the bounded page outermost even when the visibility index covers the entire history.
    const rows = connection.prepare(`
      SELECT state.item_id FROM json_each(?) AS selected
       CROSS JOIN admin_work_item_states AS state ON state.item_id = selected.value
       WHERE state.kind = ? AND state.ignored = 1
         ${activeOnly ? `AND EXISTS (${liveReminder(connection, kind)})` : ""}`
    ).all(JSON.stringify(ids), kind) as Array<{ item_id: string }>;
    return new Set(rows.map(row => row.item_id));
  });
}

export function adminActiveIgnoredWorkItemIds(database: AppDatabase, kind: AdminWorkItemKind, ids: readonly string[]) {
  return adminIgnoredWorkItemIds(database, kind, ids, true);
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

function siteTargetCheck(connection: DatabaseSync, clientId: string, sites = hasSites(connection)) {
  const check = sites ? prepareSiteResourceCheck(connection, clientId) : null;
  return ({ type, resource_id }: WorkItemTarget) => {
    assertScopedKind(type);
    if (check) {
      check(type === "NOTIFICATION_FAILURE" ? "delivery" : "exception", resource_id);
      return;
    }
    const row = connection.prepare(workItemsCteFor(connection) + `
      SELECT 1 FROM work_items w JOIN payment_orders o ON o.order_id = w.order_id
       WHERE w.kind = ? AND w.item_id = ? AND o.api_client_id = ?`,
    ).get(type, resource_id, clientId);
    if (!row) throw new AdminOperationError(404, "order_not_found", "当前网站下不存在该记录");
  };
}

function mutableWorkItems(
  connection: DatabaseSync,
  targets: readonly WorkItemTarget[],
  filters: readonly string[],
  action: "ignore" | "restore",
) {
  const sites = hasSites(connection);
  // Site paths authorize targets before replay. Global filters apply only to new selections.
  const check = filters.length === 1 ? siteTargetCheck(connection, filters[0]!, sites) : null;
  const lookup = connection.prepare(workItemsCteFor(connection) + `
    SELECT order_id, ignored, ended, actionable,
           ${sites ? "(SELECT api_client_id FROM payment_orders o WHERE o.order_id = w.order_id)" : "NULL"} AS site_id
      FROM work_items w WHERE kind = ? AND item_id = ?`);
  return targets.map(target => {
    check?.(target);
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
  database: Pick<AppDatabase, "write">,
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
    if (target && context.expectedClientId) siteTargetCheck(connection, context.expectedClientId)(target);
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
        workItemsCteFor(connection, { visibility: "ACTIVE", type: parsed.type }) +
        "SELECT kind, item_id FROM work_items WHERE " + ACTIVE_WORK_ITEMS +
        (search.where ? " AND " + search.where : "") +
        (siteFilter ? ` AND order_id IN (SELECT order_id FROM payment_orders WHERE ${siteFilter.where})` : "") +
        (parsed.resource_id ? " AND item_id = ?" : "") +
        " ORDER BY kind, item_id",
      ).all(
        ...search.parameters, ...(siteFilter?.parameters ?? []),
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
    if (context.expectedClientId) canonicalItems.forEach(siteTargetCheck(connection, context.expectedClientId));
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
  database: Pick<AppDatabase, "write">,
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
    if (context.expectedClientId) siteTargetCheck(connection, context.expectedClientId)(input);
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
function assertItemStatus<S extends string>(value: string, allowed: readonly S[], kind: string): asserts value is S {
  if (!allowed.includes(value as S)) throw new Error(`${kind} work item status is invalid`);
}

function mapWorkItem(row: WorkItemRow) {
  const createdAt = safeInteger(row.created_at);
  const actionableAt = safeInteger(row.actionable_at);
  const ignoredAt = nullableInteger(row.ignored_at);
  const common = <K extends AdminWorkItemKind>(type: K) => {
    const created = new Date(createdAt).toISOString();
    return {
      type,
      resource_id: row.item_id,
      provider_account_key: row.provider_account_key,
      order_id: row.order_id,
      ledger_entry_id: row.ledger_entry_id,
      created_at: created,
      actionable_at: actionableAt === createdAt ? created : new Date(actionableAt).toISOString(),
      ignored_at: ignoredAt === null ? null : new Date(ignoredAt).toISOString(),
      ignored_by: row.ignored_by,
      ended: Number(row.ended) === 1,
    };
  };

  switch (row.kind) {
    case "FINANCIAL_EXCEPTION":
      assertItemStatus(row.status, FINANCIAL_EXCEPTION_STATUSES, "financial");
      return {
        ...common(row.kind),
        status: row.status,
        exception_type: row.category,
        candidate_id: row.candidate_id,
        detail_url: `/api/admin/v1/reconciliation/exceptions/${encodeURIComponent(row.item_id)}`,
      } as const;
    case "LEDGER_CONFLICT":
      assertItemStatus(row.status, LEDGER_CONFLICT_STATUSES, "ledger");
      return {
        ...common(row.kind),
        status: row.status,
        conflict_type: row.category,
        external_event_id: row.external_event_id,
        detail_url: `/api/admin/v1/ledger/conflicts/${encodeURIComponent(row.item_id)}`,
      } as const;
    case "NOTIFICATION_FAILURE": {
      assertItemStatus(row.status, WEBHOOK_DELIVERY_STATUSES, "notification");
      const attemptCount = safeInteger(row.attempt_count);
      // Validate the stored time even when the delivery is no longer scheduled.
      const nextAttemptAt = safeInteger(row.next_attempt_at);
      const deadLetteredAt = nullableInteger(row.dead_lettered_at);
      const updatedAt = safeInteger(row.updated_at);
      const base = common(row.kind);
      const time = (ms: number) => ms === actionableAt ? base.actionable_at : new Date(ms).toISOString();
      return {
        ...base,
        status: row.status,
        event_type: row.category,
        attempt_count: attemptCount,
        next_attempt_at: row.status === "RETRY_WAIT" ? time(nextAttemptAt) : null,
        last_error_code: row.last_error_code,
        dead_lettered_at: deadLetteredAt === null ? null : time(deadLetteredAt),
        updated_at: time(updatedAt),
        detail_url: `/api/admin/v1/webhooks/deliveries/${encodeURIComponent(row.item_id)}`,
      } as const;
    }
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
