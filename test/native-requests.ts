// SPDX-License-Identifier: MIT
import { signApiRequest, apiKeyId, type ApiRequestToSign } from "../src/security/api-signature.ts";
import { fingerprintApiSecret } from "../src/identity/service.ts";

/** HTTP fixtures either seed the database with private key bytes or return a complete issued credential. */
export function signFixtureRequest(request: Omit<ApiRequestToSign, "secret" | "keyId"> & { secret: string | Buffer }) {
  const supplied = typeof request.secret === "string" ? request.secret : request.secret.toString("base64url");
  const seed = supplied.replace(/^pp_api_/, "");
  return signApiRequest({ ...request, secret: "pp_api_" + seed, keyId: apiKeyId(fingerprintApiSecret(seed)) });
}
