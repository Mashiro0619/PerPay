import { isUtf8 } from "node:buffer";

export type StrictJsonErrorCode = "INVALID_UTF8" | "INVALID_JSON" | "DUPLICATE_KEY" | "TOO_DEEP";

export class StrictJsonError extends Error {
  readonly code: StrictJsonErrorCode;

  constructor(code: StrictJsonErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StrictJsonError";
    this.code = code;
  }
}

export function parseStrictJson(bytes: Uint8Array, maximumDepth = 64): unknown {
  return parseStrictJsonDocument(bytes, maximumDepth).value;
}

/** Keep the exact validated source when callers also need the original document. */
export function parseStrictJsonDocument(bytes: Uint8Array, maximumDepth = 64): { text: string; value: unknown } {
  if (!(bytes instanceof Uint8Array) || !isUtf8(bytes)) {
    throw new StrictJsonError("INVALID_UTF8", "JSON must use valid UTF-8");
  }
  const text = Buffer.from(bytes).toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new StrictJsonError("INVALID_JSON", "request body is not valid JSON", { cause: error });
  }
  checkStructure(text, maximumDepth);
  return { text, value };
}

// JSON.parse has validated the grammar. Read the source for duplicate names
// (which disappear from the parsed object) and the depth of each value.
function checkStructure(text: string, maximumDepth: number): void {
  if (!Number.isInteger(maximumDepth) || maximumDepth < 1 || maximumDepth > 256) {
    throw new RangeError("maximum JSON depth must be an integer from 1 to 256");
  }

  const parents: (Set<string> | undefined)[] = []; // Arrays have no keys.
  let pendingKeys: Set<string> | undefined;
  for (let i = 0; i < text.length; i++) {
    const token = text[i];
    if (token === "}" || token === "]") {
      parents.pop();
      pendingKeys = undefined;
      continue;
    }
    if (token === ",") {
      pendingKeys = parents.at(-1);
      continue;
    }
    if (token === ":" || text.charCodeAt(i) <= 32) continue;

    if (!pendingKeys && parents.length >= maximumDepth) {
      throw new StrictJsonError("TOO_DEEP", "JSON exceeds the maximum nesting depth");
    }
    if (token === "{") {
      pendingKeys = new Set();
      parents.push(pendingKeys);
    } else if (token === "[") {
      parents.push(undefined);
    } else if (token === '"') {
      const start = ++i;
      let escaped = false;
      for (; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") {
          escaped = true;
          i++;
        }
      }
      if (!pendingKeys) continue;
      const key = escaped ? JSON.parse(text.slice(start - 1, i + 1)) as string : text.slice(start, i);
      if (pendingKeys.has(key)) {
        throw new StrictJsonError("DUPLICATE_KEY", `JSON object contains duplicate key ${JSON.stringify(key)}`);
      }
      pendingKeys.add(key);
      pendingKeys = undefined;
    } else {
      // Numbers, booleans and null consume one level, regardless of their length.
      while (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next === 44 || next === 125 || next === 93) break; // , } ]
        i++;
      }
    }
  }
}
