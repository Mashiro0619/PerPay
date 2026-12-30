// SPDX-License-Identifier: MIT
import type { LedgerEntryRow } from "../ledger/store.ts";
import type { PaymentHistory } from "./payment-identity.ts";
import {
  financialOperationFingerprint, manualSettlementEvidence,
  type FinancialOperation, type FinancialOperationFingerprintInput, type MatchCandidate, type PaymentMatch,
} from "./model.ts";

export interface FinancialDecisionInput {
  readonly expectedClientId?: string | undefined;
  readonly financialOperationId: string;
  readonly paymentMatchId: string;
  readonly actorId: string;
  readonly reason: string;
  readonly now?: number | undefined;
}

export interface ManualSettlementInput {
  readonly expectedClientId?: string | undefined;
  readonly reviewed?: {
    readonly orderVersion: number;
    readonly ledgerMatchCount: number;
    readonly previousRefundOrderIds: readonly string[];
  };
  readonly financialOperationId: string;
  readonly orderId: string;
  readonly ledgerEntryId: string;
  readonly actorId: string;
  readonly reason?: string | null;
  readonly now?: number | undefined;
}

export type ReconciliationErrorCode =
  | "candidate_not_found"
  | "match_not_found"
  | "match_state_conflict"
  | "candidate_set_changed"
  | "operation_conflict"
  | "financial_clock_unavailable";

export class ReconciliationError extends Error {
  readonly code: ReconciliationErrorCode;

  constructor(code: ReconciliationErrorCode, message: string) {
    super(message);
    this.name = "ReconciliationError";
    this.code = code;
  }
}

export interface OrderDecisionRow {
  readonly order_id: string;
  readonly merchant_order_no: string;
  readonly product_name: string;
  readonly note: string | null;
  readonly requested_amount_cents: bigint | number;
  readonly payable_amount_cents: bigint | number;
  readonly received_amount_cents: bigint | number | null;
  readonly currency: "CNY";
  readonly payment_status: "UNPAID" | "CONFIRMED" | "DISPUTED";
  readonly payment_basis: "NONE" | "INFERRED" | "MANUAL";
  readonly refund_status: "NONE" | "PARTIAL" | "FULL";
  readonly updated_at: bigint | number;
  readonly version: bigint | number;
}

export interface OperationRequest extends FinancialOperationFingerprintInput {
  readonly financialOperationId: string;
  readonly operationKey: string;
  readonly now: number;
}

