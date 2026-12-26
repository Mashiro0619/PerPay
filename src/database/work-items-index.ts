import type { DatabaseSync, StatementSync } from "node:sqlite";
import { indexSavepoint, prepareRowidScan, warmIndex } from "./index-build.ts";

import type { AppDatabase } from "./database.ts";
import { actionableNotificationFailureCoreSql } from "../notifications/failure-state.ts";
import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";

const DELIVERY_SLICE_LIMIT = 128;
const DELIVERY_STATUSES = ["DEAD_LETTER", "LEASED", "RETRY_WAIT"] as const;

interface DeliveryCursor {
  readonly next_attempt_at: bigint;
  readonly created_at: bigint;
  readonly delivery_id: string;
}

interface WorkItemsIndexState {
  phase: "rows" | "nf" | "priority_idx" | "count_idx" | "ready";
  readonly pending: Array<{ scan: ReturnType<typeof prepareRowidScan>; maximum: bigint; last: bigint }>;
  nfStatusIndex: number;
  nfCursor: DeliveryCursor | null;
  hasActionableIndex: boolean;
  hasCreatedIndex: boolean;
  readonly fetchNfFirst: StatementSync;
  readonly fetchNfNext: StatementSync;
  readonly appendDeliveries: StatementSync;
}

const supportCache = new WeakMap<DatabaseSync, boolean>();
const indexStates = new WeakMap<DatabaseSync, WorkItemsIndexState>();

/**
 * True on multi-site application databases that have the full
 * notification/site/account schema and delivery status index; false on minimal
 * unit-test fixtures that omit sites or target origin columns.
 */
export function supportsWorkItemsIndex(connection: DatabaseSync): boolean {
  const cached = supportCache.get(connection);
  if (cached !== undefined) return cached;
  const row = connection.prepare(`
    SELECT (
      EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'provider_account_bindings')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'admin_work_item_states')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'webhook_deliveries_due_idx')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'financial_operations_order_idx')
      AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'outbox_events_valid_insert')
      AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name = 'allowed_origin')
      AND EXISTS(SELECT 1 FROM pragma_table_info('webhook_targets') WHERE name = 'api_client_id')
      AND EXISTS(SELECT 1 FROM pragma_table_info('payment_orders') WHERE name = 'api_client_id')
    ) AS supported
  `).get() as { supported?: number | bigint } | undefined;
  const supported = Number(row?.supported ?? 0) === 1;
  if (supported) supportCache.set(connection, true);
  return supported;
}

export function recordWorkItemsIndexSupport(connection: DatabaseSync, supported: boolean): void {
  if (supported) supportCache.set(connection, true);
}

/** Shared SQL CTEs for dynamic site-origin and sandbox filtering on active_work_items. */
export const ACTIVE_WORK_ITEMS_RUNTIME_CTES = `
  WITH active_wi_site_origins AS MATERIALIZED (
    SELECT client_id, deleted_at, json_extract(configuration, '$.notification_origin') AS notification_origin
      FROM main.sites
  ),
  active_wi_sandbox_profiles AS MATERIALIZED (
    SELECT DISTINCT profile_source.profile_id
      FROM main.collection_profile_provider_accounts AS profile_source
      JOIN main.provider_account_bindings AS source
        ON source.provider_account_key = profile_source.provider_account_key
     WHERE source.provider_endpoint = '${SANDBOX_PROVIDER_ENDPOINT}'
  )
`;

/** Exact site-origin + sandbox eligibility predicate on an aliased active_work_items row. */
export function activeWorkItemLivePredicate(rowAlias: string, siteAlias: string): string {
  return `(${rowAlias}.kind != 'NOTIFICATION_FAILURE' OR (
    (${siteAlias}.client_id IS NULL OR (${siteAlias}.deleted_at IS NULL AND ${siteAlias}.notification_origin IS ${rowAlias}.allowed_origin))
    AND (${rowAlias}.target_profile_id IS NULL OR ${rowAlias}.target_profile_id NOT IN (SELECT profile_id FROM active_wi_sandbox_profiles))
  ))`;
}

