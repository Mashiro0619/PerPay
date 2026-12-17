// SPDX-License-Identifier: MIT
export const AMOUNT_OFFSET_MODES = ["INCREASE", "DECREASE", "BIDIRECTIONAL"] as const;
export type AmountOffsetMode = (typeof AMOUNT_OFFSET_MODES)[number];

export const MAX_PAYABLE_AMOUNT_CENTS = 9_999_999_999;
export const MAX_OFFSET_CENTS = 99;

/** Search order shared by allocation and the site settings preview. Availability is checked in SQLite. */
export function amountCandidates(
  requestedCents: number,
  mode: AmountOffsetMode,
  maximumCents: number,
  preferOriginal: boolean,
): number[] {
  const amounts = preferOriginal ? [requestedCents] : [];
  for (let distance = 1; distance <= maximumCents; distance++) {
    if (mode !== "DECREASE" && requestedCents + distance <= MAX_PAYABLE_AMOUNT_CENTS) {
      amounts.push(requestedCents + distance);
    }
    if (mode !== "INCREASE" && requestedCents > distance) amounts.push(requestedCents - distance);
  }
  return amounts;
}
