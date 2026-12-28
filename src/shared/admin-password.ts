import { withinCodePointLimit } from "./text.ts";

export const MIN_ADMIN_PASSWORD_CHARACTERS = 6;
export const MAX_PASSWORD_BYTES = 1024;

export function hasMinimumPasswordLength(value: string): boolean {
  return !withinCodePointLimit(value, MIN_ADMIN_PASSWORD_CHARACTERS - 1);
}
