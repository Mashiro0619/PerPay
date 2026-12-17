import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";

import { AlipayAccountStore } from "../alipay-accounts/store.ts";
import { auditChanges, type AuditChange } from "../audit/context.ts";
import type { AppDatabase } from "../database/database.ts";
import { IdentityTransaction } from "../database/identity-store.ts";
import { EpayStore } from "../epay/store.ts";
import { collectionCodeError } from "../shared/collection-code.ts";
import { SiteStore } from "../sites/store.ts";
import { readAdminAccess, type AdminAccess, type AdminAccessInput } from "./admin-access.ts";
import { collectionPolicyInputSchema, type CollectionPolicyInput } from "./collection-policy.ts";
import { RuntimeSecretCipher } from "./crypto.ts";
import { ensureRuntimeMasterKeyGuard } from "./master-key-guard.ts";
import {
  API_CLIENT_ID,
  isProductionProvider,
  type AdvancedSettingsInput,
  type BackupSettingsInput,
  type DashboardChartType,
  type DisplaySettings,
  type InstanceDisplayInput,
  type InstanceRuntimeSettingsSnapshot,
  type RuntimeSettingsStatus,
} from "./model.ts";

export type PaymentSettingsSnapshot = InstanceRuntimeSettingsSnapshot;

const SETTINGS_AUDIT_FIELDS = [
  "admin_access",
  "provider_timeout_milliseconds",
  "provider_scan_interval_milliseconds",
  "provider_minimum_scan_interval_milliseconds",
  "provider_active_scan_interval_milliseconds",
  "provider_safety_lag_milliseconds",
  "provider_maximum_success_age_milliseconds",
  "checkout_key_rotation_days",
  "checkout_terminal_observation_seconds",
  "backup_interval_seconds",
  "backup_keep_count",
  "system_name",
  "checkout_not_found_detail",
  "dashboard_chart_type",
] as const;

const settingsAuditSnapshots = new AsyncLocalStorage<{
  connection: DatabaseSync;
  before: Record<string, unknown>;
}>();

function settingsAuditView(connection: DatabaseSync): Record<string, unknown> {
  const row = connection.prepare("SELECT * FROM runtime_configuration WHERE singleton_key = 1").get() ?? {};
  const view: Record<string, unknown> = Object.fromEntries(
    SETTINGS_AUDIT_FIELDS.map((field) => [field, row[field] ?? null]),
  );
  if (typeof view.admin_access === "string") view.admin_access = JSON.parse(view.admin_access);
  return view;
}

function settingsChanges(connection: DatabaseSync): AuditChange[] {
  const snapshot = settingsAuditSnapshots.getStore();
  return snapshot?.connection === connection
    ? auditChanges(snapshot.before, settingsAuditView(connection), SETTINGS_AUDIT_FIELDS)
    : [];
}

interface ConfigurationRow {
  readonly revision: bigint | number;
  readonly payment_revision: bigint | number;
  readonly checkout_key_rotation_days: bigint | number;
  readonly checkout_terminal_observation_seconds: bigint | number;
  readonly backup_interval_seconds: bigint | number;
  readonly backup_keep_count: bigint | number;
  readonly system_name: string;
  readonly checkout_not_found_detail: string | null;
  readonly dashboard_chart_type: DashboardChartType | "LINE";
  readonly updated_at: bigint | number;
}

export interface SettingsAuditContext {
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
}

export class SettingsError extends Error {
  readonly code:
    | "settings_revision_conflict"
    | "settings_not_configured"
    | "provider_application_key_missing"
    | "provider_switch_blocked"
    | "provider_application_key_rotation_not_supported"
    | "provider_application_key_change_pending"
    | "provider_application_key_change_conflict"
    | "provider_application_key_verification_failed";

  constructor(code: SettingsError["code"], message: string) {
    super(message);
    this.name = "SettingsError";
    this.code = code;
  }
}

export class RuntimeSettingsStore {
  readonly #database: AppDatabase;
  readonly #cipher: RuntimeSecretCipher;
  readonly #sites: SiteStore;
  readonly #accounts: AlipayAccountStore;
  readonly #epay: EpayStore;

  constructor(database: AppDatabase, masterKey: Uint8Array) {
    this.#database = database;
    this.#cipher = new RuntimeSecretCipher(masterKey, database.instanceId());
    this.#sites = new SiteStore(database, masterKey);
    this.#accounts = new AlipayAccountStore(database, masterKey);
    this.#epay = new EpayStore(database, masterKey);
  }