function exceptionSource(bounded: boolean) {
  return `
      SELECT 'FINANCIAL_EXCEPTION' AS kind,
             exception.exception_id AS item_id,
             exception.provider_account_key,
             exception.status,
             exception.exception_type AS category,
             exception.order_id,
             exception.ledger_entry_id,
             exception.candidate_id,
             NULL AS external_event_id,
             NULL AS attempt_count,
             NULL AS next_attempt_at,
             NULL AS last_error_code,
             NULL AS dead_lettered_at,
             exception.created_at,
             exception.created_at AS actionable_at,
             NULL AS updated_at,
             1 AS priority,
             (SELECT orders.api_client_id FROM main.payment_orders AS orders WHERE orders.order_id = exception.order_id) AS site_id,
             NULL AS target_site_id,
             NULL AS allowed_origin,
             NULL AS target_profile_id
        FROM main.financial_exceptions AS exception ${bounded ? "NOT INDEXED" : ""}
       WHERE ${bounded ? "exception.rowid > ? AND exception.rowid <= ? AND" : ""} exception.status = 'OPEN'
         AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'FINANCIAL_EXCEPTION'
              AND state.item_id = exception.exception_id
              AND state.ignored = 1
         )`;
}

function conflictSource(bounded: boolean) {
  return `
      SELECT 'LEDGER_CONFLICT' AS kind,
             conflict.conflict_id AS item_id,
             conflict.provider_account_key,
             conflict.status,
             conflict.conflict_type AS category,
             NULL AS order_id,
             conflict.existing_ledger_entry_id AS ledger_entry_id,
             NULL AS candidate_id,
             conflict.external_event_id,
             NULL AS attempt_count,
             NULL AS next_attempt_at,
             NULL AS last_error_code,
             NULL AS dead_lettered_at,
             conflict.created_at,
             conflict.created_at AS actionable_at,
             NULL AS updated_at,
             1 AS priority,
             NULL AS site_id,
             NULL AS target_site_id,
             NULL AS allowed_origin,
             NULL AS target_profile_id
        FROM main.ledger_conflicts AS conflict ${bounded ? "NOT INDEXED" : ""}
       WHERE ${bounded ? "conflict.rowid > ? AND conflict.rowid <= ? AND" : ""} conflict.status = 'OPEN'
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'LEDGER_CONFLICT'
              AND state.item_id = conflict.conflict_id
              AND state.ignored = 1
         )`;
}

function issueTriggers(source: "fe" | "lc") {
  const [kind, table, id] = source === "fe"
    ? ["FINANCIAL_EXCEPTION", "financial_exceptions", "exception_id"]
    : ["LEDGER_CONFLICT", "ledger_conflicts", "conflict_id"];
  const refresh = `INSERT OR REPLACE INTO active_work_items
    SELECT * FROM active_${source}_source WHERE item_id = NEW.${id};`;
  return `
    CREATE TEMP TRIGGER active_wi_${source}_insert AFTER INSERT ON main.${table}
      WHEN NEW.status = 'OPEN' BEGIN
        ${refresh}
      END;
    CREATE TEMP TRIGGER active_wi_${source}_update AFTER UPDATE ON main.${table} BEGIN
      DELETE FROM active_work_items WHERE kind = '${kind}' AND item_id = NEW.${id};
      ${refresh}
    END;
    CREATE TEMP TRIGGER active_wi_${source}_delete AFTER DELETE ON main.${table} BEGIN
      DELETE FROM active_work_items WHERE kind = '${kind}' AND item_id = OLD.${id};
    END;`;
}

