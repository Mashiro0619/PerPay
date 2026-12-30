import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../src/config.ts";
import type { createApp } from "../src/http/app.ts";
import { AppDatabase } from "../src/database/database.ts";
import { IdentityTransaction } from "../src/database/identity-store.ts";
import { fingerprintApiSecret, IdentityService } from "../src/identity/service.ts";
import { ensurePrivateDirectory, PRIVATE_FILE_MODE } from "../src/infrastructure/storage/permissions.ts";
import { normalizeProviderIdentity } from "../src/ledger/model.ts";
import { OrderService } from "../src/orders/service.ts";
import {
  parsePlatformPublicKey,
  parseProviderApplicationPrivateKey,
  providerEndpoint,
  publicKeyFingerprint,
  RuntimeSecretCipher,
  RuntimeSettingsService,
  RuntimeSettingsStore,
} from "../src/settings/index.ts";
import { SiteSecretCipher } from "../src/sites/crypto.ts";

const MASTER_KEY = "0123456789abcdef".repeat(4);
const applicationKeys = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const platformKeys = generateKeyPairSync("rsa", { modulusLength: 2_048 });
export const TEST_APPLICATION_PRIVATE_KEY = applicationKeys.privateKey
  .export({ format: "pem", type: "pkcs8" })
  .toString();
export const TEST_PLATFORM_PUBLIC_KEY = platformKeys.publicKey
  .export({ format: "pem", type: "spki" })
  .toString();

export const HTTP_TEST_ADMIN_PASSWORD = "a-secure-local-password";
export const PUBLIC_ORIGIN = "http://localhost:6190";

export interface SessionAuth {
  cookie: string;
  csrfToken: string;
}

export async function loginResponse(app: ReturnType<typeof createApp>) {
  const response = await app.request("/api/admin/v1/session/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin: PUBLIC_ORIGIN },
    body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
  });
  assert.equal(response.status, 200);
  return response;
}

export async function login(app: ReturnType<typeof createApp>): Promise<SessionAuth> {
  const response = await loginResponse(app);
  const cookies = response.headers.getSetCookie();
  const sessionCookie = cookies.find((value) => value.startsWith("perpay_session="));
  const csrfCookie = cookies.find((value) => value.startsWith("perpay_csrf="));
  assert.ok(sessionCookie);
  assert.ok(csrfCookie);
  const body = await responseData<{ csrf_token: string }>(response);
  return {
    cookie: [sessionCookie, csrfCookie].map((value) => value.split(";", 1)[0]).join("; "),
    csrfToken: body.csrf_token,
  };
}

export function adminHeaders(auth: SessionAuth): Record<string, string> {
  return {
    "content-type": "application/json",
    cookie: auth.cookie,
    origin: PUBLIC_ORIGIN,
    "x-csrf-token": auth.csrfToken,
  };
}

export async function responseData<T>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}

export async function responseErrorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

export function readyPaymentRuntime(now: number) {
  const healthy = () => ({
    enabled: true,
    state: "healthy" as const,
    inFlight: false,
    lastAttemptAt: now,
    lastSuccessAt: now,
    lastErrorCode: null,
    consecutiveFailures: 0,
  });
  return {
    ledgerHealth: healthy,
    reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }),
  };
}

export interface ConfiguredHttpOptions {
  readonly directory: string;
  readonly apiSecret: string | null;
  readonly collectionCodePayload: string;
  readonly publicUrl?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
  readonly identityClock?: (() => number) | undefined;
  readonly initializeEpay?: boolean | undefined;
}

