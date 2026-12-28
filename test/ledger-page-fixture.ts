// SPDX-License-Identifier: MIT
import type { AccountLogDetail } from "../src/infrastructure/alipay/types.ts";
import type { LedgerEntry, RecordPageResult, StartIngestRunInput } from "../src/ledger/model.ts";
import type { LedgerStore } from "../src/ledger/store.ts";

export function formatProviderTimestamp(milliseconds: number): string {
  const local = new Date(milliseconds + 8 * 60 * 60 * 1_000);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ` +
    `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
}

type Sample = {
  externalEventId: string;
  amountCents: number;
  occurredAt: number;
  direction: "CREDIT" | "DEBIT";
  includeDirectionInEvidence?: boolean;
};

/** Repeated observations use the same detail but start a fresh run with their own trace and clock. */
export function ledgerPage(
  store: LedgerStore,
  window: Pick<StartIngestRunInput, "start" | "end" | "providerAccountKey">,
  { externalEventId, amountCents, occurredAt, direction, includeDirectionInEvidence }: Sample,
) {
  const occurredAtText = formatProviderTimestamp(occurredAt);
  const amount = (amountCents / 100).toFixed(2);
  const detail: AccountLogDetail = {
    raw: {
      account_log_id: externalEventId,
      amount,
      direction,
      occurred_at: occurredAtText,
    },
    accountLogId: externalEventId,
    occurredAt: occurredAtText,
    amount,
    direction,
    alipayOrderNo: `platform-${externalEventId}`,
    merchantOrderNo: null,
    transMemo: null,
    otherAccount: null,
  };
  const body = JSON.stringify({
    external_event_id: externalEventId,
    amount,
    ...(includeDirectionInEvidence ? { direction } : {}),
  });
  return (startedAt: number, observedAt: number, traceId = `trace-${externalEventId}`) => {
    const run = store.startIngestRun({ ...window, pageSize: 1, now: startedAt });
    return store.recordPage({
      ingestRunId: run.ingestRunId,
      page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [detail] },
      evidence: {
        httpStatus: 200,
        headers: { "alipay-request-id": traceId },
        body,
        traceId,
        signatureVerified: true,
      },
      now: observedAt,
    });
  };
}

export function createdEntry(recorded: RecordPageResult): LedgerEntry {
  const normalized = recorded.normalized[0];
  if (!normalized || normalized.kind !== "created") {
    throw new Error(`expected a created ledger entry, received ${normalized?.kind ?? "missing"}`);
  }
  return normalized.entry;
}
