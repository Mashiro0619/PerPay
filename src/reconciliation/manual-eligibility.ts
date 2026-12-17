import type { DatabaseSync } from "node:sqlite";
import { MAX_RECEIVED_AMOUNT_CENTS } from "../shared/order-amount.ts";
import { accountGenerationKeysSql, openLedgerConflictIdentitySql, settledPaymentIdentitySql } from "./payment-identity.ts";

/** One receipt rule for detail actions, both candidate directions and the final write. */
export function manualLedgerEligibilitySql(db: DatabaseSync, entry: "entry" | "l"): string {
  return `(${entry}.direction = 'CREDIT'
    AND ${entry}.amount_cents <= ${MAX_RECEIVED_AMOUNT_CENTS}
    AND ${entry}.state IN ('UNALLOCATED', 'CANDIDATE', 'CONFLICT')
    AND NOT ${settledPaymentIdentitySql(db, entry)}
    AND NOT ${openLedgerConflictIdentitySql(db, entry)})`;
}

export function manualLedgerBlocked(db: DatabaseSync, ledgerEntryId: string): boolean {
  return db.prepare(`SELECT 1 FROM ledger_entries AS entry
    WHERE entry.ledger_entry_id = ? AND NOT ${manualLedgerEligibilitySql(db, "entry")}`).get(ledgerEntryId) !== undefined;
}

/** Manual review may cross application generations of the same account and gateway. */
export function manualProviderAccountEligibilitySql(
  connection: DatabaseSync,
  order: "o" | "orders",
  entry: "l" | "entry",
): string {
  return `EXISTS (
    SELECT 1 FROM collection_profile_provider_accounts AS profile_provider
     WHERE profile_provider.profile_id = ${order}.collection_profile_id
       AND ${entry}.provider_account_key IN (${accountGenerationKeysSql(connection, "profile_provider")})
  )`;
}

export function manualOrderEligibilitySql(order: "o" | "orders"): string {
  return `(
    ((${order}.payment_status = 'UNPAID' AND ${order}.payment_basis = 'NONE') OR
      (${order}.payment_status = 'DISPUTED' AND ${order}.payment_basis IN ('INFERRED', 'MANUAL')
        AND EXISTS (SELECT 1 FROM payment_matches AS previous
          WHERE previous.order_id = ${order}.order_id AND previous.status = 'REVERSED')))
    AND ${order}.refund_status = 'NONE'
    AND NOT EXISTS (SELECT 1 FROM payment_matches AS active
      WHERE active.order_id = ${order}.order_id AND active.match_role = 'PRIMARY_SETTLEMENT' AND active.status = 'SETTLED')
    AND NOT EXISTS (SELECT 1 FROM admin_refund_marks AS current
      JOIN admin_refund_mark_events AS mark ON mark.order_id = current.order_id AND mark.version = current.version
      WHERE current.order_id = ${order}.order_id AND mark.marked = 1)
  )`;
}
