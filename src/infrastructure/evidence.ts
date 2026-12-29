// SPDX-License-Identifier: MIT
import { hash } from "node:crypto";

export function sha256(bytes: string | Uint8Array): string {
  return hash("sha256", bytes, "hex");
}

/** Hash the exact JSON stored for a versioned evidence object. */
export function encodeEvidence(value: Readonly<Record<string, unknown>>) {
  const json = JSON.stringify(value);
  return { json, fingerprint: sha256(json) };
}
