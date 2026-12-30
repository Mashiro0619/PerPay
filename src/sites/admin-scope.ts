import type { DatabaseSync, StatementSync } from "node:sqlite";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import { hasOpenLedgerConflictIdentity, siblingProviderAccountKeysSql } from "../reconciliation/payment-identity.ts";

const siteOrders = `SELECT 1 FROM payment_orders AS o JOIN sites AS s ON s.client_id = o.api_client_id
  WHERE o.api_client_id = ? AND s.deleted_at IS NULL`;

function orderOutsideSite() {
  return new AdminOperationError(404, "order_not_found", "当前网站下不存在该订单");
}

export function siteOwnsOrder(db: DatabaseSync, clientId: string, orderId: string): boolean {
  return Boolean(db.prepare(siteOrders + " AND o.order_id = ?").get(clientId, orderId));
}

/** An administrator scope is an explicit operation boundary, not another identity. */
export function assertSiteOrder(db: DatabaseSync, clientId: string | undefined, orderId: string): void {
  if (clientId && !siteOwnsOrder(db, clientId, orderId)) throw orderOutsideSite();
}

export type SiteResource = "order" | "delivery" | "match" | "candidate" | "exception";
const resources = {
    order: ["payment_orders", "order_id"], delivery: ["webhook_targets t JOIN webhook_deliveries d ON d.target_id = t.target_id", "d.delivery_id"],
    match: ["payment_matches", "payment_match_id"], candidate: ["match_candidates", "candidate_id"], exception: ["financial_exceptions", "exception_id"],
} as const;

/** Reuse statements within one operation, never an earlier ownership decision. */
export function prepareSiteResourceCheck(db: DatabaseSync, clientId: string) {
  const queries: Partial<Record<SiteResource, StatementSync>> = {};
  return (kind: SiteResource, id: string): string => {
    const [table, column] = resources[kind];
    const query = queries[kind] ??= db.prepare(
      `SELECT item.order_id, EXISTS (${siteOrders} AND o.order_id = item.order_id) AS owned
         FROM (SELECT order_id FROM ${table} WHERE ${column} = ?) AS item`,
    );
    const row = query.get(clientId, id);
    if (!row?.order_id) throw new AdminOperationError(404, "order_not_found", "当前网站下不存在该记录");
    if (!row.owned) throw orderOutsideSite();
    return String(row.order_id);
  };
}

export function assertSiteResource(db: DatabaseSync, clientId: string | undefined, kind: SiteResource, id: string): string | null {
  return clientId ? prepareSiteResourceCheck(db, clientId)(kind, id) : null;
}

/** Shared ledger evidence is not silently reassigned from a different website. */
export function otherSiteLedgerEvidenceSql(db: DatabaseSync, alias: "entry" | "l"): string {
    return `EXISTS (
      SELECT 1 FROM ledger_entries copy
       WHERE copy.provider_account_key IN (${siblingProviderAccountKeysSql(db, alias)})
         AND copy.external_event_id = ${alias}.external_event_id
         AND EXISTS (
           SELECT 1 FROM (
             SELECT order_id FROM payment_matches WHERE ledger_entry_id = copy.ledger_entry_id
             UNION ALL SELECT order_id FROM match_candidates WHERE ledger_entry_id = copy.ledger_entry_id
             UNION ALL SELECT order_id FROM financial_exceptions WHERE ledger_entry_id = copy.ledger_entry_id
           ) evidence JOIN payment_orders o ON o.order_id = evidence.order_id
           WHERE o.api_client_id != ?
         )
    )`;
}

export function assertSiteLedger(db: DatabaseSync, clientId: string | undefined, ledgerId: string): void {
    if (!clientId)
        return;
    const conflict = hasOpenLedgerConflictIdentity(db, ledgerId);
    const other = db.prepare(`SELECT 1 FROM ledger_entries entry WHERE entry.ledger_entry_id = ?
        AND ${otherSiteLedgerEvidenceSql(db, "entry")}`).get(ledgerId, clientId);
    if (conflict || other)
        throw new AdminOperationError(409, "site_scope_conflict", "该流水涉及账本冲突或其他网站，请到「对账（全部网站）」处理。");
}
export function siteHasLedgerEvidence(db: DatabaseSync, clientId: string, ledgerId: string) {
  return Boolean(db.prepare(`
    SELECT 1 FROM (
      SELECT order_id FROM payment_matches WHERE ledger_entry_id = ?
      UNION SELECT order_id FROM match_candidates WHERE ledger_entry_id = ?
      UNION SELECT order_id FROM financial_exceptions WHERE ledger_entry_id = ?
    ) evidence JOIN payment_orders o ON o.order_id = evidence.order_id
    WHERE o.api_client_id = ? LIMIT 1
  `).get(ledgerId, ledgerId, ledgerId, clientId));
}

// Register the same controllers at explicit website paths; never dispatch internal HTTP.
export const SITE_ADMIN_ROUTES = [
    ["GET", "/system/analytics"], ["GET", "/work-items"], ["GET", "/work-items/summary"],
    ["POST", "/work-items/actions/ignore-all"], ["POST", "/work-items/actions/ignore-selected"],
    ["POST", "/work-items/:type/:resourceId/actions/restore"],
    ["GET", "/orders"], ["POST", "/orders/export"], ["POST", "/test-payments"],
    ["GET", "/orders/:orderId"],
    ["GET", "/orders/:orderId/checkout"], ["GET", "/orders/:orderId/notifications/deliveries"], ["PUT", "/orders/:orderId/refund-mark"],
    ["POST", "/orders/:orderId/actions/close"],
    ["GET", "/webhooks/deliveries"], ["GET", "/webhooks/deliveries/:deliveryId"],
    ["GET", "/webhooks/deliveries/:deliveryId/attempts"], ["POST", "/webhooks/deliveries/:deliveryId/actions/redeliver"],
    ["POST", "/webhooks/deliveries/:deliveryId/actions/retry"],
    ["POST", "/webhooks/deliveries/actions/batch-retry"],
    ["POST", "/webhooks/deliveries/actions/batch-redeliver"],
    ["GET", "/reconciliation/candidates/:candidateId"], ["GET", "/reconciliation/matches/:paymentMatchId"],
    ["GET", "/reconciliation/exceptions/:exceptionId"], ["GET", "/reconciliation/ledger-entries/:ledgerEntryId"],
    ["GET", "/reconciliation/ledger-entries/:ledgerEntryId/candidates"],
    ["GET", "/reconciliation/settlements/manual/ledger-entries"],
    ["POST", "/reconciliation/settlements/manual"], ["POST", "/reconciliation/matches/:paymentMatchId/actions/reverse"],
] as const;