// A fixed business scenario shares only the bytes of a closed installation
// (including its instance ID and initial keys) within a single test process.
// Setup, migration and distinct-installation tests use createConfiguredHttpServices.
export function configuredHttpScenario({
  apiSecret, collectionCodePayload, freezeIdentityClock = false,
}: Pick<ConfiguredHttpOptions, "apiSecret" | "collectionCodePayload"> & { freezeIdentityClock?: boolean }) {
  const options = { apiSecret, collectionCodePayload };
  let snapshot: Promise<Buffer> | undefined;

  async function seed() {
    const temp = mkdtempDisposableSync(join(tmpdir(), "perpay-http-seed-"));
    try {
      const { database, config } = await createConfiguredHttpServices({ ...options, directory: temp.path });
      database.close();
      // The last connection must have checkpointed every committed WAL page.
      assert.ok(!existsSync(config.databasePath + "-wal"));
      return readFileSync(config.databasePath);
    } finally {
      temp.remove();
    }
  }

  return async () => {
    snapshot ??= seed().catch((error) => {
      snapshot = undefined;
      throw error;
    });
    const bytes = await snapshot;
    const temp = mkdtempDisposableSync(join(tmpdir(), "perpay-http-scenario-"));
    try {
      const baseTime = Date.now();
      const identityClock = freezeIdentityClock ? () => baseTime : Date.now;
      const input = { ...options, directory: temp.path, identityClock };
      const config = fixtureConfig(input);
      ensurePrivateDirectory(config.dataDir);
      writeFileSync(config.databasePath, bytes, { flag: "wx", mode: PRIVATE_FILE_MODE });
      const services = await openFixture(config, input, "reopen");
      return {
        baseTime,
        directory: temp.path,
        services,
        close() {
          try {
            services.database.close();
          } finally {
            temp.remove();
          }
        },
      };
    } catch (error) {
      temp.remove();
      throw error;
    }
  };
}

function fixtureConfig(options: ConfiguredHttpOptions) {
  return loadConfig({
    PERPAY_MASTER_KEY: MASTER_KEY,
    PERPAY_DATA_DIR: join(options.directory, "data"),
    PERPAY_BACKUP_DIR: join(options.directory, "backups"),
    PERPAY_PUBLIC_URL: options.publicUrl ?? PUBLIC_ORIGIN,
    ...options.environment,
  });
}

/** Seed a modern multi-site, multi-account database directly on the current schema. */
export function createConfiguredHttpServices(options: ConfiguredHttpOptions) {
  return openFixture(fixtureConfig(options), options, "setup");
}

async function openFixture(
  config: ReturnType<typeof loadConfig>, options: ConfiguredHttpOptions, mode: "setup" | "reopen",
) {
  const database = await AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
  try {
    const identity = new IdentityService(database, options.identityClock ?? Date.now);
    await identity.initialize();
    if (mode === "setup") await identity.setupAdmin(HTTP_TEST_ADMIN_PASSWORD);
    const settingsStore = new RuntimeSettingsStore(database, config.masterKey);
    const settings = new RuntimeSettingsService({ store: settingsStore });
    settings.initialize();
    if (mode === "setup") seedSite(options, config, database, settingsStore);

    const accountStore = settingsStore.accountStore()!;
    const sites = settingsStore.siteStore()!;
    const account = accountStore.view("default");
    const orders = new OrderService(
      database, () => settings.instanceSnapshot(), undefined, sites, "default",
      { accounts: () => accountStore.snapshots() },
    );
    orders.initialize();
    return { config, database, identity, settingsStore, settings, orders, sites, accountStore, account };
  } catch (error) {
    database.close();
    throw error;
  }
}

