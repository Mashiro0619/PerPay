// SPDX-License-Identifier: MIT
// Synthetic payment receipts and source generations for the disposable preview.
import assert from "node:assert/strict";
import type { AccountLogDetail } from "../src/infrastructure/alipay/types.ts";
import type { OrderProjection } from "../src/orders/model.ts";
import type { LedgerStore } from "../src/ledger/store.ts";
import { PRODUCTION_PROVIDER_ENDPOINT } from "../src/settings/model.ts";
import { previewDescription, previewLedgerNumber, previewPayer, previewTradeNumber } from "./preview-identities.ts";

export const providerTime = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");

/** Paid history uses amount-only receipts. Callback cases add the merchant reference. */
export function recordPreviewCredit(
  ledger: LedgerStore,
  providerAccountKey: string,
  order: OrderProjection,
  now: number,
  receipt: { series: 10; sequence: number } | { series: 30; sequence: number; advance: (ms: number) => number },
) {
  const { series, sequence } = receipt;
  const occurredAt = providerTime(now);
  const amount = (order.payableAmountCents / 100).toFixed(2);
  const id = previewLedgerNumber(now, sequence, series);
  const trade = previewTradeNumber(now, sequence, series);
  const payer = previewPayer(sequence);
  const memo = order.productName;
  const reference = series === 10
    ? { other_account: payer, trans_memo: memo }
    : { merchant_order_no: order.merchantOrderNo, trans_memo: memo, other_account: payer };
  const run = ledger.startIngestRun({
    providerAccountKey, start: providerTime(now - 60_000),
    end: providerTime(now + 1_000 + (series === 10 ? sequence : 0)), pageSize: 1, now,
  });
  const result = ledger.recordPage({
    ingestRunId: run.ingestRunId,
    page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [{
      raw: { account_log_id: id, amount, direction: "CREDIT", occurred_at: occurredAt,
        alipay_order_no: trade, ...reference, synthetic: true },
      accountLogId: id, occurredAt, amount, direction: "CREDIT", alipayOrderNo: trade,
      merchantOrderNo: series === 10 ? null : order.merchantOrderNo, transMemo: memo, otherAccount: payer,
    }] },
    evidence: {
      httpStatus: 200, headers: { "alipay-request-id": id },
      body: JSON.stringify({ id, amount, occurredAt, synthetic: true }), traceId: id, signatureVerified: true,
    },
    now: series === 10 ? now + 1 : receipt.advance(10),
  });
  const entry = result.normalized[0];
  assert.ok(entry?.kind === "created", "Each preview payment needs its own receipt");
  return entry.entry;
}

function record(ledger: LedgerStore, providerAccountKey: string, details: AccountLogDetail[], now: number) {
  const times = details.map(detail => Date.parse(detail.occurredAt!));
  const run = ledger.startIngestRun({ providerAccountKey,
    start: providerTime(Math.min(...times) - 60_000), end: providerTime(Math.max(...times) + 60_000),
    pageSize: details.length, now });
  const observed = ledger.recordPage({ ingestRunId: run.ingestRunId,
    page: { pageNo: 1, pageSize: details.length, totalSize: details.length, hasMore: false, details },
    evidence: { httpStatus: 200, headers: { "x-perpay-synthetic": "true" },
      body: JSON.stringify({ synthetic: true, details }), traceId: "DEMO_LEDGER_SOURCE", signatureVerified: true }, now });
  assert.ok(observed.normalized.every(result => result.kind === "created"));
  ledger.completeIngestRun({ ingestRunId: run.ingestRunId, now });
  return details.map(detail => ledger.getLedgerEntry(providerAccountKey, detail.accountLogId!)!);
}

/** Retired sources cannot be reactivated; build this source before configuration. */
export function seedHistoricalLedgerSource(ledger: LedgerStore, capturedAt: number) {
  const occurredAt = capturedAt - 27 * 86_400_000;
  const details: AccountLogDetail[] = [
    { memo: "图书采购退款", amount: "49.00", payer: previewPayer(1) },
    { memo: "办公用品采购尾款", amount: "731.29", payer: previewPayer(2) },
  ].map((item, index) => {
    const fields = { accountLogId: previewLedgerNumber(occurredAt, index + 1, 40),
      occurredAt: new Date(occurredAt).toISOString(), amount: item.amount, direction: "CREDIT",
      alipayOrderNo: previewTradeNumber(occurredAt, index + 1, 40), merchantOrderNo: null,
      transMemo: previewDescription(item.memo), otherAccount: item.payer };
    return { ...fields, raw: { ...fields, synthetic: true } };
  });
  ledger.bindProviderIdentity({ providerAccountKey: "preview-historical", providerKind: "alipay",
    endpoint: PRODUCTION_PROVIDER_ENDPOINT, externalAccountId: "DEMO_APP_02" }, occurredAt);
  const entries = record(ledger, "preview-historical", details, occurredAt);
  return { details, entries };
}

/** Observe the same event identities from the configured source, without new payments. */
export function seedCurrentLedgerSourceCopies(ledger: LedgerStore, providerAccountKey: string,
  historical: ReturnType<typeof seedHistoricalLedgerSource>, now: number) {
  assert.equal(ledger.providerIdentity(providerAccountKey)?.providerAccountKey, providerAccountKey);
  const details = historical.details.map((detail, index) => index === 0 ? detail : {
    ...detail, amount: "731.30", raw: { ...(detail.raw as Record<string, unknown>), amount: "731.30" },
  });
  const copies = record(ledger, providerAccountKey, details, now);
  assert.equal(copies[0]!.semanticFingerprint, historical.entries[0]!.semanticFingerprint);
  assert.notEqual(copies[1]!.semanticFingerprint, historical.entries[1]!.semanticFingerprint);
  assert.equal(ledger.providerIdentity(providerAccountKey)?.providerAccountKey, providerAccountKey);
  return { identical: historical.entries[0]!.ledgerEntryId, identicalCopy: copies[0]!.ledgerEntryId,
    inconsistent: historical.entries[1]!.ledgerEntryId, inconsistentCopy: copies[1]!.ledgerEntryId };
}
