import type { DatabaseSync } from "node:sqlite";

import { AlipayAccountStore } from "../alipay-accounts/store.ts";
import { auditChanges } from "../audit/context.ts";
import type { AppDatabase } from "../database/database.ts";
import { lastStatement, statementFor } from "../database/statement.ts";
import { IdentityTransaction } from "../database/identity-store.ts";
import type { EpayStore } from "../epay/store.ts";
import { collectionCodeError } from "../shared/collection-code.ts";
import { SiteStore } from "../sites/store.ts";
import { parseStoredAdminAccess, readAdminAccess, type AdminAccess, type AdminAccessInput } from "./admin-access.ts";
import { collectionPolicyInputSchema, type CollectionPolicyInput } from "./collection-policy.ts";
import { RuntimeSecretCipher } from "./crypto.ts";
import { ensureRuntimeMasterKeyGuard } from "./master-key-guard.ts";
import {
  isProductionProvider,
  type AdvancedSettingsInput,
  type BackupSettingsInput,
  type DashboardChartType,
  type DisplaySettings,
  type InstanceDisplayInput,
  type InstanceRuntimeSettingsSnapshot,
  type RuntimeSettingsStatus,
} from "./model.ts";

const COLLECTION_FIELDS = [
  "provider_timeout_milliseconds",
  "provider_scan_interval_milliseconds",
  "provider_minimum_scan_interval_milliseconds",
  "provider_active_scan_interval_milliseconds",
  "provider_safety_lag_milliseconds",
  "provider_maximum_success_age_milliseconds",
] as const;

const SETTINGS_AUDIT_FIELDS = [
  "admin_access",
  ...COLLECTION_FIELDS,
  "checkout_key_rotation_days",
  "checkout_terminal_observation_seconds",
  "backup_interval_seconds",
  "backup_keep_count",
  "system_name",
  "checkout_not_found_detail",
  "dashboard_chart_type",
] as const;

type PolicyRow = Record<"revision" | typeof COLLECTION_FIELDS[number], number | bigint>;

