// SPDX-License-Identifier: MIT
export type LedgerConflictType =
  | "RAW_PAGE_VARIANT"
  | "DUPLICATE_EXTERNAL_ID"
  | "MISSING_EXTERNAL_ID"
  | "INVALID_AMOUNT"
  | "INVALID_TIMESTAMP"
  | "INVALID_DIRECTION"
  | "INVALID_SHAPE";
export type LedgerConflictAdminAction = "KEEP_EXISTING" | "ACKNOWLEDGE_ISOLATED";

/** The only manual decision for an open conflict. Page variants require another scan. */
export function manualConflictAction(
  type: LedgerConflictType,
  details: Readonly<Record<string, unknown>>,
): LedgerConflictAdminAction | null {
  if (type === "RAW_PAGE_VARIANT") return null;
  if (type === "DUPLICATE_EXTERNAL_ID") return details.both_recorded ? null : "KEEP_EXISTING";
  return "ACKNOWLEDGE_ISOLATED";
}
