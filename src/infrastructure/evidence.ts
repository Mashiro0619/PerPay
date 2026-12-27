// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";

/** Hash the exact JSON stored for a versioned evidence object. */
export function encodeEvidence(value: Readonly<Record<string, unknown>>) {
  const json = JSON.stringify(value);
  return { json, fingerprint: createHash("sha256").update(json, "utf8").digest("hex") };
}
