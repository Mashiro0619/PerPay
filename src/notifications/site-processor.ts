import { fingerprintSecret } from "../settings/model.ts";
import { setImmediate } from "node:timers/promises";
import type { SiteSnapshot } from "../sites/model.ts";
import type { SiteStore } from "../sites/store.ts";
import type { WebhookDelivery } from "./model.ts";
import { WebhookDeliveryService, webhookLeaseMilliseconds, type WebhookProcessResult } from "./service.ts";
import { WebhookStoreError, type ClaimDeliveryForRetryInput, type WebhookStore } from "./store.ts";
import { NodeWebhookTransport, type WebhookTransport } from "./transport.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import type { EpayCredentials, EpayStore } from "../epay/store.ts";

export interface SiteRetryWebhookInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryId: string;
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
  readonly recordAudit?: boolean | undefined;
}

/** One processor for the existing serial scheduler, not one worker per website. */
export class SiteWebhookProcessor {
  readonly #activity: ActivityRecorder | undefined;
  readonly #sites: SiteStore;
  readonly #webhooks: WebhookStore;
  readonly #epay: EpayStore | undefined;
  readonly #clock: () => number;
  readonly #transport: (clientId: string, origin: string) => WebhookTransport;
  #lastClientId: string | null = null;

  constructor(options: {
    activity?: ActivityRecorder | undefined;
    sites: SiteStore; webhooks: WebhookStore;
    epay?: EpayStore | undefined;
    clock?: () => number;
    transport?: (clientId: string, origin: string) => WebhookTransport;
  }) {
    this.#activity = options.activity;
    this.#sites = options.sites;
    this.#webhooks = options.webhooks;
    this.#epay = options.epay;
    this.#clock = options.clock ?? Date.now;
    this.#transport = options.transport ?? ((_clientId, origin) => new NodeWebhookTransport(origin));
  }

