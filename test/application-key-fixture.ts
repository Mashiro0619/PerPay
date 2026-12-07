import { generateKeyPairSync, randomUUID } from "node:crypto";

export const keyMaster = Buffer.alloc(32, 0x41);
export const applicationPair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
export const platformPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const nextPlatformPair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
export const privatePem = applicationPair.privateKey
  .export({ format: "pem", type: "pkcs8" })
  .toString();
export const platformPem = platformPair.publicKey
  .export({ format: "pem", type: "spki" })
  .toString();
export const nextPlatformPem = nextPlatformPair.publicKey
  .export({ format: "pem", type: "spki" })
  .toString();
export const keyAudit = () => ({ actorId: "admin", requestId: randomUUID() });
export const providerInput = (revision: number) => ({
  revision,
  environment: "PRODUCTION" as const,
  app_id: "rotation-test-app",
  private_key: privatePem,
  platform_public_key: platformPem,
  timeout_milliseconds: 8000,
  scan_interval_seconds: 60,
  active_scan_interval_seconds: 8,
  safety_lag_seconds: 10,
  maximum_success_age_seconds: 120,
});
