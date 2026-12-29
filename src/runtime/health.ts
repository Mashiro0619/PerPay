import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { LedgerSchedulerHealth } from "../ledger/scheduler.ts";
import type { WebhookSchedulerHealth } from "../notifications/scheduler.ts";
import type { ReconciliationSchedulerHealth } from "../reconciliation/scheduler.ts";
import { isProductionProvider } from "../settings/model.ts";

export interface RevisionedLedgerHealth extends LedgerSchedulerHealth {
  readonly enabled: boolean;
  readonly paymentRevision: number | null;
}

export interface RevisionedReconciliationHealth extends ReconciliationSchedulerHealth {
  readonly enabled: boolean;
  readonly paymentRevision: number | null;
}

export interface PaymentRuntimeStatus {
  readonly accountHealthById?: ReadonlyMap<string, AccountRuntimeHealth>;
  readonly configured: boolean;
  readonly transitioning: boolean;
  readonly paymentRevision: number;
  readonly activeProviderAccountKey: string | null;
  readonly scanIntervalMilliseconds: number | null;
  readonly maximumSuccessAgeMilliseconds: number | null;
}

export interface AccountRuntimeHealth {
  readonly state: string;
  readonly lastSuccessAt: number | null;
  readonly lastErrorCode: string | null;
  readonly collectionReady: boolean;
}

const idle = {
  enabled: false,
  state: "idle",
  inFlight: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastErrorCode: null,
  consecutiveFailures: 0,
} as const;

export const disabledLedgerHealth: RevisionedLedgerHealth = Object.freeze({
  ...idle, paymentRevision: null,
});
export const disabledReconciliationHealth: RevisionedReconciliationHealth = Object.freeze({
  ...idle, paymentRevision: null, pendingOrders: 0, continuationPending: false,
});
export const disabledWebhookHealth: WebhookSchedulerHealth = Object.freeze({
  ...idle, pendingDeliveries: 0, deadLetters: 0,
});

export function paymentRuntimeStatus(
  accounts: readonly AlipayAccountSnapshot[],
  paymentRevision: number,
  transitioning: boolean,
): PaymentRuntimeStatus {
  const primary = accounts.find(account => account.enabled && account.configured && isProductionProvider(account.provider))
    ?? accounts.find(account => isProductionProvider(account.provider));
  return Object.freeze({
    configured: accounts.some(account => account.environment === "PRODUCTION" &&
      account.configured && account.enabled && isProductionProvider(account.provider)),
    transitioning,
    paymentRevision,
    activeProviderAccountKey: primary?.providerAccountKey ?? null,
    scanIntervalMilliseconds: primary?.provider?.scanIntervalMilliseconds ?? null,
    maximumSuccessAgeMilliseconds: primary?.provider?.maximumSuccessAgeMilliseconds ?? null,
  });
}
