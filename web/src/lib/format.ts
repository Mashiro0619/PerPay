import { hasMinimumPasswordLength, MAX_PASSWORD_BYTES, MIN_ADMIN_PASSWORD_CHARACTERS } from "../../../src/shared/admin-password.ts";
import { withinUtf8Limit } from "../../../src/shared/text.ts";

export const BUSINESS_TIME_ZONE = "Asia/Shanghai";

export const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const moneyFormatter = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "CNY",
  minimumFractionDigits: 2,
});
const numberFormatter = new Intl.NumberFormat("zh-CN");
const dayOptions = {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
} as const;
const timeOptions = {
  ...dayOptions,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
} as const;
const dayFormatter = new Intl.DateTimeFormat("en-CA", dayOptions);
const timeFormatter = new Intl.DateTimeFormat("zh-CN", timeOptions);

export function money(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "—" : moneyFormatter.format(cents / 100);
}

export function ledgerAmount(
  entry: { amount_cents: number | null; direction: string | null },
  missing?: string,
) {
  if (entry.amount_cents === null && missing) return missing;
  return `${entry.direction === "DEBIT" ? "-" : ""}${money(entry.amount_cents)}`;
}

/** Keep 0% and 100% exclusive to exact endpoints. */
export function formatPercent(part: number, total: number): string {
  if (total <= 0 || part <= 0) return "0%";
  if (part === total) return "100%";
  const percent = (part / total) * 100;
  if (percent < 1) return "<1%";
  if (percent >= 99.5) {
    const rounded = Math.round(percent * 10) / 10;
    return rounded === 100 ? ">99.9%" : `${rounded}%`;
  }
  return `${Math.round(percent)}%`;
}

export function count(value: number): string {
  return numberFormatter.format(value);
}

export function dateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : timeFormatter.format(date);
}

const beijingPartsFormatter = new Intl.DateTimeFormat("en-CA", timeOptions);

function beijingDateParts(date: Date) {
  const fields: Record<string, string> = {};
  for (const { type, value } of beijingPartsFormatter.formatToParts(date)) fields[type] = value;
  const { year, month, day, hour, minute } = fields;
  return {
    year,
    md: `${month}/${day}`,
    ymd: `${year}/${month}/${day}`,
    hm: `${hour === "24" ? "00" : hour}:${minute}`,
  };
}

// Only share the reference clock within one second. This also covers historical
// Beijing offsets with nonzero seconds. Never cache the rows themselves.
type BeijingParts = ReturnType<typeof beijingDateParts>;
let referenceDay: { second: number; today: BeijingParts; yesterday?: BeijingParts } | undefined;

/**
 * Compact timestamp for high-density tables & inbox rails (always in Asia/Shanghai):
 * - Same day: `今天 HH:mm`
 * - Yesterday: `昨天 HH:mm`
 * - Same calendar year: `MM/DD HH:mm`
 * - Earlier/future year: `YYYY/MM/DD HH:mm`
 * Always pair with `preciseDateTime(value)` in `title` for exact second-level lookup.
 */
export function compactDateTime(
  value: string | number | null | undefined,
  now: Date | number = Date.now(),
): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const target = beijingDateParts(date);
  const clock = now instanceof Date ? now : new Date(now);
  const second = Math.floor(clock.getTime() / 1000);
  if (referenceDay?.second !== second) referenceDay = { second, today: beijingDateParts(clock) };
  const { today } = referenceDay;
  if (target.ymd === today.ymd) return `今天 ${target.hm}`;
  referenceDay.yesterday ??= beijingDateParts(new Date(clock.getTime() - 86_400_000));
  if (target.ymd === referenceDay.yesterday.ymd) return `昨天 ${target.hm}`;
  return `${target.year === today.year ? target.md : target.ymd} ${target.hm}`;
}

/** Same-day Beijing time `HH:mm:ss` when sharing date with a baseline timestamp. */
export function compactTimelineTime(
  value: string | number | null | undefined,
  reference: string | number | null | undefined,
): string {
  const full = preciseDateTime(value);
  if (full === "—" || reference === null || reference === undefined) return full;
  const d = new Date(value as string | number);
  const r = new Date(reference);
  if (Number.isNaN(r.getTime())) return full;
  return dayFormatter.format(d) === dayFormatter.format(r) ? full.slice(11) : full;
}

/** Exact signed currency delta label without float noise (e.g. `+¥0.02`, `-¥1.00`, `¥0.00`). */
export function signedMoneyDelta(cents: number): string {
  if (cents === 0) return "¥0.00";
  return `${cents > 0 ? "+" : "-"}${money(Math.abs(cents))}`;
}

/** Platform-aware keyboard shortcut label (unified across sidebar, DirtyBar & tooltips). */
export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function shortcutLabel(key: string): string {
  const upper = key.toUpperCase();
  return isApplePlatform() ? `⌘${upper}` : `Ctrl ${upper}`;
}

const preciseTimeFormatter = new Intl.DateTimeFormat("zh-CN", { ...timeOptions, second: "2-digit" });

/** Record details show times to the second; lists keep minutes. */
export function preciseDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : preciseTimeFormatter.format(date);
}

export function shortId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 20 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

export function parseAmount(value: string, maximumCents = 10_000): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
    throw new Error("请输入正确的人民币金额，最多保留两位小数。");
  }
  const [whole, fraction = ""] = value.trim().split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 1 || cents > maximumCents) {
    throw new Error(`金额须介于 ¥0.01 和 ${money(maximumCents)} 之间。`);
  }
  return cents;
}

export { MIN_ADMIN_PASSWORD_CHARACTERS };

export function validatePassword(password: string): string | null {
  if (!hasMinimumPasswordLength(password)) return `密码至少需要 ${MIN_ADMIN_PASSWORD_CHARACTERS} 个字符。`;
  if (!withinUtf8Limit(password, MAX_PASSWORD_BYTES)) return "密码内容过长，请缩短后重试。";
  if (/[\ud800-\udfff]/u.test(password)) return "密码包含不支持的特殊字符，请重新输入。";
  return null;
}

export const resourceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function safeCheckoutUrl(value: string): string | null {
  try {
    const url = new URL(value, window.location.origin);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      /^\/checkout\/pct1_[A-Za-z0-9_-]{43}$/.test(url.pathname) &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function backupIntervalLabel(seconds: number): string {
  if (seconds === 86400) return "每天";
  if (seconds === 3600) return "每小时";
  return "每 " + durationLabel(seconds);
}

export function durationLabel(seconds: number): string {
  if (seconds > 0 && seconds % 86400 === 0) return seconds / 86400 + " 天";
  if (seconds > 0 && seconds % 3600 === 0) return seconds / 3600 + " 小时";
  if (seconds > 0 && seconds % 60 === 0) return seconds / 60 + " 分钟";
  return seconds + " 秒";
}
