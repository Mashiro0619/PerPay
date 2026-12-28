import type { AppDatabase } from "../database/database.ts";
import {
  confirmedTotalsDayRange,
  ensureConfirmedTotalsIndex,
  confirmedTotalsRequirement,
  warmConfirmedTotalsIndex,
} from "../database/confirmed-totals-index.ts";
import {
  ensureWorkItemsIndex,
  targetOriginRequirement,
  workItemsRequirement,
  warmWorkItemsIndex,
} from "../database/work-items-index.ts";
import { siteConfigurationSchema } from "../sites/model.ts";
import { ListQueryError } from "../shared/list-query.ts";
import { indexedWorkItemCounts, workItemsCte } from "./admin-work-items.ts";
import { decodeListCursor, encodeListCursor } from "./list-cursor.ts";

function confirmationTotals(indexed: boolean, scope: "rank" | "page" | "total") {
    const id = indexed ? "api_client_id" : "o.api_client_id";
    const count = indexed ? "SUM(confirmed_count)" : "COUNT(*)";
    const amount = indexed ? "SUM(confirmed_amount_cents)" : "SUM(json_extract(e.payload_json, '$.received_amount_cents'))";
    const source = indexed ? `
        FROM confirmed_daily_totals WHERE day_index >= ? AND day_index < ?` : `
        FROM outbox_events e CROSS JOIN payment_orders o ON o.order_id = e.aggregate_id
        WHERE e.event_type = 'PAYMENT_CONFIRMED' AND e.created_at >= ? AND e.created_at < ?`;
    const filter = scope === "page" ? "SELECT id FROM selected" : "SELECT client_id FROM sites WHERE deleted_at IS NULL";
    const group = scope !== "total";
    return `
        SELECT ${group ? `${id} AS api_client_id, ${count} AS n,` : ""} ${amount} AS amount
        ${source} AND ${id} IN (${filter}) ${group ? "GROUP BY " + id : ""}`;
}

function workTotals(indexed: boolean, hasTargetOrigin: boolean, pageOnly: boolean) {
    const scope = pageOnly ? "IN (SELECT id FROM selected)" : "IS NOT NULL";
    return indexed ? `
        SELECT site_id AS api_client_id, SUM(n) AS n
          FROM (${indexedWorkItemCounts("site_id " + scope)}) GROUP BY site_id` : `
        ${workItemsCte(hasTargetOrigin, true)}
        SELECT o.api_client_id, COUNT(*) AS n FROM work_items w
          JOIN payment_orders o ON o.order_id = w.order_id
         WHERE w.ignored = 0 AND w.actionable = 1 AND o.api_client_id ${scope}
         GROUP BY o.api_client_id`;
}

export async function warmSiteOverviewIndexes(database: AppDatabase): Promise<void> {
  await warmConfirmedTotalsIndex(database);
  await warmWorkItemsIndex(database);
}