function refreshMatch(row: "NEW" | "OLD") {
  return `
      DELETE FROM active_work_items
       WHERE kind = 'NOTIFICATION_FAILURE'
         AND item_id IN (
           SELECT d.delivery_id
             FROM main.outbox_events AS e
             CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
            WHERE e.financial_operation_id = ${row}.created_by_operation_id
         );
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM main.outbox_events AS e
          CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
          CROSS JOIN active_nf_source AS src ON src.item_id = d.delivery_id
         WHERE e.financial_operation_id = ${row}.created_by_operation_id
           AND d.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED');`;
}

const refreshProfile = `
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM active_work_items AS existing
          CROSS JOIN main.payment_orders AS o ON o.order_id = existing.order_id
          CROSS JOIN active_nf_source AS src ON src.item_id = existing.item_id
         WHERE existing.kind = 'NOTIFICATION_FAILURE'
           AND existing.order_id IS NOT NULL
           AND o.collection_profile_id = NEW.profile_id;`;

const refreshState = `
      DELETE FROM active_work_items WHERE kind = NEW.kind AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_fe_source WHERE NEW.ignored = 0 AND NEW.kind = 'FINANCIAL_EXCEPTION' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_lc_source WHERE NEW.ignored = 0 AND NEW.kind = 'LEDGER_CONFLICT' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_nf_source WHERE NEW.ignored = 0 AND NEW.kind = 'NOTIFICATION_FAILURE' AND item_id = NEW.item_id;`;

