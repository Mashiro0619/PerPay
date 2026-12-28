// Direct reads and the trigger-maintained index must describe the same reminder.
export const issueSources = {
  fe: {
    kind: "FINANCIAL_EXCEPTION",
    table: "financial_exceptions",
    alias: "exception",
    id: "exception_id",
    active: "exception.status = 'OPEN' AND exception.exception_type NOT IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND')",
    site: "(SELECT api_client_id FROM main.payment_orders WHERE order_id = exception.order_id)",
    columns: `
      exception.provider_account_key, exception.status, exception.exception_type AS category,
      exception.order_id, exception.ledger_entry_id, exception.candidate_id, NULL AS external_event_id`,
  },
  lc: {
    kind: "LEDGER_CONFLICT",
    table: "ledger_conflicts",
    alias: "conflict",
    id: "conflict_id",
    active: "conflict.status = 'OPEN'",
    site: "NULL",
    columns: `
      conflict.provider_account_key, conflict.status, conflict.conflict_type AS category,
      NULL AS order_id, conflict.existing_ledger_entry_id AS ledger_entry_id,
      NULL AS candidate_id, conflict.external_event_id`,
  },
} as const;

export type IssueSource = (typeof issueSources)[keyof typeof issueSources];

export function issueColumns({ kind, alias, id, columns }: IssueSource) {
  return `'${kind}' AS kind, ${alias}.${id} AS item_id, ${columns},
      NULL AS attempt_count, NULL AS next_attempt_at, NULL AS last_error_code, NULL AS dead_lettered_at,
      ${alias}.created_at, ${alias}.created_at AS actionable_at, NULL AS updated_at`;
}

export const deliveryTime = `CASE WHEN delivery.status = 'DEAD_LETTER'
  THEN COALESCE(delivery.dead_lettered_at, delivery.updated_at) ELSE delivery.updated_at END`;
export const deliveryPriority = "CASE WHEN delivery.status = 'DEAD_LETTER' THEN 1 ELSE 0 END";

export const deliveryColumns = `'NOTIFICATION_FAILURE' AS kind, delivery.delivery_id AS item_id,
      COALESCE(account.provider_account_key, profile.provider_account_key) AS provider_account_key,
      delivery.status, outbox.event_type AS category, outbox.aggregate_id AS order_id,
      NULL AS ledger_entry_id, NULL AS candidate_id, NULL AS external_event_id,
      delivery.attempt_count, delivery.next_attempt_at, delivery.last_error_code, delivery.dead_lettered_at,
      delivery.created_at, ${deliveryTime} AS actionable_at, delivery.updated_at`;
