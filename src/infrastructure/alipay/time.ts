/** UTC value of a wall-clock second. Callers supply the offset for their own wire format. */
export function calendarSecond(text: string): number {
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
