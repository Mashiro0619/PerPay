// SPDX-License-Identifier: MIT
// Persisted namespace: the older singleton service generated primary/source:
// identities. Keep this distinction when ordering migrated ledger generations.
export const ALIPAY_ACCOUNT_GENERATION_PREFIX = "alipay:";

export type ProviderEnvironment = "PRODUCTION" | "SANDBOX";
export const PRODUCTION_PROVIDER_ENDPOINT = "https://openapi.alipay.com" as const;
export const SANDBOX_PROVIDER_ENDPOINT =
  "https://openapi-sandbox.dl.alipaydev.com" as const;

export function providerEndpoint(environment: ProviderEnvironment) {
  return environment === "PRODUCTION"
    ? PRODUCTION_PROVIDER_ENDPOINT
    : SANDBOX_PROVIDER_ENDPOINT;
}