  siteStore(): SiteStore | null {
    return this.#database.read(hasSiteSchema) ? this.#sites : null;
  }

  accountStore(): AlipayAccountStore | null {
    return this.#accounts.available() ? this.#accounts : null;
  }

  epayStore(): EpayStore | null {
    return this.#epay.available() ? this.#epay : null;
  }

  #write<T>(operation: (connection: DatabaseSync) => T): T {
    return this.#database.write((connection) =>
      settingsAuditSnapshots.run(
        { connection, before: settingsAuditView(connection) },
        () => operation(connection),
      ),
    );
  }

  initialize(): void {
    this.#write((connection) => ensureRuntimeMasterKeyGuard(connection, this.#cipher));
    this.accountStore()?.verifySecrets();
    this.#write((connection) => this.#sites.finishNativeUpgrade(connection));
    if (this.#epay.available()) {
      this.#write((connection) => this.#epay.initializeDefaults(connection));
    }
  }

  /** Reads public presentation flags without loading or decrypting runtime secrets. */
  display(): DisplaySettings {
    return this.#database.read((connection) => {
      const row = connection
        .prepare("SELECT system_name, checkout_not_found_detail, dashboard_chart_type FROM runtime_configuration WHERE singleton_key = 1")
        .get() as Pick<ConfigurationRow, "system_name" | "checkout_not_found_detail" | "dashboard_chart_type"> | undefined;
      if (!row) throw new Error("runtime configuration singleton is missing");
      return {
        systemName: row.system_name,
        checkoutNotFoundDetail: row.checkout_not_found_detail ?? null,
        dashboardChartType: normalizeChartType(row.dashboard_chart_type),
      };
    });
  }

  adminAccess(): AdminAccess {
    return this.#database.read(readAdminAccess);
  }

  saveAdminAccess(input: AdminAccessInput, audit: SettingsAuditContext): void {
    this.#write((connection) => {
      assertRevision(connection, input.revision);
      const now = Date.now();
      const updated = connection.prepare(
        `UPDATE runtime_configuration
            SET admin_access = ?, revision = revision + 1, updated_at = max(updated_at, ?)
          WHERE singleton_key = 1 AND revision = ?`,
      ).run(JSON.stringify({ enabled: input.enabled, cidrs: input.cidrs }), now, input.revision);
      assertUpdated(updated.changes);
      appendSettingsAudit(connection, audit, now, "settings.admin_access_updated", {
        revision: input.revision + 1,
        enabled: input.enabled,
        cidrs: input.cidrs,
        payment_revision_changed: false,
      });
    });
  }

  status(): RuntimeSettingsStatus {
    const snapshot = this.instanceSnapshot();
    const accounts = this.accountStore()?.snapshots() ?? [];
    const collectionConfigured = accounts.some(
      (account) =>
        account.environment === "PRODUCTION" &&
        account.enabled &&
        account.codePayload !== null &&
        collectionCodeError(account.codePayload) === null,
    );
    const providerConfigured = accounts.some(
      (account) => account.enabled && isProductionProvider(account.provider),
    );
    return {
      revision: snapshot.revision,
      paymentRevision: snapshot.paymentRevision,
      updatedAt: snapshot.updatedAt,
      complete: accounts.some((account) => account.enabled && account.configured),
      collectionConfigured,
      providerConfigured,
      apiConfigured: false,
      notificationConfigured: true,
      activeProviderAccountKey:
        accounts.length === 1 && isProductionProvider(accounts[0]!.provider)
          ? accounts[0]!.providerAccountKey
          : null,
    };
  }

  collectionPolicy(): CollectionPolicyInput {
    return this.#database.read((connection) => {
      const row = connection.prepare(
        `SELECT revision, provider_timeout_milliseconds, provider_scan_interval_milliseconds,
                provider_active_scan_interval_milliseconds, provider_minimum_scan_interval_milliseconds,
                provider_safety_lag_milliseconds, provider_maximum_success_age_milliseconds
           FROM runtime_configuration WHERE singleton_key = 1`,
      ).get() as Record<string, number | bigint> | undefined;
      if (!row) throw new Error("runtime configuration singleton is missing");
      return collectionPolicyInputSchema.parse({
        revision: Number(row.revision),
        timeout_milliseconds: Number(row.provider_timeout_milliseconds),
        scan_interval_seconds: Number(row.provider_scan_interval_milliseconds) / 1000,
        active_scan_interval_seconds: Number(row.provider_active_scan_interval_milliseconds) / 1000,
        minimum_scan_interval_seconds: Number(row.provider_minimum_scan_interval_milliseconds) / 1000,
        safety_lag_seconds: Number(row.provider_safety_lag_milliseconds) / 1000,
        maximum_success_age_seconds: Number(row.provider_maximum_success_age_milliseconds) / 1000,
      });
    });
  }

  saveCollectionPolicy(
    input: CollectionPolicyInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    const parsed = collectionPolicyInputSchema.parse(input);
    return this.#write((connection) => {
      assertRevision(connection, parsed.revision);
      assertUpdated(
        connection.prepare(
          `UPDATE runtime_configuration
              SET revision = revision + 1,
                  payment_revision = payment_revision + 1,
                  provider_timeout_milliseconds = ?,
                  provider_scan_interval_milliseconds = ?,
                  provider_active_scan_interval_milliseconds = ?,
                  provider_minimum_scan_interval_milliseconds = ?,
                  provider_safety_lag_milliseconds = ?,
                  provider_maximum_success_age_milliseconds = ?,
                  updated_at = max(updated_at, ?)
            WHERE singleton_key = 1 AND revision = ?`,
        ).run(
          parsed.timeout_milliseconds,
          parsed.scan_interval_seconds * 1000,
          parsed.active_scan_interval_seconds * 1000,
          parsed.minimum_scan_interval_seconds * 1000,
          parsed.safety_lag_seconds * 1000,
          parsed.maximum_success_age_seconds * 1000,
          now,
          parsed.revision,
        ).changes,
      );
      appendSettingsAudit(connection, audit, now, "settings.collection_policy_updated", {
        revision: parsed.revision + 1,
        payment_revision_changed: true,
      });
      return this.#instanceSnapshot(connection);
    });
  }

  saveAdvanced(
    input: AdvancedSettingsInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    return this.#write((connection) => {
      assertRevision(connection, input.revision);
      const updated = connection.prepare(
        `UPDATE runtime_configuration
            SET revision = revision + 1,
                checkout_key_rotation_days = ?,
                checkout_terminal_observation_seconds = ?,
                updated_at = max(updated_at, ?)
          WHERE singleton_key = 1 AND revision = ?`,
      ).run(
        input.checkout_key_rotation_days,
        input.checkout_terminal_observation_seconds,
        now,
        input.revision,
      );
      assertUpdated(updated.changes);
      appendSettingsAudit(connection, audit, now, "settings.advanced_updated", {
        revision: input.revision + 1,
        checkout_key_rotation_days: input.checkout_key_rotation_days,
        checkout_terminal_observation_seconds: input.checkout_terminal_observation_seconds,
        payment_revision_changed: false,
      });
      return this.#instanceSnapshot(connection);
    });
  }

  saveBackup(
    input: BackupSettingsInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    return this.#write((connection) => {
      assertRevision(connection, input.revision);
      const updated = connection.prepare(
        `UPDATE runtime_configuration
            SET revision = revision + 1,
                backup_interval_seconds = ?,
                backup_keep_count = ?,
                updated_at = max(updated_at, ?)
          WHERE singleton_key = 1 AND revision = ?`,
      ).run(input.interval_seconds, input.keep_count, now, input.revision);
      assertUpdated(updated.changes);
      appendSettingsAudit(connection, audit, now, "settings.backup_updated", {
        revision: input.revision + 1,
        interval_seconds: input.interval_seconds,
        keep_count: input.keep_count,
      });
      return this.#instanceSnapshot(connection);
    });
  }

  saveInstanceDisplay(
    input: InstanceDisplayInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): void {
    this.#write((connection) => {
      assertRevision(connection, input.revision);
      assertUpdated(
        connection.prepare(
          `UPDATE runtime_configuration
              SET revision = revision + 1,
                  system_name = COALESCE(?, system_name),
                  dashboard_chart_type = ?,
                  checkout_not_found_detail = CASE WHEN ? THEN ? ELSE checkout_not_found_detail END,
                  updated_at = max(updated_at, ?)
            WHERE singleton_key = 1 AND revision = ?`,
        ).run(
          input.system_name ?? null,
          input.dashboard_chart_type,
          input.checkout_not_found_detail !== undefined ? 1 : 0,
          input.checkout_not_found_detail ?? null,
          now,
          input.revision,
        ).changes,
      );
      appendSettingsAudit(connection, audit, now, "settings.display_updated", {
        revision: input.revision + 1,
        payment_revision_changed: false,
      });
    });
  }

  /** Reads instance-level settings without decrypting any legacy runtime_secrets RSA keys. */
  instanceSnapshot(): InstanceRuntimeSettingsSnapshot {
    return this.#database.read((connection) => this.#instanceSnapshot(connection));
  }

  paymentSnapshot(): InstanceRuntimeSettingsSnapshot {
    return this.instanceSnapshot();
  }

  #instanceSnapshot(connection: DatabaseSync): InstanceRuntimeSettingsSnapshot {
    const row = connection.prepare(
      `SELECT revision, payment_revision, checkout_key_rotation_days,
              checkout_terminal_observation_seconds, backup_interval_seconds,
              backup_keep_count, system_name, checkout_not_found_detail,
              dashboard_chart_type, updated_at
         FROM runtime_configuration WHERE singleton_key = 1`,
    ).get() as ConfigurationRow | undefined;
    if (!row) throw new Error("runtime configuration singleton is missing");
    const activeAccount = connection.prepare(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_accounts'",
    ).get()
      ? (connection.prepare(
          `SELECT provider_account_key FROM alipay_accounts
            WHERE deleted_at IS NULL AND enabled = 1 AND environment = 'PRODUCTION'
              AND provider_account_key IS NOT NULL
            ORDER BY created_at ASC, account_id ASC LIMIT 1`,
        ).get() as { provider_account_key: string } | undefined)
      : undefined;
    return {
      adminAccess: readAdminAccess(connection),
      revision: safeInteger(row.revision, "runtime configuration revision"),
      paymentRevision: safeInteger(row.payment_revision, "payment configuration revision"),
      updatedAt: safeInteger(row.updated_at, "runtime configuration updated time"),
      collection: null,
      provider: null,
      advanced: {
        checkoutKeyRotationDays: safeInteger(row.checkout_key_rotation_days, "checkout key rotation days"),
        checkoutTerminalObservationSeconds: safeInteger(
          row.checkout_terminal_observation_seconds,
          "checkout terminal observation seconds",
        ),
      },
      backup: {
        intervalSeconds: safeInteger(row.backup_interval_seconds, "backup interval"),
        keepCount: safeInteger(row.backup_keep_count, "backup keep count"),
      },
      display: {
        systemName: row.system_name,
        checkoutNotFoundDetail: row.checkout_not_found_detail ?? null,
        dashboardChartType: normalizeChartType(row.dashboard_chart_type),
      },
      activeProviderAccountKey: activeAccount?.provider_account_key ?? null,
    };
  }
}

