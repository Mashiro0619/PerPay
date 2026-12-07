import { AlipayAccountService } from "../alipay-accounts/service.ts";
import type { EpayStore } from "../epay/store.ts";
import {
  adminAccessInputSchema,
  createAdminAccessPolicy,
  type AdminAccess,
  type AdminAccessInput,
} from "./admin-access.ts";
import { collectionPolicyInputSchema, type CollectionPolicyInput } from "./collection-policy.ts";
import {
  advancedSettingsInputSchema,
  backupSettingsInputSchema,
  instanceDisplayInputSchema,
  type AdvancedSettingsInput,
  type BackupSettingsInput,
  type DashboardChartType,
  type InstanceDisplayInput,
  type InstanceRuntimeSettingsSnapshot,
} from "./model.ts";
import { verifyProviderApplicationKey, type ProviderKeyVerifier } from "./provider-key-verification.ts";
import {
  RuntimeSettingsStore,
  SettingsError,
  type SettingsAuditContext,
} from "./store.ts";
import { SettingsFieldError } from "./validation.ts";

/** Public instance settings: only active singleton configuration, without legacy single-account secrets. */
export interface InstanceSettingsView {
  readonly revision: number;
  readonly payment_revision: number;
  readonly updated_at: string;
  readonly admin_access: AdminAccess;
  readonly collection_policy: CollectionPolicyInput;
  readonly advanced: {
    readonly checkout_key_rotation_days: number;
    readonly checkout_terminal_observation_seconds: number;
  };
  readonly backup: {
    readonly interval_seconds: number;
    readonly keep_count: number;
  };
  readonly display: {
    readonly system_name: string;
    readonly checkout_not_found_detail: string | null;
    readonly dashboard_chart_type: DashboardChartType;
  };
}

export type SettingsApplied = (snapshot: InstanceRuntimeSettingsSnapshot) => void | Promise<void>;
export type PaymentMutationStarted = () => void | Promise<void>;

export class RuntimeSettingsService {
  readonly #store: RuntimeSettingsStore;
  readonly #onApplied: SettingsApplied;
  readonly #onPaymentMutationStarted: PaymentMutationStarted;
  readonly #verifyProviderApplicationKey: ProviderKeyVerifier;
  #mutation: Promise<void> = Promise.resolve();
  #accounts: AlipayAccountService | null = null;

  constructor(options: {
    readonly store: RuntimeSettingsStore;
    readonly onApplied?: SettingsApplied | undefined;
    readonly onPaymentMutationStarted?: PaymentMutationStarted | undefined;
    readonly verifyProviderApplicationKey?: ProviderKeyVerifier | undefined;
    readonly alipayAccounts?: AlipayAccountService | undefined;
  }) {
    this.#store = options.store;
    this.#onApplied = options.onApplied ?? (() => undefined);
    this.#onPaymentMutationStarted = options.onPaymentMutationStarted ?? (() => undefined);
    this.#verifyProviderApplicationKey = options.verifyProviderApplicationKey ?? verifyProviderApplicationKey;
    this.#accounts = options.alipayAccounts ?? null;
  }

  initialize(): InstanceRuntimeSettingsSnapshot {
    this.#store.initialize();
    return this.#store.instanceSnapshot();
  }

  display() {
    return this.#store.display();
  }

  instanceSnapshot(): InstanceRuntimeSettingsSnapshot {
    return this.#store.instanceSnapshot();
  }

  status() {
    return this.#store.status();
  }

  publicView(): InstanceSettingsView {
    return this.instanceView();
  }

