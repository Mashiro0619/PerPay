import { createLedgerParsers } from "../../../src/shared/ledger-values";
import type { LedgerConflictDetail } from "@/api/client";
import { money, preciseDateTime } from "@/lib/format";

export interface ConflictComparisonRow {
  readonly name: string;
  readonly incoming: string | null;
  readonly existing: string | null;
  readonly differs: boolean;
  readonly invalid: boolean;
  readonly identifier?: boolean;
}

const fields = createLedgerParsers(() => null);

export function comparisonAmount(value: string | null | undefined) {
  return fields.parseAmountCents(value ?? null);
}

export function comparisonDirection(value: string | null | undefined) {
  return fields.parseDirection(value ?? null);
}

export function comparisonTime(value: string | null | undefined) {
  const parsed = fields.parseOccurredAtWithPrecision(value ?? null);
  return parsed && { milliseconds: parsed.milliseconds, precision: parsed.precisionMilliseconds };
}

function signedAmount(cents: number, debit: boolean) {
  return debit ? `-${money(cents)}` : money(cents);
}

const directionLabels = { CREDIT: "收入", DEBIT: "支出" };

export function buildConflictComparison(detail: LedgerConflictDetail): ConflictComparisonRow[] {
  const { incoming_event: event, existing_ledger_entry: entry } = detail;
  const type = detail.conflict.conflict_type;
  // A rejected field must remain verbatim even if the text alone could be parsed.
  const cents = type === "INVALID_AMOUNT" ? null : comparisonAmount(event?.amount_text);
  const direction = type === "INVALID_DIRECTION" ? null : comparisonDirection(event?.direction_text);
  const time = type === "INVALID_TIMESTAMP" ? null : comparisonTime(event?.occurred_at_text);
  const debit = direction ? direction === "DEBIT" : event?.amount_text?.trimStart().startsWith("-") === true;
  const existingTime = entry && Date.parse(entry.occurred_at);
  const showMs = (entry?.occurred_at_precision_milliseconds ?? 1000) < 1000 || (time?.precision ?? 1000) < 1000;

  function timestamp(milliseconds: number) {
    const text = preciseDateTime(milliseconds);
    return showMs && Number.isFinite(milliseconds)
      ? `${text}.${String(new Date(milliseconds).getMilliseconds()).padStart(3, "0")}`
      : text;
  }

  const rows: ConflictComparisonRow[] = [
    {
      name: "支付宝交易金额",
      incoming: cents === null ? event?.amount_text ?? null : signedAmount(cents, debit),
      existing: entry && signedAmount(entry.amount_cents, entry.direction === "DEBIT"),
      differs: entry ? cents !== entry.amount_cents : type === "INVALID_AMOUNT",
      invalid: type === "INVALID_AMOUNT" || (event?.amount_text != null && cents === null),
    },
    {
      name: "收支方向",
      incoming: direction ? directionLabels[direction] : event?.direction_text ?? null,
      existing: entry && directionLabels[entry.direction],
      differs: entry ? direction !== entry.direction : type === "INVALID_DIRECTION",
      invalid: type === "INVALID_DIRECTION" || (event?.direction_text != null && !direction),
    },
    {
      name: "支付宝交易时间",
      incoming: time ? timestamp(time.milliseconds) : event?.occurred_at_text ?? null,
      existing: existingTime === null ? null : timestamp(existingTime),
      differs: entry ? time?.milliseconds !== existingTime : type === "INVALID_TIMESTAMP",
      invalid: type === "INVALID_TIMESTAMP" || (event?.occurred_at_text != null && !time),
    },
  ];

  if (time && entry) {
    const precision = (ms: number) => ms === 1000 ? "1 秒" : `${ms} 毫秒`;
    rows.push({
      name: "时间精度",
      incoming: precision(time.precision),
      existing: precision(entry.occurred_at_precision_milliseconds),
      differs: time.precision !== entry.occurred_at_precision_milliseconds,
      invalid: false,
    });
  }

  for (const [key, name, identifier] of [
    ["external_event_id", "外部流水号", true],
    ["alipay_order_no", "支付宝业务号", true],
    ["merchant_order_no", "商户订单号", true],
    ["other_account", "对方账户", false],
    ["trans_memo", "备注", false],
  ] as const) {
    const incoming = event?.[key] ?? null;
    const existing = entry?.[key] ?? null;
    const invalid = key === "external_event_id" && type === "MISSING_EXTERNAL_ID";
    rows.push({
      name,
      incoming,
      existing,
      differs: invalid || (!!entry && incoming !== existing),
      invalid,
      ...(identifier && { identifier }),
    });
  }
  return rows.filter((row) => row.incoming !== null || row.existing !== null || row.differs);
}