function createSchemaAndTriggersSql(): string {
  const coreSql = actionableNotificationFailureCoreSql();
  const deliveryGuard = `(
    OLD.status IN ('RETRY_WAIT', 'DEAD_LETTER')
    OR (OLD.status = 'LEASED' AND OLD.attempt_count >= 1 AND OLD.last_error_code IS NOT NULL)
    OR NEW.status IN ('RETRY_WAIT', 'DEAD_LETTER')
    OR (NEW.status = 'LEASED' AND NEW.attempt_count >= 1 AND NEW.last_error_code IS NOT NULL)
  )`;
  return `
    CREATE TEMP TABLE active_work_items (
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      provider_account_key TEXT NOT NULL,
      status TEXT NOT NULL,
      category TEXT NOT NULL,
      order_id TEXT,
      ledger_entry_id TEXT,
      candidate_id TEXT,
      external_event_id TEXT,
      attempt_count INTEGER,
      next_attempt_at INTEGER,
      last_error_code TEXT,
      dead_lettered_at INTEGER,
      created_at INTEGER NOT NULL,
      actionable_at INTEGER NOT NULL,
      updated_at INTEGER,
      priority INTEGER NOT NULL,
      site_id TEXT,
      target_site_id TEXT,
      allowed_origin TEXT,
      target_profile_id TEXT,
      UNIQUE (kind, item_id)
    );
    CREATE INDEX temp.active_work_items_order_idx
      ON active_work_items(order_id) WHERE order_id IS NOT NULL;

    CREATE TEMP VIEW active_fe_source AS ${exceptionSource(false)};
    CREATE TEMP VIEW active_lc_source AS ${conflictSource(false)};
    CREATE TEMP VIEW active_nf_source AS
      SELECT 'NOTIFICATION_FAILURE' AS kind,
             delivery.delivery_id AS item_id,
             COALESCE(
               (SELECT account.provider_account_key FROM main.collection_profile_provider_accounts AS account WHERE account.profile_id = profile.profile_id),
               profile.provider_account_key
             ) AS provider_account_key,
             delivery.status,
             outbox.event_type AS category,
             outbox.aggregate_id AS order_id,
             NULL AS ledger_entry_id,
             NULL AS candidate_id,
             NULL AS external_event_id,
             delivery.attempt_count,
             delivery.next_attempt_at,
             delivery.last_error_code,
             delivery.dead_lettered_at,
             delivery.created_at,
             CASE WHEN delivery.status = 'DEAD_LETTER'
               THEN COALESCE(delivery.dead_lettered_at, delivery.updated_at)
               ELSE delivery.updated_at END AS actionable_at,
             delivery.updated_at,
             CASE WHEN delivery.status = 'DEAD_LETTER' THEN 1 ELSE 0 END AS priority,
             orders.api_client_id AS site_id,
             target.api_client_id AS target_site_id,
             target.allowed_origin,
             CASE
               WHEN target.order_id = orders.order_id THEN orders.collection_profile_id
               ELSE (SELECT source_order.collection_profile_id FROM main.payment_orders AS source_order WHERE source_order.order_id = target.order_id)
             END AS target_profile_id
        FROM main.webhook_deliveries AS delivery
        CROSS JOIN main.webhook_targets AS target ON target.target_id = delivery.target_id
        CROSS JOIN main.outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
        CROSS JOIN main.payment_orders AS orders ON orders.order_id = outbox.aggregate_id
        CROSS JOIN main.collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
       WHERE ${coreSql}
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'NOTIFICATION_FAILURE'
              AND state.item_id = delivery.delivery_id
              AND state.ignored = 1
         );

    ${issueTriggers("fe")}
    ${issueTriggers("lc")}

    CREATE TEMP TRIGGER active_wi_nf_predecessor AFTER INSERT ON main.webhook_deliveries
      WHEN NEW.predecessor_delivery_id IS NOT NULL BEGIN
        DELETE FROM active_work_items
         WHERE kind = 'NOTIFICATION_FAILURE' AND item_id = NEW.predecessor_delivery_id;
      END;
    CREATE TEMP TRIGGER active_wi_nf_insert AFTER INSERT ON main.webhook_deliveries
      WHEN NEW.status IN ('RETRY_WAIT', 'DEAD_LETTER')
        OR (NEW.status = 'LEASED' AND NEW.attempt_count >= 1 AND NEW.last_error_code IS NOT NULL) BEGIN
        INSERT OR REPLACE INTO active_work_items
          SELECT * FROM active_nf_source WHERE item_id = NEW.delivery_id;
      END;
    CREATE TEMP TRIGGER active_wi_nf_update AFTER UPDATE OF status, attempt_count, last_error_code, updated_at, dead_lettered_at, next_attempt_at ON main.webhook_deliveries
      WHEN ${deliveryGuard} BEGIN
        DELETE FROM active_work_items WHERE kind = 'NOTIFICATION_FAILURE' AND item_id = NEW.delivery_id;
        INSERT OR REPLACE INTO active_work_items
          SELECT * FROM active_nf_source WHERE item_id = NEW.delivery_id;
      END;
    CREATE TEMP TRIGGER active_wi_nf_delete AFTER DELETE ON main.webhook_deliveries BEGIN
      DELETE FROM active_work_items WHERE kind = 'NOTIFICATION_FAILURE' AND item_id = OLD.delivery_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_nf_source
         WHERE OLD.predecessor_delivery_id IS NOT NULL AND item_id = OLD.predecessor_delivery_id;
    END;

    CREATE TEMP TRIGGER active_wi_state_insert AFTER INSERT ON main.admin_work_item_states BEGIN
      ${refreshState}
    END;
    CREATE TEMP TRIGGER active_wi_state_update AFTER UPDATE OF ignored ON main.admin_work_item_states BEGIN
      ${refreshState}
    END;
    CREATE TEMP TRIGGER active_wi_state_delete AFTER DELETE ON main.admin_work_item_states BEGIN
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_fe_source WHERE OLD.kind = 'FINANCIAL_EXCEPTION' AND item_id = OLD.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_lc_source WHERE OLD.kind = 'LEDGER_CONFLICT' AND item_id = OLD.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_nf_source WHERE OLD.kind = 'NOTIFICATION_FAILURE' AND item_id = OLD.item_id;
    END;

    CREATE TEMP TRIGGER active_wi_order_revoked AFTER UPDATE OF payment_status ON main.payment_orders
      WHEN OLD.payment_status = 'CONFIRMED' AND NEW.payment_status != 'CONFIRMED' BEGIN
        DELETE FROM active_work_items
         WHERE kind = 'NOTIFICATION_FAILURE' AND order_id = NEW.order_id AND category = 'PAYMENT_CONFIRMED';
      END;
    CREATE TEMP TRIGGER active_wi_order_confirmed AFTER UPDATE OF payment_status ON main.payment_orders
      WHEN OLD.payment_status != 'CONFIRMED' AND NEW.payment_status = 'CONFIRMED' BEGIN
        DELETE FROM active_work_items
         WHERE kind = 'NOTIFICATION_FAILURE' AND order_id = NEW.order_id AND category = 'PAYMENT_CONFIRMED';
        INSERT OR REPLACE INTO active_work_items
          SELECT src.*
            FROM main.financial_operations AS op
            CROSS JOIN main.outbox_events AS e ON e.financial_operation_id = op.financial_operation_id
            CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
            CROSS JOIN active_nf_source AS src ON src.item_id = d.delivery_id
           WHERE op.order_id = NEW.order_id
             AND e.event_type = 'PAYMENT_CONFIRMED'
             AND d.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED');
      END;

    CREATE TEMP TRIGGER active_wi_match_insert AFTER INSERT ON main.payment_matches BEGIN
      ${refreshMatch("NEW")}
    END;
    CREATE TEMP TRIGGER active_wi_match_update AFTER UPDATE OF status ON main.payment_matches BEGIN
      ${refreshMatch("NEW")}
    END;
    CREATE TEMP TRIGGER active_wi_match_delete AFTER DELETE ON main.payment_matches BEGIN
      ${refreshMatch("OLD")}
    END;

    CREATE TEMP TRIGGER active_wi_profile_account_insert AFTER INSERT ON main.collection_profile_provider_accounts BEGIN
      ${refreshProfile}
    END;
    CREATE TEMP TRIGGER active_wi_profile_account_update AFTER UPDATE ON main.collection_profile_provider_accounts BEGIN
      ${refreshProfile}
    END;
  `;
}