export { API_CLIENT_ID };

function normalizeChartType(value: DashboardChartType | "LINE"): DashboardChartType {
  return value === "BAR" || value === "CUMULATIVE" ? value : "AREA";
}

function hasSiteSchema(connection: DatabaseSync): boolean {
  return connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites'").get() !== undefined;
}

function assertRevision(connection: DatabaseSync, expected: number): void {
  const row = connection.prepare("SELECT revision FROM runtime_configuration WHERE singleton_key = 1").get() as
    | { revision: number | bigint }
    | undefined;
  if (!row) throw new Error("runtime configuration singleton is missing");
  const current = safeInteger(row.revision, "runtime configuration revision");
  if (current !== expected) {
    throw new SettingsError(
      "settings_revision_conflict",
      `settings changed concurrently: expected revision ${expected}, current revision ${current}`,
    );
  }
}

function assertUpdated(changes: bigint | number): void {
  if (Number(changes) !== 1) {
    throw new SettingsError("settings_revision_conflict", "settings changed concurrently");
  }
}

function safeInteger(value: bigint | number, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} is invalid`);
  return parsed;
}

function appendSettingsAudit(
  connection: DatabaseSync,
  audit: SettingsAuditContext,
  occurredAt: number,
  action: string,
  details: Readonly<Record<string, unknown>>,
): void {
  new IdentityTransaction(connection).appendAudit({
    context: { changes: settingsChanges(connection), siteId: null, siteName: null },
    occurredAt,
    actorType: "ADMIN",
    actorId: audit.actorId,
    action,
    outcome: "SUCCESS",
    subjectType: "runtime_configuration",
    subjectId: "1",
    requestId: audit.requestId,
    remoteAddressHash: audit.remoteAddressHash,
    details,
  });
}
