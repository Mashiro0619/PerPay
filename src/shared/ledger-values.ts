export type LedgerDirection = "CREDIT" | "DEBIT";

/** UTC value of a wall-clock second. Callers supply the offset for their own wire format. */
function calendarSecond(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(text);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return NaN;
  const time = Date.UTC(year, month, day, hour, minute, second);
  const date = new Date(time);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day
    ? time : NaN;
}

/** Alipay query windows require a space separator and whole seconds at UTC+08:00. */
export function providerSecond(text: string): number {
  return text?.[10] === " " ? calendarSecond(text) - 8 * 3_600_000 : NaN;
}

export interface ParsedOccurredAt {
  readonly milliseconds: number;
  readonly precisionMilliseconds: 1 | 10 | 100 | 1_000;
}

/** Ingestion rejects bad fields with a reason. Conflict details instead show their original text. */
export function createLedgerParsers<Rejected>(
  reject: (code: "INVALID_AMOUNT" | "INVALID_TIMESTAMP" | "INVALID_DIRECTION", message: string) => Rejected,
) {
  function parseAmountCents(value: string | null): number | Rejected {
    if (value === null) return reject("INVALID_AMOUNT", "amount is missing");
    const text = value.trim();
    const match = /^[+-]?(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,2}))?$/.exec(text);
    if (!match) return reject("INVALID_AMOUNT", "amount is not a supported CNY decimal");
    const whole = Number(match[1]);
    const fraction = (match[2] ?? "").padEnd(2, "0");
    const cents = whole * 100 + Number(fraction);
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 999_999_999_999) {
      return reject("INVALID_AMOUNT", "amount is outside the supported range");
    }
    return cents;
  }

  function parseDirection(value: string | null): LedgerDirection | Rejected {
    if (value === null) return reject("INVALID_DIRECTION", "direction is missing");
    const normalized = value.trim().toUpperCase();
    if (["CREDIT", "IN", "INCOME", "RECEIVE", "RECEIVED", "收入", "收款", "转入"].includes(normalized)) {
      return "CREDIT";
    }
    if (["DEBIT", "OUT", "EXPENSE", "PAY", "PAID", "支出", "付款", "转出"].includes(normalized)) {
      return "DEBIT";
    }
    return reject("INVALID_DIRECTION", "direction is invalid");
  }

  const precisionByDigits = [1_000, 100, 10, 1] as const;

  function parseOccurredAtWithPrecision(value: string | null): ParsedOccurredAt | Rejected {
    const trimmed = value === null ? "" : value.trim();
    if (!trimmed) return reject("INVALID_TIMESTAMP", "occurred time is missing");
    const calendar = calendarSecond(trimmed.slice(0, 19));
    const suffix = /^(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})?$/.exec(trimmed.slice(19));
    if (!Number.isFinite(calendar) || !suffix) {
      return reject("INVALID_TIMESTAMP", "occurred time is invalid");
    }
    const [, fractionText, offsetText] = suffix;
    if (offsetText ? trimmed[10] !== "T" : calendar < Date.UTC(2000, 0, 1)) {
      return reject("INVALID_TIMESTAMP", "occurred time is invalid");
    }

    // Account-log timestamps without an offset are documented in China Standard Time.
    let offsetMinutes = 8 * 60;
    if (offsetText === "Z") {
      offsetMinutes = 0;
    } else if (offsetText !== undefined) {
      const offsetHour = Number(offsetText.slice(1, 3));
      const offsetMinute = Number(offsetText.slice(4, 6));
      if (offsetHour > 23 || offsetMinute > 59) {
        return reject("INVALID_TIMESTAMP", "occurred time offset is invalid");
      }
      offsetMinutes = (offsetText.startsWith("-") ? -1 : 1) * (offsetHour * 60 + offsetMinute);
    }
    const precisionMilliseconds = precisionByDigits[fractionText?.length ?? 0]!;
    const milliseconds = calendar + Number(fractionText ?? 0) * precisionMilliseconds - offsetMinutes * 60_000;
    if (
      !Number.isSafeInteger(milliseconds) ||
      milliseconds < 0 ||
      !Number.isSafeInteger(milliseconds + precisionMilliseconds)
    ) {
      return reject("INVALID_TIMESTAMP", "occurred time is invalid");
    }
    return Object.freeze({ milliseconds, precisionMilliseconds });
  }

  return { parseAmountCents, parseDirection, parseOccurredAtWithPrecision };
}
