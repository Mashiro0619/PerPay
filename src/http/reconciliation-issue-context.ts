import type { AppDatabase } from "../database/database.ts";
import { adminOrderIdentities, type OrderIdentitySummary } from "./admin-order-summary.ts";

export interface ReconciliationLedgerEntrySummary {
  readonly ledger_entry_id: string;
  readonly external_event_id: string;
  readonly occurred_at: string;
  readonly amount_cents: number;
  readonly direction: "CREDIT" | "DEBIT";
  readonly currency: "CNY";
  readonly provider_order_no: string | null;
  readonly merchant_order_no: string | null;
  readonly memo: string | null;
  readonly other_account: string | null;
}

export interface ReconciliationRawEventSummary {
  readonly raw_event_id: string;
  readonly external_event_id: string | null;
  readonly occurred_at_text: string | null;
  readonly amount_text: string | null;
  readonly direction_text: string | null;
  readonly alipay_order_no: string | null;
  readonly merchant_order_no: string | null;
  readonly memo: string | null;
  readonly other_account: string | null;
}

export interface ReconciliationIssueContext {
  readonly order_summary: OrderIdentitySummary | null;
  readonly ledger_entry_summary: ReconciliationLedgerEntrySummary | null;
  readonly raw_event_summary: ReconciliationRawEventSummary | null;
}

interface IssueReference {
  readonly orderId?: string | null;
  readonly ledgerEntryId?: string | null;
  readonly rawEventId?: string | null;
}

type LedgerRow = Omit<ReconciliationLedgerEntrySummary, "occurred_at" | "amount_cents"> & {
  occurred_at: number | bigint;
  amount_cents: number | bigint;
  settled_order_id: string | null;
};

function uniqueIds(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/** Keep one context per input, including duplicates and missing records. */
export function loadReconciliationIssueContexts(
  database: AppDatabase,
  issues: readonly IssueReference[],
): ReconciliationIssueContext[] {
  const entryIds = uniqueIds(issues.map(item => item.ledgerEntryId));
  const rawIds = uniqueIds(issues.map(item => item.rawEventId));
  const ledger = new Map<string, ReconciliationLedgerEntrySummary>();
  const raw = new Map<string, ReconciliationRawEventSummary>();
  const settled = new Map<string, string>();
  database.read(db => {
    if (entryIds.length) {
      const entries = db.prepare(
        `SELECT ledger_entry_id, external_event_id, occurred_at, amount_cents, direction, currency,
                alipay_order_no AS provider_order_no, merchant_order_no, trans_memo AS memo, other_account,
                (SELECT MIN(m.order_id) FROM payment_matches m
                  WHERE m.ledger_entry_id = e.ledger_entry_id AND m.status = 'SETTLED'
                 HAVING COUNT(DISTINCT m.order_id) = 1) AS settled_order_id
           FROM ledger_entries e
          WHERE ledger_entry_id IN (${entryIds.map(() => "?").join(",")})`,
      ).all(...entryIds) as unknown as LedgerRow[];
      for (const entry of entries) {
        if (entry.settled_order_id) settled.set(entry.ledger_entry_id, entry.settled_order_id);
        ledger.set(entry.ledger_entry_id, {
          ledger_entry_id: entry.ledger_entry_id,
          external_event_id: entry.external_event_id,
          occurred_at: new Date(Number(entry.occurred_at)).toISOString(),
          amount_cents: Number(entry.amount_cents),
          direction: entry.direction,
          currency: entry.currency,
          provider_order_no: entry.provider_order_no,
          merchant_order_no: entry.merchant_order_no,
          memo: entry.memo,
          other_account: entry.other_account,
        });
      }
    }
    if (rawIds.length) {
      const events = db.prepare(
        `SELECT raw_event_id, external_event_id, occurred_at_text, amount_text, direction_text,
                alipay_order_no, merchant_order_no, trans_memo AS memo, other_account
           FROM provider_raw_events
          WHERE raw_event_id IN (${rawIds.map(() => "?").join(",")})`,
      ).all(...rawIds) as unknown as ReconciliationRawEventSummary[];
      for (const event of events) raw.set(event.raw_event_id, { ...event });
    }
  });

  const orderIds = issues.map(item => item.orderId ?? (item.ledgerEntryId ? settled.get(item.ledgerEntryId) : null));
  const orders = adminOrderIdentities(database, uniqueIds(orderIds));
  return issues.map(({ ledgerEntryId, rawEventId }, index) => {
    const orderId = orderIds[index];
    return {
      order_summary: orderId ? orders.get(orderId) ?? null : null,
      ledger_entry_summary: ledgerEntryId ? ledger.get(ledgerEntryId) ?? null : null,
      raw_event_summary: rawEventId ? raw.get(rawEventId) ?? null : null,
    };
  });
}
