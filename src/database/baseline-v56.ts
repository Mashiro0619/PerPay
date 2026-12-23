// SPDX-License-Identifier: MIT
import { BASELINE_V55_SQL } from "./baseline-v55.ts";

// Fixed-amount collection codes are additive: published v52-v55 structures
// remain untouched so existing orders and immutable collection profiles stay
// verifiable. Each amount maps to one payload per Alipay account; orders keep
// the exact immutable profile they were created with.
export const V56_SQL = `
CREATE TABLE alipay_account_fixed_codes (
  account_id TEXT NOT NULL REFERENCES alipay_accounts(account_id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 1 AND amount_cents <= 100000000),
  code_payload TEXT NOT NULL CHECK (
    length(code_payload) >= 8 AND
    length(CAST(code_payload AS BLOB)) <= 2331
  ),
  created_at INTEGER NOT NULL CHECK (created_at > 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  PRIMARY KEY (account_id, amount_cents)
) STRICT;

CREATE INDEX idx_alipay_account_fixed_codes_account
  ON alipay_account_fixed_codes (account_id, amount_cents);

ALTER TABLE payment_orders
  ADD COLUMN collection_code_fixed_amount_cents INTEGER
  CHECK (collection_code_fixed_amount_cents IS NULL OR (collection_code_fixed_amount_cents >= 1 AND collection_code_fixed_amount_cents <= 100000000));

CREATE TRIGGER payment_orders_fixed_code_amount_guard
  BEFORE INSERT ON payment_orders
  WHEN NEW.collection_code_fixed_amount_cents IS NOT NULL
    AND NEW.collection_code_fixed_amount_cents != NEW.payable_amount_cents
  BEGIN
    SELECT RAISE(ABORT, 'fixed amount code must match payable_amount_cents');
  END;

CREATE TRIGGER payment_orders_fixed_code_amount_immutable
  BEFORE UPDATE ON payment_orders
  WHEN NEW.collection_code_fixed_amount_cents IS NOT OLD.collection_code_fixed_amount_cents
  BEGIN
    SELECT RAISE(ABORT, 'fixed amount code snapshot is immutable');
  END;
`;

export const BASELINE_V56_SQL = `${BASELINE_V55_SQL}\n\n${V56_SQL}`;