  async processOne(signal?: AbortSignal): Promise<WebhookProcessResult> {
    while (!signal?.aborted && this.#sites.indexNotificationPage()) await setImmediate();
    if (signal?.aborted) return idle();
    const visited = new Set<string>();
    while (true) {
      const clientId = this.#sites.nextNotificationSite(this.#lastClientId, this.#clock());
      if (!clientId || visited.has(clientId)) return idle();
      visited.add(clientId);
      this.#lastClientId = clientId;
      const site = this.#sites.get(clientId);
      if (!site || !site.configuration.notifications_enabled) continue;
      const origin = site.configuration.notification_origin;
      const secret = this.#sites.notificationSecret(clientId);
      if (!origin) throw new Error("website notification settings are incomplete");
      const epayCredentials = this.#epay?.credentialsForSite(clientId);
      const result = await this.#serviceForSite(site, origin, secret, epayCredentials).processOne(signal);
      if (result.processed) return result;
    }
  }

  retryDelivery(
    input: SiteRetryWebhookInput,
    claimRetry: WebhookStore["claimDeliveryForRetry"] = candidate => this.#webhooks.claimDeliveryForRetry(candidate),
  ): {
    readonly delivery: WebhookDelivery;
    readonly siteId: string;
    readonly execute: (signal?: AbortSignal) => Promise<WebhookProcessResult>;
  } {
    const now = this.#clock();
    const detail = this.#webhooks.delivery(input.deliveryId);
    if (!detail || (input.expectedClientId && detail.target.apiClientId !== input.expectedClientId)) {
      // Delegate to the store so site-scope and missing-delivery errors stay identical to replay().
      claimRetry({
        ...input,
        activeAllowedOrigin: null,
        now,
        leaseMilliseconds: 30_000,
        maximumAttempts: 1,
      });
      throw new Error("unreachable");
    }
    const clientId = detail.target.apiClientId;
    const site = this.#sites.get(clientId);
    const origin = site?.configuration.notifications_enabled
      ? site.configuration.notification_origin
      : null;
    const secret = site ? this.#sites.notificationSecret(clientId) : null;
    const epayCredentials = site ? this.#epay?.credentialsForSite(clientId) : undefined;
    const policy = site?.configuration.policy.notification_delivery;
    const secretFingerprint = secret
      ? fingerprintSecret(secret, "webhook-signing-key")
      : "";
    const leaseMilliseconds = webhookLeaseMilliseconds(policy?.timeout_milliseconds ?? 10_000);
    const claimInput: ClaimDeliveryForRetryInput = {
      ...input,
      activeAllowedOrigin: origin,
      now,
      leaseMilliseconds,
      maximumAttempts: policy?.maximum_attempts ?? 1,
      ...(site ? { siteRevision: site.revision } : {}),
      secretFingerprint,
      ...(epayCredentials ? { epayCredentials } : {}),
    };
    if (!site || !origin) {
      this.#webhooks.inspectRetryEligibility(claimInput);
      throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
    }
    const service = this.#serviceForSite(site, origin, secret, epayCredentials);
    const claimed = claimRetry(claimInput);
    return {
      delivery: claimed.delivery,
      siteId: clientId,
      execute: (signal?: AbortSignal) => service.deliverClaimed(claimed, signal),
    };
  }

  inspectRetryEligibility(input: SiteRetryWebhookInput): {
    readonly delivery: WebhookDelivery;
    readonly siteId: string;
  } {
    const now = this.#clock();
    const detail = this.#webhooks.delivery(input.deliveryId);
    if (!detail || (input.expectedClientId && detail.target.apiClientId !== input.expectedClientId)) {
      this.#webhooks.inspectRetryEligibility({
        ...input,
        activeAllowedOrigin: null,
        now,
        maximumAttempts: 1,
      });
      throw new Error("unreachable");
    }
    const clientId = detail.target.apiClientId;
    const site = this.#sites.get(clientId);
    const origin = site?.configuration.notifications_enabled
      ? site.configuration.notification_origin
      : null;
    const secret = site ? this.#sites.notificationSecret(clientId) : null;
    const epayCredentials = site ? this.#epay?.credentialsForSite(clientId) : undefined;
    const policy = site?.configuration.policy.notification_delivery;
    const secretFingerprint = secret
      ? fingerprintSecret(secret, "webhook-signing-key")
      : "";
    const delivery = this.#webhooks.inspectRetryEligibility({
      ...input,
      activeAllowedOrigin: origin,
      now,
      maximumAttempts: policy?.maximum_attempts ?? 1,
      ...(site ? { siteRevision: site.revision } : {}),
      secretFingerprint,
      ...(epayCredentials ? { epayCredentials } : {}),
    });
    if (!site || !origin) {
      throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
    }
    return { delivery, siteId: clientId };
  }

  #serviceForSite(
    site: SiteSnapshot,
    origin: string,
    secret: string | null,
    epayCredentials: EpayCredentials | null | undefined,
  ): WebhookDeliveryService {
    const clientId = site.clientId;
    const policy = site.configuration.policy.notification_delivery;
    const secretFingerprint = secret ? fingerprintSecret(secret, "webhook-signing-key") : "";
    return new WebhookDeliveryService({
      activity: this.#activity,
      siteId: clientId,
      siteName: site.configuration.name,
      store: {
        materialize: (limit, now) => this.#webhooks.materialize(limit, now, clientId, origin),
        claimNext: input => this.#webhooks.claimNext({ ...input, clientId, siteRevision: site.revision,
          secretFingerprint, ...(epayCredentials ? { epayCredentials } : {}) }),
        completeAttempt: input => this.#webhooks.completeAttempt(input),
        canDeliver: eventId => this.#webhooks.isPaymentConfirmationActive(eventId),
      },
      config: {
        secret: secret ?? "",
        timeoutMilliseconds: policy.timeout_milliseconds,
        maximumAttempts: policy.maximum_attempts,
        retryBaseMilliseconds: policy.retry_base_seconds * 1000,
        retryMaximumMilliseconds: policy.retry_maximum_seconds * 1000,
      },
      transport: this.#transport(clientId, origin),
      clock: this.#clock,
    });
  }
}
function idle(): WebhookProcessResult {
  return { processed: false, deliveryId: null, status: null, outcome: null, errorCode: null };
}
