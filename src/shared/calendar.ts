// Date.UTC normalizes invalid dates and maps years 0–99 to 1900–1999.
// Use one-based calendar months and leave timezone offsets to each wire format.
export function utcMilliseconds(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) ||
      !Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(second)) return NaN;
  if ((year >= 0 && year < 100) || month < 1 || month > 12 || day < 1 || day > 31 ||
      hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return NaN;
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  // Every month contains days 1–28. Check for rollover on days 29–31.
  return day <= 28 || new Date(time).getUTCDate() === day ? time : NaN;
}