  instanceView(): InstanceSettingsView {
    const snapshot = this.instanceSnapshot();
    return {
      revision: snapshot.revision,
      payment_revision: snapshot.paymentRevision,
      updated_at: new Date(snapshot.updatedAt).toISOString(),
      admin_access: snapshot.adminAccess,
      collection_policy: this.collectionPolicy(),
      advanced: {
        checkout_key_rotation_days: snapshot.advanced.checkoutKeyRotationDays,
        checkout_terminal_observation_seconds: snapshot.advanced.checkoutTerminalObservationSeconds,
      },
      backup: {
        interval_seconds: snapshot.backup.intervalSeconds,
        keep_count: snapshot.backup.keepCount,
      },
      display: {
        system_name: snapshot.display.systemName,
        checkout_not_found_detail: snapshot.display.checkoutNotFoundDetail,
        dashboard_chart_type: snapshot.display.dashboardChartType,
      },
    };
  }

  siteStore() {
    return this.#store.siteStore();
  }

  epayStore(): EpayStore | null {
    return this.#store.epayStore();
  }

  accountService(): AlipayAccountService | null {
    if (this.#accounts) return this.#accounts;
    const store = this.#store.accountStore();
    if (!store) return null;
    this.#accounts = new AlipayAccountService({
      store,
      verifyProviderApplicationKey: this.#verifyProviderApplicationKey,
    });
    return this.#accounts;
  }

  collectionPolicy(): CollectionPolicyInput {
    return this.#store.collectionPolicy();
  }

  saveCollectionPolicy(
    input: CollectionPolicyInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#exclusive(async () => {
      const parsed = collectionPolicyInputSchema.parse(input);
      const current = this.#store.instanceSnapshot();
      if (current.revision !== parsed.revision) {
        throw new SettingsError(
          "settings_revision_conflict",
          `settings changed concurrently: expected revision ${parsed.revision}, current revision ${current.revision}`,
        );
      }
      let committed = false;
      try {
        await this.#onPaymentMutationStarted();
        const snapshot = this.#store.saveCollectionPolicy(parsed, audit);
        committed = true;
        await this.#applyCommitted(snapshot);
        return this.instanceView();
      } catch (error) {
        if (!committed) await this.#restoreCurrentRuntime(error);
        throw error;
      }
    });
  }

  saveInstanceDisplay(
    input: InstanceDisplayInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#exclusive(async () => {
      this.#store.saveInstanceDisplay(instanceDisplayInputSchema.parse(input), audit);
      return this.instanceView();
    });
  }

  saveAdvanced(
    input: AdvancedSettingsInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#exclusive(async () => {
      this.#store.saveAdvanced(advancedSettingsInputSchema.parse(input), audit);
      return this.instanceView();
    });
  }

  saveBackup(
    input: BackupSettingsInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#exclusive(async () => {
      this.#store.saveBackup(backupSettingsInputSchema.parse(input), audit);
      return this.instanceView();
    });
  }

  adminAccess(): AdminAccess {
    return this.#store.adminAccess();
  }

  saveAdminAccess(
    input: AdminAccessInput,
    source: string,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#exclusive(async () => {
      const parsed = adminAccessInputSchema.parse(input);
      if (parsed.enabled && !createAdminAccessPolicy(parsed.cidrs).isTrusted(source)) {
        throw new SettingsFieldError(
          "cidrs",
          "白名单必须允许当前客户端 IP，无法识别来源时不能启用。",
        );
      }
      this.#store.saveAdminAccess(parsed, audit);
      return this.instanceView();
    });
  }

  async #applyCommitted(snapshot: InstanceRuntimeSettingsSnapshot): Promise<void> {
    try {
      await this.#onApplied(snapshot);
    } catch (firstError) {
      try {
        await this.#onApplied(snapshot);
      } catch (recoveryError) {
        throw new AggregateError(
          [firstError, recoveryError],
          "runtime settings were saved but could not be applied",
        );
      }
    }
  }

  async #restoreCurrentRuntime(originalError: unknown): Promise<void> {
    try {
      await this.#onApplied(this.#store.instanceSnapshot());
    } catch (recoveryError) {
      throw new AggregateError(
        [originalError, recoveryError],
        "settings mutation failed and the previous runtime could not be restored",
      );
    }
  }

  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const prior = this.#mutation;
    let release!: () => void;
    this.#mutation = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
