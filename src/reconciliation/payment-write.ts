// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { assertChangedOnce, statementFor } from "../database/statement.ts";
import type { LedgerEntryRow } from "../ledger/store.ts";
import { enqueueFirstDelivery } from "../notifications/live-target.ts";
import { orderEventDetailsFingerprint } from "../orders/model.ts";
import { outboxPayloadFingerprint } from "./model.ts";
import { requiresNativeEventLog } from "./payment-identity.ts";
import { toSafeInteger, type OrderDecisionRow, type PaymentDecision } from "./settlement-decision.ts";

type Receipt = Pick<LedgerEntryRow, "state" | "ledger_entry_id">;

const addPaymentMatch = statementFor(`
  INSERT INTO payment_matches(
    payment_match_id, ledger_entry_id, order_id, candidate_id,
    match_role, evidence_type, evidence_json, status,
    created_by_operation_id, resolved_by_operation_id, created_at, updated_at, resolved_at
  ) VALUES (?, ?, ?, ?, 'PRIMARY_SETTLEMENT', ?, ?, 'SETTLED', ?, ?, ?, ?, ?)
`);

const reverseMatch = statementFor(`
  UPDATE payment_matches SET status = 'REVERSED', resolved_by_operation_id = ?, updated_at = ?, resolved_at = ?
   WHERE payment_match_id = ? AND status = 'SETTLED'
`);

const changeLedgerState = statementFor(`
  UPDATE ledger_entries SET state = ?, updated_at = ?
   WHERE ledger_entry_id = ? AND state = ?
`);

export function setLedgerState(
  connection: DatabaseSync,
  entry: Receipt,
  state: LedgerEntryRow["state"],
  now: number,
): void {
  if (entry.state === state) return;
  const updated = changeLedgerState(connection).run(state, now, entry.ledger_entry_id, entry.state);
  assertChangedOnce(updated.changes, "ledger entry state update");
}

const addTransaction = statementFor(`
  INSERT INTO ledger_transactions(
    ledger_transaction_id, financial_operation_id, order_id, ledger_entry_id,
    transaction_type, currency, status, created_at, posted_at
  ) VALUES (?, ?, ?, ?, ?, 'CNY', 'DRAFT', ?, NULL)
`);
const addPosting = statementFor(`
  INSERT INTO ledger_postings(
    posting_id, ledger_transaction_id, account_code, side,
    amount_cents, currency, order_id, ledger_entry_id, created_at
  ) VALUES (?, ?, ?, ?, ?, 'CNY', ?, ?, ?)
`);
const postTransaction = statementFor(`
  UPDATE ledger_transactions SET status = 'POSTED', posted_at = ?
   WHERE ledger_transaction_id = ? AND status = 'DRAFT'
`);

const changeOrderPayment = statementFor(`
  UPDATE payment_orders SET payment_status = ?, payment_basis = ?, received_amount_cents = ?,
         updated_at = ?, version = version + 1
   WHERE order_id = ? AND version = ? AND payment_status = ?
`);
const addOrderEvent = statementFor(`
  INSERT INTO order_events(
    event_id, order_id, sequence, event_type, occurred_at, details_json, details_fingerprint
  ) VALUES (?, ?, ?, ?, ?, ?, ?)
`);

// The two history rows are trigger writes. SQLite's changes count covers
// only the parent write, so verify both before publishing the decision.
const recordedHistory = statementFor(`
  SELECT 1
    FROM payment_matches AS m
    JOIN payment_match_events AS history
      ON history.payment_match_id = m.payment_match_id AND history.status = m.status
   WHERE m.payment_match_id = ? AND m.order_id = ? AND m.resolved_by_operation_id = ?
     AND m.status = ? AND history.occurred_at = m.updated_at
`);

const recordedFeed = statementFor(`
  SELECT 1 FROM payment_orders AS orders
    LEFT JOIN native_event_log AS feed ON feed.event_id = ?
   WHERE orders.order_id = ?
     AND CASE WHEN orders.order_origin = 'NATIVE'
              THEN feed.order_id = orders.order_id AND feed.client_id = orders.api_client_id
              ELSE feed.event_id IS NULL END
`);

const addOutboxEvent = statementFor(`
  INSERT INTO outbox_events(
    outbox_event_id, financial_operation_id, aggregate_type, aggregate_id,
    aggregate_version, event_type, payload_json, payload_fingerprint, created_at
  ) VALUES (?, ?, 'PAYMENT_ORDER', ?, ?, ?, ?, ?, ?)
`);

