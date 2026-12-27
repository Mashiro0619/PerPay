// A Unicode code point occupies one or two UTF-16 code units. Only the
// ambiguous range needs iteration. Count lone surrogates like Array.from.
export function withinCodePointLimit(value: string, max: number): boolean {
  return value.length <= max || (value.length <= 2 * max && Array.from(value).length <= max);
}
