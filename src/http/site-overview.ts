import type { AppDatabase } from "../database/database.ts";
import {
  confirmedTotalsDayRange,
  ensureConfirmedTotalsIndex,
  recordConfirmedTotalsIndexSupport,
  warmConfirmedTotalsIndex,
} from "../database/confirmed-totals-index.ts";
import {
  ACTIVE_WORK_ITEMS_RUNTIME_CTES,
  activeWorkItemLivePredicate,
  ensureWorkItemsIndex,
  recordWorkItemsIndexSupport,
  warmWorkItemsIndex,
} from "../database/work-items-index.ts";
import { siteConfigurationSchema } from "../sites/model.ts";
import { ListQueryError } from "../shared/list-query.ts";
import { workItemsCte } from "./admin-work-items.ts";
import { decodeListCursor, encodeListCursor } from "./list-cursor.ts";

const CONFIRMATION_TOTALS_SQL = `
    SELECT o.api_client_id, count(*) AS n, sum(json_extract(e.payload_json, '$.received_amount_cents')) AS amount
      FROM outbox_events AS e CROSS JOIN payment_orders AS o ON o.order_id = e.aggregate_id
     WHERE e.event_type = 'PAYMENT_CONFIRMED'
       AND e.created_at >= ? AND e.created_at < ?
`;

const ACTIVE_SITE_CONFIRMATION_TOTALS_SQL = `
    ${CONFIRMATION_TOTALS_SQL}
      AND o.api_client_id IN (SELECT client_id FROM sites WHERE deleted_at IS NULL)
    GROUP BY o.api_client_id
`;

const INDEXED_CONFIRMATION_TOTALS_SQL = `
    SELECT api_client_id, SUM(confirmed_count) AS n, SUM(confirmed_amount_cents) AS amount
      FROM confirmed_daily_totals
     WHERE day_index >= ? AND day_index < ?
`;

const INDEXED_ACTIVE_SITE_CONFIRMATION_TOTALS_SQL = `
    ${INDEXED_CONFIRMATION_TOTALS_SQL}
       AND api_client_id IN (SELECT client_id FROM sites WHERE deleted_at IS NULL)
     GROUP BY api_client_id
`;

const INDEXED_WORK_TOTALS_CTE = `
    ${ACTIVE_WORK_ITEMS_RUNTIME_CTES},
    indexed_work_grouped AS (
      SELECT site_id, kind, target_site_id, allowed_origin, target_profile_id, COUNT(*) AS n
        FROM active_work_items
       WHERE site_id IS NOT NULL
       GROUP BY site_id, kind, target_site_id, allowed_origin, target_profile_id
    ),
    work_totals AS (
      SELECT g.site_id AS api_client_id, SUM(g.n) AS n
        FROM indexed_work_grouped AS g
        LEFT JOIN active_wi_site_origins AS s
          ON g.kind = 'NOTIFICATION_FAILURE' AND s.client_id = g.target_site_id
       WHERE ${activeWorkItemLivePredicate("g", "s")}
       GROUP BY g.site_id
    )
`;

export async function warmSiteOverviewIndexes(database: AppDatabase): Promise<void> {
  await warmConfirmedTotalsIndex(database);
  await warmWorkItemsIndex(database);
}

const COMBINED_TOTALS_ARM_SQL = `
    SELECT 1 AS is_total, NULL, NULL, NULL, NULL, NULL, NULL,
           count(*) AS total_sites,
           count(*) FILTER (WHERE json_extract(configuration, '$.accepting_orders') = 1) AS accepting_sites,
           (SELECT coalesce(sum(amount), 0) FROM confirmed_totals) AS total_amount
      FROM sites WHERE deleted_at IS NULL
`;

const SORT_FIELDS = ["client_id", "amount", "work_items"] as const;
type SiteOverviewSort = (typeof SORT_FIELDS)[number];

