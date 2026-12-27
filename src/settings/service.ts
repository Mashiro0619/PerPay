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
export type InstanceSettingsView = ReturnType<RuntimeSettingsService["instanceView"]>;

export type SettingsApplied = (snapshot: InstanceRuntimeSettingsSnapshot) => void | Promise<void>;
export type PaymentMutationStarted = () => void | Promise<void>;

export class RuntimeSettingsService {
  readonly #store: RuntimeSettingsStore;
  readonly #onApplied: SettingsApplied;
  readonly #onPaymentMutationStarted: PaymentMutationStarted;
  readonly #accounts: AlipayAccountService;
  #mutation: Promise<void> = Promise.resolve();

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
    this.#accounts = options.alipayAccounts ?? new AlipayAccountService({
      store: this.#store.accountStore(),
      verifyProviderApplicationKey: options.verifyProviderApplicationKey ?? verifyProviderApplicationKey,
    });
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

  instanceView() {
    const { snapshot, policy } = this.#store.instanceSettings();
    return {
      revision: snapshot.revision,
      payment_revision: snapshot.paymentRevision,
      updated_at: new Date(snapshot.updatedAt).toISOString(),
      admin_access: snapshot.adminAccess,
      collection_policy: policy,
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
    } as const;
  }

  siteStore() {
    return this.#store.siteStore();
  }

  epayStore(): EpayStore {
    return this.#store.epayStore();
  }

  accountService(): AlipayAccountService {
    return this.#accounts;
  }

  collectionPolicy(): CollectionPolicyInput {
    return this.#store.collectionPolicy();
  }

  saveCollectionPolicy(
    input: CollectionPolicyInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#save(async () => {
      const parsed = collectionPolicyInputSchema.parse(input);
      const current = this.#store.instanceSnapshot();
      if (current.revision !== parsed.revision) {
        throw new SettingsError(
          "settings_revision_conflict",
          `settings changed concurrently: expected revision ${parsed.revision}, current revision ${current.revision}`,
        );
      }
      let snapshot: InstanceRuntimeSettingsSnapshot;
      try {
        await this.#onPaymentMutationStarted();
        snapshot = this.#store.saveCollectionPolicy(parsed, audit);
      } catch (error) {
        await this.#restoreCurrentRuntime(error);
        throw error;
      }
      await this.#applyCommitted(snapshot);
    });
  }

  saveInstanceDisplay(
    input: InstanceDisplayInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#save(() => {
      this.#store.saveInstanceDisplay(instanceDisplayInputSchema.parse(input), audit);
    });
  }

  saveAdvanced(
    input: AdvancedSettingsInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#save(() => {
      this.#store.saveAdvanced(advancedSettingsInputSchema.parse(input), audit);
    });
  }

  saveBackup(
    input: BackupSettingsInput,
    audit: SettingsAuditContext,
  ): Promise<InstanceSettingsView> {
    return this.#save(() => {
      this.#store.saveBackup(backupSettingsInputSchema.parse(input), audit);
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
    return this.#save(() => {
      const parsed = adminAccessInputSchema.parse(input);
      if (parsed.enabled && !createAdminAccessPolicy(parsed.cidrs).isTrusted(source)) {
        throw new SettingsFieldError(
          "cidrs",
          "白名单必须允许当前客户端 IP，无法识别来源时不能启用。",
        );
      }
      this.#store.saveAdminAccess(parsed, audit);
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

  #save(write: () => void | Promise<void>): Promise<InstanceSettingsView> {
    const result = this.#mutation.then(async () => {
      const applying = write();
      if (applying) await applying;
      return this.instanceView();
    });
    // A failed mutation rejects its own caller without blocking the next one.
    this.#mutation = result.then(() => undefined, () => undefined);
    return result;
  }
}