const OVERVIEW_TOTALS = `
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
              (${targetOriginRequirement.sql}) AS has_target_origin,
              (${confirmedTotalsRequirement.sql}) AS has_confirmed_index,
              (${workItemsRequirement.sql}) AS has_work_items_index
        `).get();
        const hasPublicIds = Number(schema?.has_public_ids ?? 0) === 1;
        const hasConfirmedIndex = confirmedTotalsRequirement.supports(db, Number(schema?.has_confirmed_index) === 1);
        const hasWorkItemsIndex = workItemsRequirement.supports(db, Number(schema?.has_work_items_index) === 1);
        const useConfirmedIndex = hasConfirmedIndex && dayRange !== null && ensureConfirmedTotalsIndex(db);
        const useWorkItemsIndex = hasWorkItemsIndex && ensureWorkItemsIndex(db);
        const confirmedFrom = useConfirmedIndex ? dayRange!.startDay : start;
        const confirmedTo = useConfirmedIndex ? dayRange!.endDay : end;
        const hasTargetOrigin = Number(schema?.has_target_origin ?? 0) === 1;
        const publicId = hasPublicIds ? "identity.api_client_id" : "site.client_id";
        const publicJoin = hasPublicIds ? "JOIN site_api_client_ids AS identity ON identity.client_id=site.client_id AND identity.is_current=1" : "";
        const searchPredicate = `(? IS NULL OR json_extract(site.configuration,'$.accepting_orders') = ?)
                   AND (? = '' OR instr(lower(${publicId}),lower(?)) > 0 OR instr(lower(json_extract(site.configuration,'$.name')),lower(?)) > 0)`;
        const byId = sortBy === "client_id";
        const byWork = sortBy === "work_items";
        const first = byWork ? "work_count" : "confirmed_amount";
        const second = byWork ? "confirmed_amount" : "accepting_order";
        const order = byId ? "client_id ASC" : `${first} DESC, ${second} DESC, client_id ASC`;
        const seek = !position ? "" : byId ? "WHERE client_id > ?"
            : `WHERE (${first}, ${second}) < (?, ?) OR (${first} = ? AND ${second} = ? AND client_id > ?)`;
        const secondary = position && !byId ? Number(position.keys[0]) : null;
        const parameters = !position ? [] : byId ? [position.value]
            : [position.value, secondary, position.value, secondary, position.keys[1]!];
        const work = workTotals(useWorkItemsIndex, hasTargetOrigin, !byWork);
        const rank = byWork ? "COALESCE(wt.n, 0) AS work_count" :
            "CASE WHEN json_extract(site.configuration,'$.accepting_orders') = 1 THEN 1 ELSE 0 END AS accepting_order";
        const receipts = "COALESCE(ct.n, 0) AS confirmed_count, COALESCE(ct.amount, 0) AS confirmed_amount";
        const period = [confirmedFrom, confirmedTo];

        // ID order only needs per-site receipts for the page. Monetary rankings need every site.
        const rows = db.prepare(`
            WITH confirmed_totals AS MATERIALIZED (${confirmationTotals(useConfirmedIndex, byId ? "total" : "rank")}),
            ${byWork ? `work_totals AS (${work}),` : ""}
            ranked AS (
                SELECT site.client_id, ${publicId} AS api_client_id
                       ${byId ? "" : `, ${receipts}, ${rank}`}
                  FROM sites AS site
                  ${publicJoin}
                  ${byWork ? "LEFT JOIN work_totals AS wt ON wt.api_client_id = site.client_id" : ""}
                  ${byId ? "" : "LEFT JOIN confirmed_totals AS ct ON ct.api_client_id = site.client_id"}
                 WHERE site.deleted_at IS NULL AND ${searchPredicate}
            ), page AS MATERIALIZED (
                SELECT * FROM ranked ${seek} ORDER BY ${order} LIMIT ?
            )
            SELECT totals.*, page.*,
                   (SELECT configuration FROM sites WHERE client_id = page.client_id) AS configuration,
                   CASE WHEN page.client_id IS NOT NULL THEN (
                       SELECT COUNT(*) FROM payment_orders o
                        WHERE o.api_client_id = page.client_id AND o.checkout_status = 'OPEN'
                          AND o.payment_status = 'UNPAID' AND o.expires_at > ?
                   ) END AS pending_orders
              FROM (SELECT ${OVERVIEW_TOTALS}) totals LEFT JOIN page ON TRUE
             ORDER BY ${order}
        `).all(...period, accepting, accepting, q, q, q, ...parameters, limit + 1, now);
        const totals = rows[0]!;
        const selected = totals.client_id === null ? [] : rows.slice(0, limit);
        const details = byWork || !selected.length ? [] : db.prepare(`
            WITH selected AS (SELECT value AS id FROM json_each(?)),
                 work AS (${work})
            SELECT s.id, COALESCE(work.n, 0) AS work_count ${byId ? ", " + receipts : ""}
            FROM selected s LEFT JOIN work ON work.api_client_id = s.id
            ${byId ? `LEFT JOIN (${confirmationTotals(useConfirmedIndex, "page")}) ct ON ct.api_client_id = s.id` : ""}
        `).all(JSON.stringify(selected.map(row => row.client_id)), ...(byId ? period : []));
        const metrics = new Map(details.map(detail => [detail.id, detail]));
        const data = selected.map(row => {
            const config = siteConfigurationSchema.parse(JSON.parse(row.configuration as string));
            const clientId = row.client_id as string;
            const facts = metrics.get(clientId);
            return {
                client_id: clientId,
                api_client_id: row.api_client_id as string,
                name: config.name,
                accepting_orders: config.accepting_orders,
                notifications_enabled: config.notifications_enabled,
                confirmed_count: Number(row.confirmed_count ?? facts?.confirmed_count),
                confirmed_amount_cents: Number(row.confirmed_amount ?? facts?.confirmed_amount),
                pending_orders: Number(row.pending_orders),
                work_items: Number(row.work_count ?? facts?.work_count),
            };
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
            total_confirmed_amount_cents: Number(totals.total_amount),
            total_sites: Number(totals.total_sites),
            total_accepting_sites: Number(totals.accepting_sites),
            data,
            page: { next_cursor: nextCursor },
        };
    });
}
