import { sha256 } from "../infrastructure/evidence.ts";

export const COLLECTION_PROFILE_FINGERPRINT_VERSION = 2;
export { MAX_COLLECTION_CODE_PAYLOAD_BYTES } from "../shared/collection-code.ts";

export function fingerprintCollectionCodeProfile(
  codePayload: string,
  providerAccountKey = "primary",
): {
  readonly payloadFingerprint: string;
  readonly profileFingerprint: string;
} {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(providerAccountKey)) {
    throw new RangeError("collection profile provider account key is invalid");
  }
  const payloadFingerprint = sha256(codePayload);
  const profileFingerprint = sha256(JSON.stringify([
    `perpay:collection-profile:v${COLLECTION_PROFILE_FINGERPRINT_VERSION}`,
    ["provider_account_key", providerAccountKey],
    ["payload_sha256", payloadFingerprint],
    ["evidence_policy", "UNIQUE_AMOUNT_AUTO"],
  ]));
  return { payloadFingerprint, profileFingerprint };
}
