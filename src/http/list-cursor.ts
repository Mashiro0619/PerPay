import { createHash } from "node:crypto";
import { ListQueryError, type ListPosition } from "../shared/list-query.ts";

const PREFIX = "perpay:list:v1";
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function cursorFingerprint(binding: unknown): string {
  return createHash("sha256").update(JSON.stringify(binding)).digest("hex");
}

export function encodeCursorParts(parts: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(parts)).toString("base64url");
}

/** Only a raw legacy text cursor yields undefined. JSON null is not a legacy cursor. */
export function decodeCursorParts(value: string, maximum: number, invalid: () => ListQueryError): unknown {
  if (value.length > maximum || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw invalid();
  try {
    const text = utf8.decode(bytes);
    return text.startsWith("perpay:") ? undefined : JSON.parse(text);
  } catch {
    throw invalid();
  }
}

export function encodeListCursor(
  resource: string,
  binding: unknown,
  position: ListPosition | null,
): string | null {
  return position
    ? encodeCursorParts([PREFIX, resource, cursorFingerprint(binding), position.value, position.keys])
    : null;
}
/** A null result denotes an old textual cursor. Its resource-specific decoder still validates it. */
export function decodeListCursor(
  value: string,
  resource: string,
  binding: unknown,
  valueType: "number" | "string",
  keyCount = 1,
): ListPosition | null {
  const invalid = () => new ListQueryError("分页游标无效或不属于当前查询");
  const parts = decodeCursorParts(value, 2048, invalid);
  if (parts === undefined) return null;
  if (
    !Array.isArray(parts) ||
    parts.length !== 5 ||
    parts[0] !== PREFIX ||
    parts[1] !== resource ||
    parts[2] !== cursorFingerprint(binding) ||
    (parts[3] !== null &&
      (typeof parts[3] !== valueType ||
        (valueType === "number" &&
          (!Number.isSafeInteger(parts[3]) || parts[3] < 0)) ||
        (valueType === "string" && parts[3].length > 512))) ||
    !Array.isArray(parts[4]) ||
    parts[4].length !== keyCount ||
    parts[4].some(
      (key: unknown) =>
        typeof key !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(key),
    )
  )
    throw invalid();
  return { value: parts[3], keys: parts[4] };
}