function seedSite(
  options: ConfiguredHttpOptions,
  config: ReturnType<typeof loadConfig>,
  database: AppDatabase,
  settingsStore: RuntimeSettingsStore,
) {
  settingsStore.saveCollectionPolicy({
    revision: 0,
    timeout_milliseconds: 8_000,
    scan_interval_seconds: 10,
    active_scan_interval_seconds: 10,
    minimum_scan_interval_seconds: 10,
    safety_lag_seconds: 10,
    maximum_success_age_seconds: 60,
  }, audit("policy"));
  const sites = settingsStore.siteStore()!;
  const epay = settingsStore.epayStore()!;

  const now = Date.now();
  const providerKey = "primary";
  const appId = "2026000000000001";
  const providerIdentity = normalizeProviderIdentity({
    providerAccountKey: providerKey,
    providerKind: "alipay",
    endpoint: providerEndpoint("PRODUCTION"),
    externalAccountId: appId,
  });
  const appKey = parseProviderApplicationPrivateKey(TEST_APPLICATION_PRIVATE_KEY);
  const platformKey = parsePlatformPublicKey(TEST_PLATFORM_PUBLIC_KEY);
  const platformFingerprint = publicKeyFingerprint(platformKey.publicKey);
  const accountCipher = new RuntimeSecretCipher(config.masterKey, database.instanceId());
  const encPrivate = accountCipher.encrypt("alipay:default:private_key", 1, appKey.privateKeyPem);
  const encPublic = accountCipher.encrypt("alipay:default:public_key", 1, platformKey.publicKeyPem);

  const defaults = sites.defaults().policy;
  const siteConfig = {
    name: "默认网站",
    accepting_orders: true,
    notifications_enabled: false,
    notification_origin: null,
    return_origin: null,
    collection: { mode: "FIXED", accounts: [{ account_id: "default", weight: 1 }] },
    policy: {
      ...defaults,
      orders: {
        ...defaults.orders,
        order_ttl_seconds: 300,
        allow_zero_amount_offset: false,
        amount_offset_maximum_cents: 99,
        amount_reuse_cooldown_seconds: 600,
        pending_order_limit: null,
      },
    },
  };

  database.write((connection) => {
    connection.prepare(
      "INSERT INTO provider_account_bindings VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      providerKey,
      providerIdentity.providerKind,
      providerIdentity.endpoint,
      providerIdentity.externalAccountId,
      providerIdentity.identityFingerprintVersion,
      providerIdentity.identityFingerprint,
      now,
    );
    connection.prepare(
      `INSERT INTO provider_account_activations(
         activation_id, sequence, provider_account_key,
         previous_provider_account_key, activated_at, reason
       ) VALUES (?, 1, ?, NULL, ?, 'CONFIG_SYNC')`,
    ).run(randomUUID(), providerKey, now);
    connection.prepare(
      `INSERT INTO alipay_accounts(account_id, revision, name, enabled, code_payload, environment, app_id, provider_account_key, created_at, updated_at)
       VALUES ('default', 0, '默认收款账号', 1, ?, 'PRODUCTION', ?, ?, ?, ?)`,
    ).run(options.collectionCodePayload, appId, providerKey, now, now);
    connection.prepare(
      "INSERT INTO alipay_account_generations VALUES (?, 'default', ?)",
    ).run(providerKey, now);
    connection.prepare(
      "INSERT INTO alipay_account_secrets VALUES ('default', 'private_key', 1, ?, ?, ?, ?, ?, ?)",
    ).run(
      encPrivate.cipherVersion,
      encPrivate.nonce,
      encPrivate.ciphertext,
      encPrivate.authenticationTag,
      appKey.fingerprint,
      now,
    );
    connection.prepare(
      "INSERT INTO alipay_account_secrets VALUES ('default', 'public_key', 1, ?, ?, ?, ?, ?, ?)",
    ).run(
      encPublic.cipherVersion,
      encPublic.nonce,
      encPublic.ciphertext,
      encPublic.authenticationTag,
      platformFingerprint,
      now,
    );

    new IdentityTransaction(connection).ensureApiClientIdentity("default", now);
    connection
      .prepare(
        "INSERT INTO sites(client_id, revision, configuration, created_at, updated_at, deleted_at) VALUES ('default', 0, ?, ?, ?, NULL)",
      )
      .run(JSON.stringify(siteConfig), now, now);
    connection
      .prepare(
        "INSERT INTO site_api_client_ids(api_client_id, client_id, is_current, created_at) VALUES ('default', 'default', 1, ?)",
      )
      .run(now);
    if (options.initializeEpay !== false) {
      epay.initializeSite(connection, "default", audit("epay"), now);
    }
    if (options.apiSecret !== null) {
      const fingerprint = fingerprintApiSecret(options.apiSecret);
      const encrypted = new SiteSecretCipher(config.masterKey, database.instanceId()).encrypt(
        "default",
        "api_secret",
        1,
        options.apiSecret,
      );
      connection
        .prepare(
          `INSERT INTO site_secrets(
             client_id, secret_name, secret_version, cipher_version, nonce,
             ciphertext, authentication_tag, secret_fingerprint, updated_at
           ) VALUES ('default', 'api_secret', 1, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          encrypted.cipherVersion,
          encrypted.nonce,
          encrypted.ciphertext,
          encrypted.authenticationTag,
          fingerprint,
          now,
        );
      new IdentityTransaction(connection).syncApiClient("default", fingerprint, now);
    }
  });
}

function audit(suffix: string) {
  return {
    actorId: "admin",
    requestId: `http-fixture-${suffix}`,
    remoteAddressHash: "0".repeat(64),
  };
}