function deliverySlice(connection: DatabaseSync, afterCursor: boolean) {
  const query = connection.prepare(`
    SELECT delivery_id, next_attempt_at, created_at FROM main.webhook_deliveries
     WHERE status = ? ${afterCursor ? "AND (next_attempt_at, created_at, delivery_id) > (?, ?, ?)" : ""}
     ORDER BY next_attempt_at ASC, created_at ASC, delivery_id ASC
     LIMIT ${DELIVERY_SLICE_LIMIT}
  `);
  query.setReadBigInts(true);
  return query;
}

function initialize(connection: DatabaseSync): WorkItemsIndexState {
  const state = indexSavepoint<WorkItemsIndexState>(connection, () => {
    connection.exec(createSchemaAndTriggersSql());
    // Triggers are already installed. Only the initial rowid range needs backfilling.
    const insert = "INSERT OR REPLACE INTO active_work_items ";
    const pending = [
      prepareRowidScan(connection, "financial_exceptions", insert + exceptionSource(true)),
      prepareRowidScan(connection, "ledger_conflicts", insert + conflictSource(true)),
    ].map(scan => ({ scan, maximum: scan.maximum(), last: 0n })).filter(row => row.maximum > 0n);
    return {
      phase: pending.length ? "rows" : "nf",
      pending,
      nfStatusIndex: 0,
      nfCursor: null,
      hasActionableIndex: false,
      hasCreatedIndex: false,
      fetchNfFirst: deliverySlice(connection, false),
      fetchNfNext: deliverySlice(connection, true),
      // Drive lookups from this slice. An IN subquery can rescan every failed delivery for each page.
      appendDeliveries: connection.prepare(`
        INSERT OR REPLACE INTO active_work_items
        SELECT item.* FROM json_each(?) AS batch
        CROSS JOIN active_nf_source AS item ON item.item_id = CAST(batch.value AS TEXT)
      `),
    };
  });
  indexStates.set(connection, state);
  return state;
}

