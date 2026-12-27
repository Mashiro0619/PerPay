import { withinCodePointLimit } from "../shared/text.ts";

// Pair each check with its public validation message. Fields apply them in
// contract order, and store callers can run the same predicates without Zod.
export const noOuterWhitespace = [
  (value: string) => value === value.trim(),
  "must not contain leading or trailing whitespace",
] as const;

export const noControlCharacters = [
  (value: string) => !/\p{Cc}/u.test(value),
  "must not contain control characters",
] as const;

export const wellFormedText = [
  (value: string) => value.isWellFormed(),
  "must contain only valid Unicode characters",
] as const;

export function characterLimit(max: number) {
  return [
    (value: string) => withinCodePointLimit(value, max),
    `must contain at most ${max} Unicode characters`,
  ] as const;
}

export function byteLimit(max: number) {
  return [
    (value: string) => Buffer.byteLength(value, "utf8") <= max,
    `must contain at most ${max} UTF-8 bytes`,
  ] as const;
}