export function siteOverview(database: AppDatabase, values: URLSearchParams, now = Date.now()) {
    for (const key of values.keys())
        if (!["q", "range", "limit", "cursor", "sort_by", "accepting_orders"].includes(key) || values.getAll(key).length !== 1)
            throw new ListQueryError("网站概览查询无效");
    const q = values.get("q") ?? "", range = Number(values.get("range") ?? 30), limit = Number(values.get("limit") ?? 20);
    const sortBy = (values.get("sort_by") ?? "client_id") as SiteOverviewSort;
    if (q.length > 128 || ![7, 30, 90].includes(range) || !Number.isInteger(limit) || limit < 1 || limit > 100 || !SORT_FIELDS.includes(sortBy))
        throw new ListQueryError("网站概览查询无效");
    const state = values.get("accepting_orders");
    if (state !== null && state !== "true" && state !== "false")
        throw new ListQueryError("网站接单状态无效");
    const accepting = state === null ? null : Number(state === "true");
    const cursor = values.get("cursor");
    const cursorBinding = accepting === null ? [q, range, sortBy] : [q, range, sortBy, accepting];
    const position = cursor
        ? decodeListCursor(cursor, "site-overview", cursorBinding, sortBy === "client_id" ? "string" : "number", sortBy === "client_id" ? 1 : 2)
        : null;
    if (cursor && !position)
        throw new ListQueryError("网站概览游标无效");
    if (position && sortBy === "client_id" && typeof position.value !== "string")
        throw new ListQueryError("网站概览游标无效");
    if (position && sortBy === "amount" && (typeof position.value !== "number" || !["0", "1"].includes(position.keys[0]!)))
        throw new ListQueryError("网站概览游标无效");
    if (position && sortBy === "work_items" && (typeof position.value !== "number" || !/^(0|[1-9][0-9]{0,14})$/.test(position.keys[0]!) || !Number.isSafeInteger(Number(position.keys[0]))))
        throw new ListQueryError("网站概览游标无效");
    const day = 86400000, end = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000 + day, start = end - range * day;
    const dayRange = confirmedTotalsDayRange(start, end);
    return database.read(db => {
        const schema = db.prepare(`
            SELECT
              EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='site_api_client_ids') AS has_public_ids,
              (
                EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sites')
                AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name='allowed_origin')
                AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name='api_client_id')
              ) AS has_target_origin,
              (
                EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='outbox_events_no_update')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='outbox_events_no_delete')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='payment_orders_snapshot_immutable')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='payment_orders_no_delete')
              ) AS has_confirmed_index,
              (
                EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sites')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='provider_account_bindings')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='admin_work_item_states')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='webhook_deliveries_due_idx')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='financial_operations_order_idx')
                AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='outbox_events_valid_insert')
                AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name='allowed_origin')
                AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name='api_client_id')
                AND EXISTS(SELECT 1 FROM pragma_table_info('payment_orders') WHERE name='api_client_id')
              ) AS has_work_items_index
        `).get() as {
            has_public_ids?: number | bigint;
            has_target_origin?: number | bigint;
            has_confirmed_index?: number | bigint;
            has_work_items_index?: number | bigint;
        } | undefined;
        const hasPublicIds = Number(schema?.has_public_ids ?? 0) === 1;
        const hasConfirmedIndex = Number(schema?.has_confirmed_index ?? 0) === 1;
        const hasWorkItemsIndex = Number(schema?.has_work_items_index ?? 0) === 1;
        recordConfirmedTotalsIndexSupport(db, hasConfirmedIndex);
        recordWorkItemsIndexSupport(db, hasWorkItemsIndex);
        const useConfirmedIndex = hasConfirmedIndex && dayRange !== null && ensureConfirmedTotalsIndex(db);
        const useWorkItemsIndex = hasWorkItemsIndex && ensureWorkItemsIndex(db);
        const confirmedFrom = useConfirmedIndex ? dayRange!.startDay : start;
        const confirmedTo = useConfirmedIndex ? dayRange!.endDay : end;
        const activeConfirmedSql = useConfirmedIndex
            ? INDEXED_ACTIVE_SITE_CONFIRMATION_TOTALS_SQL
            : ACTIVE_SITE_CONFIRMATION_TOTALS_SQL;
        const workItemsSql = workItemsCte(Number(schema?.has_target_origin ?? 0) === 1, true);
        const publicId = hasPublicIds ? "identity.api_client_id" : "site.client_id";
        const publicJoin = hasPublicIds ? "JOIN site_api_client_ids AS identity ON identity.client_id=site.client_id AND identity.is_current=1" : "";
        const searchPredicate = `(? IS NULL OR json_extract(site.configuration,'$.accepting_orders') = ?)
                   AND (? = '' OR instr(lower(${publicId}),lower(?)) > 0 OR instr(lower(json_extract(site.configuration,'$.name')),lower(?)) > 0)`;
        type SiteOverviewRow = {
            client_id: string;
            api_client_id: string;
            configuration: string;
            confirmed_count?: number | bigint;
            confirmed_amount?: number | bigint;
            work_count?: number | bigint;
        };
        type SiteOverviewTotals = {
            total_sites?: number | bigint | null;
            accepting_sites?: number | bigint | null;
            total_amount?: number | bigint | null;
        };
        type CombinedRow = SiteOverviewRow & SiteOverviewTotals & { is_total: number | bigint };
        let rows: SiteOverviewRow[];
        let totals: SiteOverviewTotals | undefined;
        if (sortBy === "amount") {
            const acceptingExpr = "CASE WHEN json_extract(site.configuration,'$.accepting_orders') = 1 THEN 1 ELSE 0 END";
            const cursorAmount = position ? Number(position.value) : null;
            const cursorAccepting = position ? Number(position.keys[0]) : null;
            const cursorClientId = position ? position.keys[1]! : null;
            const combined = db.prepare(`
                WITH confirmed_totals AS MATERIALIZED (
                    ${activeConfirmedSql}
                ),
                page_rows AS (
                    SELECT site.client_id, ${publicId} AS api_client_id, site.configuration,
                           coalesce(ct.n, 0) AS confirmed_count, coalesce(ct.amount, 0) AS confirmed_amount,
                           (${acceptingExpr}) AS accepting_order
                      FROM sites AS site
                      ${publicJoin}
                      LEFT JOIN confirmed_totals AS ct ON ct.api_client_id = site.client_id
                     WHERE site.deleted_at IS NULL
                       AND (? IS NULL
                            OR coalesce(ct.amount, 0) < ?
                            OR (coalesce(ct.amount, 0) = ? AND (${acceptingExpr}) < ?)
                            OR (coalesce(ct.amount, 0) = ? AND (${acceptingExpr}) = ? AND site.client_id > ?))
                       AND ${searchPredicate}
                     ORDER BY coalesce(ct.amount, 0) DESC, (${acceptingExpr}) DESC, site.client_id ASC
                     LIMIT ?
                )
                SELECT 0 AS is_total, client_id, api_client_id, configuration, confirmed_count, confirmed_amount, accepting_order,
                       NULL AS total_sites, NULL AS accepting_sites, NULL AS total_amount
                  FROM page_rows
                UNION ALL
                ${COMBINED_TOTALS_ARM_SQL}
                ORDER BY is_total ASC, confirmed_amount DESC, accepting_order DESC, client_id ASC
            `).all(
                confirmedFrom, confirmedTo,
                cursorAmount, cursorAmount, cursorAmount, cursorAccepting, cursorAmount, cursorAccepting, cursorClientId,
                accepting, accepting, q, q, q, limit + 1,
            ) as unknown as CombinedRow[];
            totals = combined.find(row => Number(row.is_total) === 1);
            rows = combined.filter(row => Number(row.is_total) === 0);
        } else if (sortBy === "work_items") {
            const cursorWork = position ? Number(position.value) : null;
            const cursorAmount = position ? Number(position.keys[0]) : null;
            const cursorClientId = position ? position.keys[1]! : null;
            const workTotalsPrefix = useWorkItemsIndex
                ? INDEXED_WORK_TOTALS_CTE
                : `${workItemsSql},
                work_totals AS (
                    SELECT o.api_client_id, count(*) AS n
                      FROM work_items w JOIN payment_orders o ON o.order_id = w.order_id
                     WHERE w.ignored = 0 AND w.actionable = 1
                     GROUP BY o.api_client_id
                )`;
            const combined = db.prepare(`
                ${workTotalsPrefix},
                confirmed_totals AS MATERIALIZED (
                    ${activeConfirmedSql}
                ),
                page_rows AS (
                    SELECT site.client_id, ${publicId} AS api_client_id, site.configuration,
                           coalesce(ct.n, 0) AS confirmed_count, coalesce(ct.amount, 0) AS confirmed_amount,
                           coalesce(wt.n, 0) AS work_count
                      FROM sites AS site
                      ${publicJoin}
                      LEFT JOIN work_totals AS wt ON wt.api_client_id = site.client_id
                      LEFT JOIN confirmed_totals AS ct ON ct.api_client_id = site.client_id
                     WHERE site.deleted_at IS NULL
                       AND (? IS NULL
                            OR coalesce(wt.n, 0) < ?
                            OR (coalesce(wt.n, 0) = ? AND coalesce(ct.amount, 0) < ?)
                            OR (coalesce(wt.n, 0) = ? AND coalesce(ct.amount, 0) = ? AND site.client_id > ?))
                       AND ${searchPredicate}
                     ORDER BY coalesce(wt.n, 0) DESC, coalesce(ct.amount, 0) DESC, site.client_id ASC
                     LIMIT ?
                )
                SELECT 0 AS is_total, client_id, api_client_id, configuration, confirmed_count, confirmed_amount, work_count,
                       NULL AS total_sites, NULL AS accepting_sites, NULL AS total_amount
                  FROM page_rows
                UNION ALL
                ${COMBINED_TOTALS_ARM_SQL}
                ORDER BY is_total ASC, work_count DESC, confirmed_amount DESC, client_id ASC
            `).all(
                confirmedFrom, confirmedTo,
                cursorWork, cursorWork, cursorWork, cursorAmount, cursorWork, cursorAmount, cursorClientId,
                accepting, accepting, q, q, q, limit + 1,
            ) as unknown as CombinedRow[];
            totals = combined.find(row => Number(row.is_total) === 1);
            rows = combined.filter(row => Number(row.is_total) === 0);
        } else {
            rows = db.prepare(`
                SELECT site.client_id, ${publicId} AS api_client_id, site.configuration
                  FROM sites AS site
                  ${publicJoin}
                 WHERE site.deleted_at IS NULL AND (? IS NULL OR site.client_id > ?)
                   AND ${searchPredicate}
                 ORDER BY site.client_id LIMIT ?
            `).all(position?.value ?? null, position?.value ?? null, accepting, accepting, q, q, q, limit + 1) as typeof rows;
        }
        const selected = rows.slice(0, limit), ids = JSON.stringify(selected.map(row => row.client_id));
        const pending = selected.length === 0
            ? []
            : db.prepare(`
                SELECT selected.value AS api_client_id, count(*) AS n
                  FROM json_each(?) AS selected
                  CROSS JOIN payment_orders AS o
                 WHERE o.api_client_id = selected.value
                   AND o.checkout_status = 'OPEN'
                   AND o.payment_status = 'UNPAID'
                   AND o.expires_at > ?
                 GROUP BY selected.value
            `).all(ids, now);
        const confirmed = sortBy === "client_id" && selected.length > 0
            ? (useConfirmedIndex
                ? db.prepare(INDEXED_CONFIRMATION_TOTALS_SQL + " AND api_client_id IN (SELECT value FROM json_each(?)) GROUP BY api_client_id").all(confirmedFrom, confirmedTo, ids)
                : db.prepare(CONFIRMATION_TOTALS_SQL + " AND o.api_client_id IN (SELECT value FROM json_each(?)) GROUP BY o.api_client_id").all(confirmedFrom, confirmedTo, ids))
            : [];
        const work = sortBy === "work_items" || selected.length === 0
            ? []
            : (useWorkItemsIndex
                ? db.prepare(`
                    ${ACTIVE_WORK_ITEMS_RUNTIME_CTES},
                    grouped AS (
                      SELECT site_id, kind, target_site_id, allowed_origin, target_profile_id, COUNT(*) AS n
                        FROM active_work_items
                       WHERE site_id IN (SELECT value FROM json_each(?))
                       GROUP BY site_id, kind, target_site_id, allowed_origin, target_profile_id
                    )
                    SELECT g.site_id AS api_client_id, SUM(g.n) AS n
                      FROM grouped AS g
                      LEFT JOIN active_wi_site_origins AS s
                        ON g.kind = 'NOTIFICATION_FAILURE' AND s.client_id = g.target_site_id
                     WHERE ${activeWorkItemLivePredicate("g", "s")}
                     GROUP BY g.site_id
                `).all(ids)
                : db.prepare(workItemsSql + " SELECT o.api_client_id, count(*) AS n FROM work_items w JOIN payment_orders o ON o.order_id = w.order_id WHERE w.ignored = 0 AND w.actionable = 1 AND o.api_client_id IN (SELECT value FROM json_each(?)) GROUP BY o.api_client_id").all(ids));
        totals ??= db.prepare(`
            SELECT
                count(*) AS total_sites,
                count(*) FILTER (WHERE json_extract(configuration, '$.accepting_orders') = 1) AS accepting_sites,
                (SELECT coalesce(sum(amount), 0) FROM (
                ${activeConfirmedSql}
                )) AS total_amount
              FROM sites WHERE deleted_at IS NULL
        `).get(confirmedFrom, confirmedTo) as SiteOverviewTotals | undefined;
        const byId = (values: typeof pending) => new Map(values.map(row => [String(row.api_client_id), row]));
        const p = byId(pending), c = byId(confirmed), w = byId(work);
        const data = selected.map(row => {
            const config = siteConfigurationSchema.parse(JSON.parse(row.configuration));
            return { client_id: row.client_id, api_client_id: row.api_client_id, name: config.name, accepting_orders: config.accepting_orders, notifications_enabled: config.notifications_enabled,
                confirmed_count: sortBy === "client_id" ? Number(c.get(row.client_id)?.n ?? 0) : Number(row.confirmed_count ?? 0),
                confirmed_amount_cents: sortBy === "client_id" ? Number(c.get(row.client_id)?.amount ?? 0) : Number(row.confirmed_amount ?? 0),
                pending_orders: Number(p.get(row.client_id)?.n ?? 0),
                work_items: sortBy === "work_items" ? Number(row.work_count ?? 0) : Number(w.get(row.client_id)?.n ?? 0) };
        });
        const last = data.at(-1);
        const nextCursor = rows.length > limit && last
            ? sortBy === "amount"
                ? encodeListCursor("site-overview", cursorBinding, { value: last.confirmed_amount_cents, keys: [last.accepting_orders ? "1" : "0", last.client_id] })
                : sortBy === "work_items"
                    ? encodeListCursor("site-overview", cursorBinding, { value: last.work_items, keys: [String(last.confirmed_amount_cents), last.client_id] })
                    : encodeListCursor("site-overview", cursorBinding, { value: last.client_id, keys: ["site"] })
            : null;
        return {
            total_confirmed_amount_cents: Number(totals?.total_amount ?? 0),
            total_sites: Number(totals?.total_sites ?? 0),
            total_accepting_sites: Number(totals?.accepting_sites ?? 0),
            data,
            page: { next_cursor: nextCursor },
        };
    });
}