function advanceOneStep(connection: DatabaseSync, state: WorkItemsIndexState): boolean {
  if (state.phase === "ready") return false;
  if (state.phase === "rows") {
    const batch = state.pending[0]!;
    batch.last = batch.scan.append(batch.last, batch.maximum);
    if (batch.last >= batch.maximum) state.pending.shift();
    if (!state.pending.length) state.phase = "nf";
    return true;
  }
  if (state.phase === "nf") {
    while (state.nfStatusIndex < DELIVERY_STATUSES.length) {
      const status = DELIVERY_STATUSES[state.nfStatusIndex]!;
      const cursor = state.nfCursor;
      const rows = (cursor
        ? state.fetchNfNext.all(status, cursor.next_attempt_at, cursor.created_at, cursor.delivery_id)
        : state.fetchNfFirst.all(status)) as unknown as DeliveryCursor[];
      if (rows.length) {
        const ids = rows.map(row => row.delivery_id);
        indexSavepoint(connection, () => state.appendDeliveries.run(JSON.stringify(ids)));
      }
      if (rows.length === DELIVERY_SLICE_LIMIT) {
        state.nfCursor = rows.at(-1)!;
        return true;
      }
      state.nfStatusIndex++;
      state.nfCursor = null;
      if (rows.length) return true;
    }
    state.phase = "priority_idx";
    return true;
  }
  if (state.phase === "priority_idx") {
    connection.exec(`
      CREATE INDEX temp.active_work_items_priority_idx
        ON active_work_items(priority DESC, actionable_at DESC, kind DESC, item_id DESC);
    `);
    state.phase = "count_idx";
    return true;
  }
  if (state.phase === "count_idx") {
    connection.exec(`
      CREATE INDEX temp.active_work_items_count_idx
        ON active_work_items(site_id, kind, target_site_id, allowed_origin, target_profile_id);
    `);
    state.phase = "ready";
    return false;
  }
  return false;
}

/**
 * Advance the connection-scoped active_work_items index.
 * When `onePage` is true, runs at most one bounded slice and returns true if more work remains.
 */
export function indexWorkItems(connection: DatabaseSync, onePage = false): boolean {
  const existing = indexStates.get(connection);
  if (existing?.phase === "ready") return false;
  if (connection.isTransaction || !supportsWorkItemsIndex(connection)) return false;
  const state = existing ?? initialize(connection);
  if (onePage) {
    return advanceOneStep(connection, state);
  }
  while (advanceOneStep(connection, state)) {
    // Drain remaining build steps synchronously for non-async callers.
  }
  return false;
}

/**
 * Ensure active_work_items is built and ready on this connection.
 * Safe to call inside a transaction if already warm; skips initialization if called cold inside a transaction.
 */
export function ensureWorkItemsIndex(connection: DatabaseSync): boolean {
  indexWorkItems(connection);
  return indexStates.get(connection)?.phase === "ready";
}

/** Lazily create optional secondary sort indexes only when a caller requests those sort modes. */
export function ensureWorkItemsSortIndex(
  connection: DatabaseSync,
  sortBy: "priority" | "actionable_at" | "created_at" | "ignored_at",
): void {
  const state = indexStates.get(connection);
  if (!state || state.phase !== "ready" || connection.isTransaction) return;
  if (sortBy === "actionable_at" && !state.hasActionableIndex) {
    connection.exec(`
      CREATE INDEX temp.active_work_items_actionable_idx
        ON active_work_items(actionable_at DESC, kind DESC, item_id DESC);
    `);
    state.hasActionableIndex = true;
  } else if (sortBy === "created_at" && !state.hasCreatedIndex) {
    connection.exec(`
      CREATE INDEX temp.active_work_items_created_idx
        ON active_work_items(created_at DESC, kind DESC, item_id DESC);
    `);
    state.hasCreatedIndex = true;
  }
}

/** Warm active_work_items in short event-loop-yielding slices before an HTTP read. */
export function warmWorkItemsIndex(database: AppDatabase): Promise<void> {
  return warmIndex(database, indexWorkItems);
}
