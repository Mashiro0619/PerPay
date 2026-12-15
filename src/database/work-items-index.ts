import type { DatabaseSync, StatementSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import type { AppDatabase } from "./database.ts";
import { actionableNotificationFailureCoreSql } from "../notifications/failure-state.ts";
import { SANDBOX_PROVIDER_ENDPOINT } from "../settings/model.ts";

const ROWID_CHUNK_SIZE = 512n;
const DELIVERY_SLICE_LIMIT = 128;
const DELIVERY_STATUSES = ["DEAD_LETTER", "LEASED", "RETRY_WAIT"] as const;

type BuildPhase = "fe" | "lc" | "nf" | "priority_idx" | "count_idx" | "ready";

interface DeliveryCursor {
  readonly nextAttemptAt: bigint;
  readonly createdAt: bigint;
  readonly deliveryId: string;
}

interface WorkItemsIndexState {
  phase: BuildPhase;
  feLast: bigint;
  feMax: bigint;
  lcLast: bigint;
  lcMax: bigint;
  nfStatusIndex: number;
  nfCursor: DeliveryCursor | null;
  hasActionableIndex: boolean;
  hasCreatedIndex: boolean;
  readonly appendFe: StatementSync;
  readonly appendLc: StatementSync;
  readonly fetchNfFirst: StatementSync;
  readonly fetchNfNext: StatementSync;
  readonly appendNfOne: StatementSync;
}

const supportCache = new WeakMap<DatabaseSync, boolean>();
const indexStates = new WeakMap<DatabaseSync, WorkItemsIndexState>();

/**
 * True on real multi-site application databases (v51-v54) that have the full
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

    CREATE TEMP VIEW active_fe_source AS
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
        FROM main.financial_exceptions AS exception
       WHERE exception.status = 'OPEN'
         AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'FINANCIAL_EXCEPTION'
              AND state.item_id = exception.exception_id
              AND state.ignored = 1
         );

    CREATE TEMP VIEW active_lc_source AS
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
        FROM main.ledger_conflicts AS conflict
       WHERE conflict.status = 'OPEN'
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'LEDGER_CONFLICT'
              AND state.item_id = conflict.conflict_id
              AND state.ignored = 1
         );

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

    CREATE TEMP TRIGGER active_wi_fe_insert AFTER INSERT ON main.financial_exceptions
      WHEN NEW.status = 'OPEN' BEGIN
        INSERT OR REPLACE INTO active_work_items
          SELECT * FROM active_fe_source WHERE item_id = NEW.exception_id;
      END;
    CREATE TEMP TRIGGER active_wi_fe_update AFTER UPDATE ON main.financial_exceptions BEGIN
      DELETE FROM active_work_items WHERE kind = 'FINANCIAL_EXCEPTION' AND item_id = NEW.exception_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_fe_source WHERE item_id = NEW.exception_id;
    END;
    CREATE TEMP TRIGGER active_wi_fe_delete AFTER DELETE ON main.financial_exceptions BEGIN
      DELETE FROM active_work_items WHERE kind = 'FINANCIAL_EXCEPTION' AND item_id = OLD.exception_id;
    END;

    CREATE TEMP TRIGGER active_wi_lc_insert AFTER INSERT ON main.ledger_conflicts
      WHEN NEW.status = 'OPEN' BEGIN
        INSERT OR REPLACE INTO active_work_items
          SELECT * FROM active_lc_source WHERE item_id = NEW.conflict_id;
      END;
    CREATE TEMP TRIGGER active_wi_lc_update AFTER UPDATE ON main.ledger_conflicts BEGIN
      DELETE FROM active_work_items WHERE kind = 'LEDGER_CONFLICT' AND item_id = NEW.conflict_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_lc_source WHERE item_id = NEW.conflict_id;
    END;
    CREATE TEMP TRIGGER active_wi_lc_delete AFTER DELETE ON main.ledger_conflicts BEGIN
      DELETE FROM active_work_items WHERE kind = 'LEDGER_CONFLICT' AND item_id = OLD.conflict_id;
    END;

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
      DELETE FROM active_work_items WHERE kind = NEW.kind AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_fe_source WHERE NEW.ignored = 0 AND NEW.kind = 'FINANCIAL_EXCEPTION' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_lc_source WHERE NEW.ignored = 0 AND NEW.kind = 'LEDGER_CONFLICT' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_nf_source WHERE NEW.ignored = 0 AND NEW.kind = 'NOTIFICATION_FAILURE' AND item_id = NEW.item_id;
    END;
    CREATE TEMP TRIGGER active_wi_state_update AFTER UPDATE OF ignored ON main.admin_work_item_states BEGIN
      DELETE FROM active_work_items WHERE kind = NEW.kind AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_fe_source WHERE NEW.ignored = 0 AND NEW.kind = 'FINANCIAL_EXCEPTION' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_lc_source WHERE NEW.ignored = 0 AND NEW.kind = 'LEDGER_CONFLICT' AND item_id = NEW.item_id;
      INSERT OR REPLACE INTO active_work_items
        SELECT * FROM active_nf_source WHERE NEW.ignored = 0 AND NEW.kind = 'NOTIFICATION_FAILURE' AND item_id = NEW.item_id;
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
      DELETE FROM active_work_items
       WHERE kind = 'NOTIFICATION_FAILURE'
         AND item_id IN (
           SELECT d.delivery_id
             FROM main.outbox_events AS e
             CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
            WHERE e.financial_operation_id = NEW.created_by_operation_id
         );
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM main.outbox_events AS e
          CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
          CROSS JOIN active_nf_source AS src ON src.item_id = d.delivery_id
         WHERE e.financial_operation_id = NEW.created_by_operation_id
           AND d.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED');
    END;
    CREATE TEMP TRIGGER active_wi_match_update AFTER UPDATE OF status ON main.payment_matches BEGIN
      DELETE FROM active_work_items
       WHERE kind = 'NOTIFICATION_FAILURE'
         AND item_id IN (
           SELECT d.delivery_id
             FROM main.outbox_events AS e
             CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
            WHERE e.financial_operation_id = NEW.created_by_operation_id
         );
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM main.outbox_events AS e
          CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
          CROSS JOIN active_nf_source AS src ON src.item_id = d.delivery_id
         WHERE e.financial_operation_id = NEW.created_by_operation_id
           AND d.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED');
    END;
    CREATE TEMP TRIGGER active_wi_match_delete AFTER DELETE ON main.payment_matches BEGIN
      DELETE FROM active_work_items
       WHERE kind = 'NOTIFICATION_FAILURE'
         AND item_id IN (
           SELECT d.delivery_id
             FROM main.outbox_events AS e
             CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
            WHERE e.financial_operation_id = OLD.created_by_operation_id
         );
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM main.outbox_events AS e
          CROSS JOIN main.webhook_deliveries AS d ON d.outbox_event_id = e.outbox_event_id
          CROSS JOIN active_nf_source AS src ON src.item_id = d.delivery_id
         WHERE e.financial_operation_id = OLD.created_by_operation_id
           AND d.status IN ('RETRY_WAIT', 'DEAD_LETTER', 'LEASED');
    END;

    CREATE TEMP TRIGGER active_wi_profile_account_insert AFTER INSERT ON main.collection_profile_provider_accounts BEGIN
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM active_work_items AS existing
          CROSS JOIN main.payment_orders AS o ON o.order_id = existing.order_id
          CROSS JOIN active_nf_source AS src ON src.item_id = existing.item_id
         WHERE existing.kind = 'NOTIFICATION_FAILURE'
           AND existing.order_id IS NOT NULL
           AND o.collection_profile_id = NEW.profile_id;
    END;
    CREATE TEMP TRIGGER active_wi_profile_account_update AFTER UPDATE ON main.collection_profile_provider_accounts BEGIN
      INSERT OR REPLACE INTO active_work_items
        SELECT src.*
          FROM active_work_items AS existing
          CROSS JOIN main.payment_orders AS o ON o.order_id = existing.order_id
          CROSS JOIN active_nf_source AS src ON src.item_id = existing.item_id
         WHERE existing.kind = 'NOTIFICATION_FAILURE'
           AND existing.order_id IS NOT NULL
           AND o.collection_profile_id = NEW.profile_id;
    END;
  `;
}

function getOrInitializeState(connection: DatabaseSync): WorkItemsIndexState {
  let state = indexStates.get(connection);
  if (state) return state;
  connection.exec("SAVEPOINT initialize_work_items");
  try {
    connection.exec(createSchemaAndTriggersSql());
    const feMaxStmt = connection.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM main.financial_exceptions");
    feMaxStmt.setReadBigInts(true);
    const lcMaxStmt = connection.prepare("SELECT COALESCE(MAX(rowid), 0) AS last FROM main.ledger_conflicts");
    lcMaxStmt.setReadBigInts(true);
    const feMax = feMaxStmt.get()!.last as bigint;
    const lcMax = lcMaxStmt.get()!.last as bigint;
    const appendFe = connection.prepare(`
      INSERT OR REPLACE INTO active_work_items
      SELECT 'FINANCIAL_EXCEPTION', exception.exception_id, exception.provider_account_key,
             exception.status, exception.exception_type, exception.order_id,
             exception.ledger_entry_id, exception.candidate_id, NULL, NULL, NULL, NULL, NULL,
             exception.created_at, exception.created_at, NULL, 1,
             orders.api_client_id, NULL, NULL, NULL
        FROM main.financial_exceptions AS exception NOT INDEXED
        LEFT JOIN main.payment_orders AS orders ON orders.order_id = exception.order_id
       WHERE exception.rowid > ? AND exception.rowid <= ?
         AND exception.status = 'OPEN'
         AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'FINANCIAL_EXCEPTION'
              AND state.item_id = exception.exception_id
              AND state.ignored = 1
         )
    `);
    const appendLc = connection.prepare(`
      INSERT OR REPLACE INTO active_work_items
      SELECT 'LEDGER_CONFLICT', conflict.conflict_id, conflict.provider_account_key,
             conflict.status, conflict.conflict_type, NULL,
             conflict.existing_ledger_entry_id, NULL, conflict.external_event_id,
             NULL, NULL, NULL, NULL, conflict.created_at, conflict.created_at, NULL, 1,
             NULL, NULL, NULL, NULL
        FROM main.ledger_conflicts AS conflict NOT INDEXED
       WHERE conflict.rowid > ? AND conflict.rowid <= ?
         AND conflict.status = 'OPEN'
         AND NOT EXISTS (
           SELECT 1 FROM main.admin_work_item_states AS state
            WHERE state.kind = 'LEDGER_CONFLICT'
              AND state.item_id = conflict.conflict_id
              AND state.ignored = 1
         )
    `);
    const fetchNfFirst = connection.prepare(`
      SELECT delivery_id, next_attempt_at, created_at
        FROM main.webhook_deliveries
       WHERE status = ?
       ORDER BY next_attempt_at ASC, created_at ASC, delivery_id ASC
       LIMIT ${DELIVERY_SLICE_LIMIT}
    `);
    fetchNfFirst.setReadBigInts(true);
    const fetchNfNext = connection.prepare(`
      SELECT delivery_id, next_attempt_at, created_at
        FROM main.webhook_deliveries
       WHERE status = ?
         AND (next_attempt_at, created_at, delivery_id) > (?, ?, ?)
       ORDER BY next_attempt_at ASC, created_at ASC, delivery_id ASC
       LIMIT ${DELIVERY_SLICE_LIMIT}
    `);
    fetchNfNext.setReadBigInts(true);
    const appendNfOne = connection.prepare(`
      INSERT OR REPLACE INTO active_work_items
      SELECT *
        FROM active_nf_source
       WHERE item_id = ?
    `);
    state = {
      phase: feMax > 0n ? "fe" : lcMax > 0n ? "lc" : "nf",
      feLast: 0n,
      feMax,
      lcLast: 0n,
      lcMax,
      nfStatusIndex: 0,
      nfCursor: null,
      hasActionableIndex: false,
      hasCreatedIndex: false,
      appendFe,
      appendLc,
      fetchNfFirst,
      fetchNfNext,
      appendNfOne,
    };
    connection.exec("RELEASE initialize_work_items");
  } catch (error) {
    if (connection.isTransaction) connection.exec("ROLLBACK TO initialize_work_items; RELEASE initialize_work_items");
    throw error;
  }
  indexStates.set(connection, state);
  return state;
}

function advanceOneStep(connection: DatabaseSync, state: WorkItemsIndexState): boolean {
  if (state.phase === "ready") return false;
  if (state.phase === "fe") {
    const end = state.feLast + ROWID_CHUNK_SIZE < state.feMax ? state.feLast + ROWID_CHUNK_SIZE : state.feMax;
    state.appendFe.run(state.feLast, end);
    state.feLast = end;
    if (state.feLast >= state.feMax) {
      state.phase = state.lcMax > 0n ? "lc" : "nf";
    }
    return true;
  }
  if (state.phase === "lc") {
    const end = state.lcLast + ROWID_CHUNK_SIZE < state.lcMax ? state.lcLast + ROWID_CHUNK_SIZE : state.lcMax;
    state.appendLc.run(state.lcLast, end);
    state.lcLast = end;
    if (state.lcLast >= state.lcMax) {
      state.phase = "nf";
    }
    return true;
  }
  if (state.phase === "nf") {
    while (state.nfStatusIndex < DELIVERY_STATUSES.length) {
      const status = DELIVERY_STATUSES[state.nfStatusIndex]!;
      const rows = (state.nfCursor
        ? state.fetchNfNext.all(status, state.nfCursor.nextAttemptAt, state.nfCursor.createdAt, state.nfCursor.deliveryId)
        : state.fetchNfFirst.all(status)) as Array<{
          delivery_id: string;
          next_attempt_at: bigint;
          created_at: bigint;
        }>;
      if (rows.length > 0) {
        connection.exec("SAVEPOINT work_items_nf_slice");
        try {
          for (const row of rows) {
            state.appendNfOne.run(row.delivery_id);
          }
          connection.exec("RELEASE work_items_nf_slice");
        } catch (error) {
          if (connection.isTransaction) {
            connection.exec("ROLLBACK TO work_items_nf_slice; RELEASE work_items_nf_slice");
          }
          throw error;
        }
      }
      if (rows.length < DELIVERY_SLICE_LIMIT) {
        state.nfStatusIndex += 1;
        state.nfCursor = null;
        if (rows.length > 0) return true;
        // 0 rows for this status: immediately check next status without wasting a yield.
        continue;
      }
      const last = rows.at(-1)!;
      state.nfCursor = {
        nextAttemptAt: last.next_attempt_at,
        createdAt: last.created_at,
        deliveryId: last.delivery_id,
      };
      return true;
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
  const state = existing ?? getOrInitializeState(connection);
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
  const existing = indexStates.get(connection);
  if (existing?.phase === "ready") return true;
  if (connection.isTransaction || !supportsWorkItemsIndex(connection)) return false;
  indexWorkItems(connection, false);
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
export async function warmWorkItemsIndex(database: AppDatabase): Promise<void> {
  while (database.read((connection) => indexWorkItems(connection, true))) {
    await setImmediate();
  }
}