interface ConfigurationRow extends PolicyRow {
  readonly admin_access: string;
  readonly provider_account_key: string | null;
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

type DisplayRow = Pick<ConfigurationRow, "system_name" | "checkout_not_found_detail" | "dashboard_chart_type">;

function singleton<Row>(columns: string) {
  const query = statementFor(`SELECT ${columns} FROM runtime_configuration WHERE singleton_key = 1`);
  return (connection: DatabaseSync) => {
    const row = query(connection).get() as Row | undefined;
    if (!row) throw new Error("runtime configuration singleton is missing");
    return row;
  };
}

const readDisplay = singleton<DisplayRow>("system_name, checkout_not_found_detail, dashboard_chart_type");
const readPolicy = singleton<PolicyRow>(`revision, ${COLLECTION_FIELDS.join(", ")}`);
type AuditRow = Pick<ConfigurationRow, "revision" | typeof SETTINGS_AUDIT_FIELDS[number]>;
const readAudit = singleton<AuditRow>(
  `revision, ${SETTINGS_AUDIT_FIELDS.join(", ")}`,
);
const readConfiguration = singleton<ConfigurationRow>(`
  revision, payment_revision, updated_at, ${SETTINGS_AUDIT_FIELDS.join(", ")},
  (SELECT provider_account_key FROM alipay_accounts
    WHERE deleted_at IS NULL AND enabled = 1 AND environment = 'PRODUCTION'
      AND provider_account_key IS NOT NULL
    ORDER BY created_at ASC, account_id ASC LIMIT 1) AS provider_account_key
`);

function settingsAuditView(row: AuditRow) {
  const access = row.admin_access;
  return { ...row, admin_access: typeof access === "string" ? JSON.parse(access) : access };
}

function collectionPolicy(row: PolicyRow) {
  return collectionPolicyInputSchema.parse({
    revision: Number(row.revision),
    timeout_milliseconds: Number(row.provider_timeout_milliseconds),
    scan_interval_seconds: Number(row.provider_scan_interval_milliseconds) / 1000,
    active_scan_interval_seconds: Number(row.provider_active_scan_interval_milliseconds) / 1000,
    minimum_scan_interval_seconds: Number(row.provider_minimum_scan_interval_milliseconds) / 1000,
    safety_lag_seconds: Number(row.provider_safety_lag_milliseconds) / 1000,
    maximum_success_age_seconds: Number(row.provider_maximum_success_age_milliseconds) / 1000,
  });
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

  constructor(database: AppDatabase, masterKey: Uint8Array) {
    this.#database = database;
    this.#cipher = new RuntimeSecretCipher(masterKey, database.instanceId());
    this.#sites = new SiteStore(database, masterKey);
    this.#accounts = new AlipayAccountStore(database, masterKey);
  }

  siteStore(): SiteStore {
    return this.#sites;
  }

  accountStore(): AlipayAccountStore {
    return this.#accounts;
  }

  epayStore(): EpayStore {
    return this.#sites.epay;
  }

  initialize(): void {
    this.#database.write((connection) => ensureRuntimeMasterKeyGuard(connection, this.#cipher));
    this.#accounts.verifySecrets();
    this.#database.write((connection) => this.#sites.finishNativeUpgrade(connection));
    this.#database.write((connection) => this.#sites.epay.initializeDefaults(connection));
  }

  /** Reads public presentation flags without loading or decrypting runtime secrets. */
  display(): DisplaySettings {
    return this.#database.read(connection => displaySettings(readDisplay(connection)));
  }

  adminAccess(): AdminAccess {
    return this.#database.read(readAdminAccess);
  }

  saveAdminAccess(input: AdminAccessInput, audit: SettingsAuditContext): void {
    const access = { enabled: input.enabled, cidrs: input.cidrs };
    this.#database.write((connection) => updateSettings(connection, audit, readAudit, {
      revision: input.revision,
      now: Date.now(),
      action: "settings.admin_access_updated",
      values: { admin_access: JSON.stringify(access) },
      details: access,
      paymentRevisionChanged: false,
    }));
  }

  status(): RuntimeSettingsStatus {
    const snapshot = this.instanceSnapshot();
    const accounts = this.#accounts.snapshots();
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
    return this.#database.read(connection => collectionPolicy(readPolicy(connection)));
  }

  #saveRuntime(audit: SettingsAuditContext, update: SettingsUpdate): InstanceRuntimeSettingsSnapshot {
    return this.#database.write(db => instanceSnapshot(updateSettings(db, audit, readConfiguration, update)));
  }

  saveCollectionPolicy(
    input: CollectionPolicyInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    const parsed = collectionPolicyInputSchema.parse(input);
    return this.#saveRuntime(audit, {
      revision: parsed.revision,
      now,
      action: "settings.collection_policy_updated",
      values: {
        provider_timeout_milliseconds: parsed.timeout_milliseconds,
        provider_scan_interval_milliseconds: parsed.scan_interval_seconds * 1000,
        provider_active_scan_interval_milliseconds: parsed.active_scan_interval_seconds * 1000,
        provider_minimum_scan_interval_milliseconds: parsed.minimum_scan_interval_seconds * 1000,
        provider_safety_lag_milliseconds: parsed.safety_lag_seconds * 1000,
        provider_maximum_success_age_milliseconds: parsed.maximum_success_age_seconds * 1000,
      },
      paymentRevisionChanged: true,
    });
  }

  saveAdvanced(
    input: AdvancedSettingsInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    const values = {
      checkout_key_rotation_days: input.checkout_key_rotation_days,
      checkout_terminal_observation_seconds: input.checkout_terminal_observation_seconds,
    };
    return this.#saveRuntime(audit, {
      revision: input.revision,
      now,
      action: "settings.advanced_updated",
      values,
      details: values,
      paymentRevisionChanged: false,
    });
  }

  saveBackup(
    input: BackupSettingsInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): InstanceRuntimeSettingsSnapshot {
    const { revision, interval_seconds, keep_count } = input;
    return this.#saveRuntime(audit, {
      revision,
      now,
      action: "settings.backup_updated",
      values: { backup_interval_seconds: interval_seconds, backup_keep_count: keep_count },
      details: { interval_seconds, keep_count },
    });
  }

  saveInstanceDisplay(
    input: InstanceDisplayInput,
    audit: SettingsAuditContext,
    now = Date.now(),
  ): void {
    this.#database.write((connection) => updateSettings(connection, audit, readAudit, {
      revision: input.revision,
      now,
      action: "settings.display_updated",
      values: {
        ...(input.system_name != null ? { system_name: input.system_name } : {}),
        dashboard_chart_type: input.dashboard_chart_type,
        ...(input.checkout_not_found_detail !== undefined
          ? { checkout_not_found_detail: input.checkout_not_found_detail }
          : {}),
      },
      paymentRevisionChanged: false,
    }));
  }

  /** Reads instance-level settings without decrypting any legacy runtime_secrets RSA keys. */
  instanceSnapshot(): InstanceRuntimeSettingsSnapshot {
    return this.#database.read(connection => instanceSnapshot(readConfiguration(connection)));
  }

  // The policy revision must belong to the same read as the rest of the settings.
  instanceSettings() {
    return this.#database.read(connection => {
      const row = readConfiguration(connection);
      return { snapshot: instanceSnapshot(row), policy: collectionPolicy(row) };
    });
  }
}