export function toSafeInteger(value: bigint | number | null, label: string): number {
  if (value === null) throw new Error(`${label} is missing`);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${label} is outside the safe integer range`);
  return number;
}

export function checkReview(
  reviewed: ManualSettlementInput["reviewed"], order: OrderDecisionRow, history: PaymentHistory,
) {
  if (reviewed && (
    reviewed.orderVersion !== Number(order.version) ||
    reviewed.ledgerMatchCount !== history.ledgerMatchCount ||
    reviewed.previousRefundOrderIds.length !== history.previousRefundOrderIds.length ||
    history.previousRefundOrderIds.some(id => !reviewed.previousRefundOrderIds.includes(id))
  )) {
    throw new ReconciliationError("match_state_conflict", "order or ledger association changed after review");
  }
}

export function checkReversible(match: PaymentMatch) {
  if (match.status !== "SETTLED" || match.resolvedByOperationId === null) {
    throw new ReconciliationError("match_state_conflict", "only a settled match can be reversed");
  }
}

// A replay describes the original decision even if a later operation reversed it.
export function checkReplay(operation: FinancialOperation, request: OperationRequest) {
  if (!request.paymentMatchId ||
      operation.operationKey !== request.operationKey ||
      operation.operationType !== request.operationType ||
      operation.requestFingerprint !== financialOperationFingerprint(request)) {
    throw new ReconciliationError("operation_conflict", "financial operation ID was reused with different input");
  }
}

const confirmation = {
  transaction: "SETTLEMENT", debit: "PROVIDER_CASH", credit: "ORDER_SETTLEMENT",
  matchStatus: "SETTLED", ledgerState: "ALLOCATED",
  paymentStatus: "CONFIRMED", eventType: "PAYMENT_CONFIRMED",
} as const;

const reversal = {
  transaction: "REVERSAL", debit: "ORDER_SETTLEMENT", credit: "PROVIDER_CASH",
  matchStatus: "REVERSED", ledgerState: "CONFLICT",
  paymentStatus: "DISPUTED", eventType: "PAYMENT_DISPUTED",
} as const;

export function adminTransition(type: FinancialOperation["operationType"]) {
  switch (type) {
    case "MANUAL_SETTLEMENT": return confirmation;
    case "REVERSE_SETTLEMENT": return reversal;
    default: throw new ReconciliationError("match_state_conflict", "financial operation has no decision event");
  }
}

type Receipt = Pick<LedgerEntryRow, "ledger_entry_id" | "amount_cents" | "currency" | "state">;
type PaymentRequest = OperationRequest & { orderId: string; ledgerEntryId: string; paymentMatchId: string };

// The caller re-reads the candidates and both live and archived identities under
// the write lock. Never let a successful preflight substitute for these checks.
export function checkAutomaticOrder(order: OrderDecisionRow, alreadySettled: () => boolean) {
  if (order.payment_status !== "UNPAID" || order.payment_basis !== "NONE" ||
      order.received_amount_cents !== null || alreadySettled()) {
    throw new ReconciliationError("match_state_conflict", "automatic settlement facts have changed");
  }
}

export function automaticConfirmation(
  request: PaymentRequest & { operationType: "AUTO_SETTLEMENT"; candidateId: string },
  entry: Receipt, candidate: MatchCandidate,
) {
  return {
    ...confirmation, request, paymentBasis: "INFERRED",
    amountCents: toSafeInteger(entry.amount_cents, "ledger amount"),
    evidence: candidate.evidence,
    details: {
      payment_match_id: request.paymentMatchId, candidate_id: candidate.candidateId, evidence_type: "AMOUNT_INFERRED",
    },
    resolution: "auto_settled", reconfirming: false,
  } as const;
}

export function manualConfirmation(
  request: PaymentRequest & { operationType: "MANUAL_SETTLEMENT"; actorId: string },
  order: OrderDecisionRow, entry: Receipt, history: PaymentHistory,
  ledgerBlocked: () => boolean, pairEligible: () => boolean,
) {
  const reconfirming = order.payment_status === "DISPUTED";
  if (entry.currency !== order.currency || ledgerBlocked() ||
      ((reconfirming || history.previousRefundOrderIds.length > 0) && request.reason === null) ||
      !pairEligible()) {
    throw new ReconciliationError("match_state_conflict", "manual settlement facts are not eligible");
  }
  // A manual receipt can be above or below the payable amount.
  return {
    ...confirmation, request, paymentBasis: "MANUAL",
    amountCents: toSafeInteger(entry.amount_cents, "ledger amount"),
    evidence: manualSettlementEvidence(request),
    details: { payment_match_id: request.paymentMatchId, evidence_type: "MANUAL" },
    resolution: "manually_settled", reconfirming,
  } as const;
}

export function reverseConfirmation(
  request: PaymentRequest & { operationType: "REVERSE_SETTLEMENT" }, order: OrderDecisionRow, entry: Receipt,
) {
  if (entry.state !== "ALLOCATED" || order.payment_status !== "CONFIRMED") {
    throw new ReconciliationError("match_state_conflict", "settlement facts have changed");
  }
  // Keep the original amount and basis. A dispute is neither a refund nor
  // an acknowledgement of any notification.
  return {
    ...reversal, request, paymentBasis: order.payment_basis,
    amountCents: toSafeInteger(order.received_amount_cents, "received amount"),
    details: { payment_match_id: request.paymentMatchId },
  } as const;
}

export type PaymentDecision =
  | ReturnType<typeof automaticConfirmation>
  | ReturnType<typeof manualConfirmation>
  | ReturnType<typeof reverseConfirmation>;