// The operation and its selected candidate have already been written under
// BEGIN IMMEDIATE. Persist both sides of the entry before changing the match.
export function writePayment(
  connection: DatabaseSync, order: OrderDecisionRow, entry: Receipt, decision: PaymentDecision,
): void {
  const { financialOperationId, orderId, ledgerEntryId, paymentMatchId, now } = decision.request;
  if (!connection.isTransaction || orderId !== order.order_id || ledgerEntryId !== entry.ledger_entry_id) {
    throw new Error("settlement requires the locked order and receipt");
  }
  postAccountingTransaction(connection, decision);
  if (decision.matchStatus === "SETTLED") {
    const match = addPaymentMatch(connection).run(
      paymentMatchId, ledgerEntryId, orderId, decision.request.candidateId,
      decision.details.evidence_type, JSON.stringify(decision.evidence),
      financialOperationId, financialOperationId, now, now, now,
    );
    assertChangedOnce(match.changes, decision.paymentBasis === "MANUAL"
      ? "manual payment match insert" : "automatic payment match insert");
  } else {
    const reversed = reverseMatch(connection).run(financialOperationId, now, now, paymentMatchId);
    assertChangedOnce(reversed.changes, "payment match reversal");
  }
  setLedgerState(connection, entry, decision.ledgerState, now);
  recordPaymentEvents(connection, order, decision);
}

function postAccountingTransaction(connection: DatabaseSync, decision: PaymentDecision) {
  const { financialOperationId, orderId, ledgerEntryId, now: createdAt } = decision.request;
  const { amountCents } = decision;
  const transactionId = randomUUID();
  const transaction = addTransaction(connection).run(
    transactionId,
    financialOperationId,
    orderId,
    ledgerEntryId,
    decision.transaction,
    createdAt,
  );
  assertChangedOnce(transaction.changes, "ledger transaction insert");

  const insert = addPosting(connection);
  const record = (side: "DEBIT" | "CREDIT", account: "PROVIDER_CASH" | "ORDER_SETTLEMENT") => {
    const posting = insert.run(
      randomUUID(),
      transactionId,
      account,
      side,
      amountCents,
      orderId,
      ledgerEntryId,
      createdAt,
    );
    assertChangedOnce(posting.changes, `${side.toLowerCase()} posting insert`);
  };
  record("DEBIT", decision.debit);
  record("CREDIT", decision.credit);
  const posted = postTransaction(connection).run(createdAt, transactionId);
  assertChangedOnce(posted.changes, "ledger transaction post");
}

// The order journal and outbox describe the same decision. Verify both trigger
// writes before the first notification is made eligible for delivery.
function recordPaymentEvents(
  connection: DatabaseSync, order: OrderDecisionRow, decision: PaymentDecision,
): void {
  const { financialOperationId, now } = decision.request;
  const { amountCents: receivedAmountCents, eventType, paymentStatus, paymentBasis, details } = decision;
  const version = toSafeInteger(order.version, "order version") + 1;
  const updated = changeOrderPayment(connection).run(
    paymentStatus,
    paymentBasis,
    receivedAmountCents,
    now,
    order.order_id,
    order.version,
    order.payment_status,
  );
  assertChangedOnce(updated.changes, "payment order state update");

  const json = JSON.stringify({ financial_operation_id: financialOperationId, ...details });
  const event = addOrderEvent(connection).run(
    randomUUID(),
    order.order_id,
    version,
    eventType,
    now,
    json,
    orderEventDetailsFingerprint(json),
  );
  assertChangedOnce(event.changes, "payment order event insert");

  const outboxEventId = randomUUID();
  const payloadJson = JSON.stringify({
    schema: "perpay:outbox-event:v2",
    event_id: outboxEventId,
    event_type: eventType,
    financial_operation_id: financialOperationId,
    order_id: order.order_id,
    merchant_order_no: order.merchant_order_no,
    product_name: order.product_name,
    note: order.note,
    requested_amount_cents: toSafeInteger(order.requested_amount_cents, "requested amount"),
    payable_amount_cents: toSafeInteger(order.payable_amount_cents, "payable amount"),
    received_amount_cents: toSafeInteger(receivedAmountCents, "received amount"),
    currency: order.currency,
    payment_status: paymentStatus,
    payment_basis: paymentBasis,
    refund_status: order.refund_status,
    event_details: details,
    order_version: toSafeInteger(version, "order version"),
    occurred_at: now,
  });
  const inserted = addOutboxEvent(connection).run(
    outboxEventId,
    financialOperationId,
    order.order_id,
    version,
    eventType,
    payloadJson,
    outboxPayloadFingerprint(payloadJson),
    now,
  );
  assertChangedOnce(inserted.changes, "outbox event insert");
  const recorded = recordedHistory(connection).get(
    details.payment_match_id,
    order.order_id,
    financialOperationId,
    decision.matchStatus,
  );
  if (!recorded || (requiresNativeEventLog(connection) &&
    !recordedFeed(connection).get(outboxEventId, order.order_id))) {
    throw new Error("settlement history was not persisted");
  }
  enqueueFirstDelivery(connection, order.order_id, outboxEventId, decision.paymentStatus === "CONFIRMED", now);
}
