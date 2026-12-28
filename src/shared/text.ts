// A Unicode code point occupies one or two UTF-16 code units.
export function withinCodePointLimit(value: string, max: number): boolean {
  if (value.length <= max) return true;
  if (value.length > 2 * max) return false;

  // Each valid pair lowers the upper bound by one. Lone surrogates still count.
  let count = value.length;
  for (let i = 0; i + 1 < value.length; i++) {
    if (value.codePointAt(i)! <= 0xffff) continue;
    if (--count <= max) return true;
    i++;
  }
  return false;
}