function instanceSnapshot(row: ConfigurationRow): InstanceRuntimeSettingsSnapshot {
  return {
    adminAccess: parseStoredAdminAccess(row.admin_access),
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
    display: displaySettings(row),
    activeProviderAccountKey: row.provider_account_key,
  };
}

function displaySettings(row: DisplayRow): DisplaySettings {
  const chart = row.dashboard_chart_type;
  return {
    systemName: row.system_name,
    checkoutNotFoundDetail: row.checkout_not_found_detail ?? null,
    dashboardChartType: chart === "BAR" || chart === "CUMULATIVE" ? chart : "AREA",
  };
}

function safeInteger(value: bigint | number, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} is invalid`);
  return parsed;
}

interface SettingsUpdate {
  revision: number;
  now: number;
  action: string;
  values: Partial<Record<(typeof SETTINGS_AUDIT_FIELDS)[number], string | number | null>>;
  details?: Readonly<Record<string, unknown>>;
  paymentRevisionChanged?: boolean;
}

const writeConfiguration = lastStatement();

function updateSettings<Row extends AuditRow>(
  connection: DatabaseSync,
  audit: SettingsAuditContext,
  readUpdated: (connection: DatabaseSync) => Row,
  update: SettingsUpdate,
): Row {
  const { revision, now, action, values, paymentRevisionChanged } = update;
  const before = settingsAuditView(readAudit(connection));
  const current = safeInteger(before.revision, "runtime configuration revision");
  if (current !== revision) {
    throw new SettingsError(
      "settings_revision_conflict",
      `settings changed concurrently: expected revision ${revision}, current revision ${current}`,
    );
  }

  // Only fixed configuration column names enter SQL. Explicit null clears an optional value.
  const columns = SETTINGS_AUDIT_FIELDS.filter((column) => Object.hasOwn(values, column));
  const assignments = columns.map((column) => `${column} = ?`);
  if (paymentRevisionChanged) assignments.push("payment_revision = payment_revision + 1");
  const updated = writeConfiguration(connection,
    `UPDATE runtime_configuration
        SET ${assignments.join(", ")}, revision = revision + 1, updated_at = max(updated_at, ?)
      WHERE singleton_key = 1 AND revision = ?`,
  ).run(...columns.map((column) => values[column]!), now, revision);
  if (Number(updated.changes) !== 1) {
    throw new SettingsError("settings_revision_conflict", "settings changed concurrently");
  }

  // Audit and apply the same stored values, including any changes made by UPDATE triggers.
  const after = readUpdated(connection);
  const changes = auditChanges(before, settingsAuditView(after), SETTINGS_AUDIT_FIELDS);
  new IdentityTransaction(connection).appendAudit({
    context: { changes, siteId: null, siteName: null },
    occurredAt: now,
    actorType: "ADMIN",
    actorId: audit.actorId,
    action,
    outcome: "SUCCESS",
    subjectType: "runtime_configuration",
    subjectId: "1",
    requestId: audit.requestId,
    remoteAddressHash: audit.remoteAddressHash,
    details: {
      revision: revision + 1,
      ...update.details,
      ...(paymentRevisionChanged !== undefined ? { payment_revision_changed: paymentRevisionChanged } : {}),
    },
  });
  return after;
}
