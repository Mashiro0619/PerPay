import { randomUUID } from "node:crypto";
import { assessWebhookAck, prepareWebhookTarget, webhookHeaders, webhookSigningKeyFingerprint } from "./model.ts";

import type { SiteSnapshot } from "../sites/model.ts";
import { SiteError, type SiteStore } from "../sites/store.ts";
import type { WebhookDelivery } from "./model.ts";
import { WebhookDeliveryService, webhookLeaseMilliseconds, type WebhookProcessResult } from "./service.ts";
import { WebhookStoreError, type ClaimDeliveryForRetryInput, type WebhookStore } from "./store.ts";
import { NodeWebhookTransport, WebhookTransportError, type WebhookTransport } from "./transport.ts";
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

export interface WebhookDiagnosticInput {
  siteId: string;
  revision: number;
  notifyUrl: string;
  signal: AbortSignal;
}

export interface WebhookDiagnostic {
  simulated?: boolean;
  event_id: string;
  acknowledged: boolean;
  http_status: number | null;
  elapsed_ms: number;
  dns: "ok" | "failed" | "unknown";
  tls: "ok" | "failed" | "unknown";
  error_code: string | null;
}

/** One dispatch budget for automatic sends, operator retries and diagnostics. */
export class SiteWebhookProcessor {
  readonly concurrency = 8;
  readonly #busy = new Set<string>();
  readonly #onAvailable: (() => void) | undefined;
  readonly #activity: ActivityRecorder | undefined;
  readonly #sites: SiteStore;
  readonly #webhooks: WebhookStore;
  readonly #epay: EpayStore | undefined;
  readonly #clock: () => number;
  readonly #transport: (clientId: string, origin: string) => WebhookTransport;
  #lastClientId: string | null = null;

  constructor(options: {
    activity?: ActivityRecorder | undefined;
    onAvailable?: () => void;
    sites: SiteStore; webhooks: WebhookStore;
    epay?: EpayStore | undefined;
    clock?: () => number;
    transport?: (clientId: string, origin: string) => WebhookTransport;
  }) {
    this.#activity = options.activity;
    this.#onAvailable = options.onAvailable;
    this.#sites = options.sites;
    this.#webhooks = options.webhooks;
    this.#epay = options.epay;
    this.#clock = options.clock ?? Date.now;
    this.#transport = options.transport ?? ((_clientId, origin) => new NodeWebhookTransport(origin));
  }

  canDispatch(siteId: string, reserved?: ReadonlySet<string>): boolean {
    return this.#busy.size + (reserved?.size ?? 0) < this.concurrency &&
      !this.#busy.has(siteId) && !reserved?.has(siteId);
  }

  async #dispatch<T>(siteId: string, job: () => Promise<T>): Promise<T> {
    if (!this.canDispatch(siteId)) throw new WebhookStoreError("webhook_unavailable", "通知正在发送，请稍后重试");
    this.#busy.add(siteId);
    try {
      return await job();
    } finally {
      this.#busy.delete(siteId);
      this.#onAvailable?.();
    }
  }

  async processOne(signal?: AbortSignal): Promise<WebhookProcessResult> {
    if (signal?.aborted || this.#busy.size >= this.concurrency) return idle();
    const visited = new Set<string>();
    while (true) {
      if (signal?.aborted || this.#busy.size >= this.concurrency) return idle();
      const clientId = this.#sites.nextNotificationSite(this.#lastClientId, this.#clock(), this.#busy);
      if (!clientId || visited.has(clientId)) return idle();
      visited.add(clientId);
      this.#lastClientId = clientId;
      const site = this.#sites.get(clientId);
      if (!site || !site.configuration.notifications_enabled) continue;
      const origin = site.configuration.notification_origin;
      const secret = this.#sites.notificationSecret(clientId);
      if (!origin) throw new Error("website notification settings are incomplete");
      const epayCredentials = this.#epay?.credentialsForSite(clientId);
      const result = await this.#dispatch(clientId, () =>
        this.#serviceForSite(site, origin, secret, epayCredentials).processOne(signal));
      if (result.processed) return result;
    }
  }

  async testWebhook(input: WebhookDiagnosticInput): Promise<WebhookDiagnostic> {
    const { siteId, revision, signal } = input;
    const site = this.#sites.get(siteId);
    if (!site) throw new SiteError("site_not_found", "业务网站不存在。");
    if (site.revision !== revision) throw new SiteError("site_revision_conflict", "网站配置已变更，请刷新后重试。");
    const origin = site.configuration.notification_origin;
    if (!origin || !site.configuration.notifications_enabled) {
      throw new WebhookStoreError("webhook_disabled", "请先保存通知来源并启用通知。");
    }
    const target = prepareWebhookTarget(input.notifyUrl, origin);
    const key = this.#sites.notificationSecret(siteId);
    if (!key) throw new SiteError("site_secret_missing", "请先生成通知密钥。");
    return this.#dispatch(siteId, async () => {
      const started = performance.now(), at = this.#clock();
      const eventId = randomUUID(), deliveryId = randomUUID();
      const body = Buffer.from(JSON.stringify({
        schema: "perpay:event:v2", event_type: "WEBHOOK_TEST", site_id: siteId, event_id: eventId, occurred_at_ms: at,
      }));
      const headers = webhookHeaders({ siteId, timestamp: Math.floor(at / 1000), deliveryId, eventId, attemptNumber: 1, body }, key);
      const elapsed = () => Math.round(performance.now() - started);
      try {
        const response = await this.#transport(siteId, origin).post({
          targetUrl: target.url, body, headers, timeoutMilliseconds: site.configuration.policy.notification_delivery.timeout_milliseconds,
          signal, beforeSend: () => {
            if (signal.aborted || !this.#sites.isCurrentRevision(siteId, revision)) {
              throw new WebhookTransportError({ code: "transport_cancelled", message: "测试已取消", retryable: true, beforeSend: true });
            }
          },
        });
        const ack = assessWebhookAck({ ...response, eventId, deliveryId });
        return { event_id: eventId, acknowledged: ack.acknowledged, http_status: response.status, elapsed_ms: elapsed(),
          dns: "ok", tls: "ok", error_code: ack.acknowledged ? null : ack.code };
      } catch (error) {
        if (!(error instanceof WebhookTransportError)) throw error;
        const dnsFailed = error.code === "dns_failed" || error.code === "dns_no_addresses";
        const reachedTls = error.code === "tls_verification_failed";
        return { event_id: eventId, acknowledged: false, http_status: null, elapsed_ms: elapsed(), error_code: error.code,
          dns: dnsFailed ? "failed" : error.resolvedAddressesFingerprint || reachedTls ? "ok" : "unknown",
          tls: reachedTls ? "failed" : error.code.startsWith("response_") ? "ok" : "unknown" };
      }
    });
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
      ? webhookSigningKeyFingerprint(secret)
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
    if (!this.canDispatch(clientId)) throw new WebhookStoreError("webhook_unavailable", "通知正在发送，请稍后重试");
    const claimed = claimRetry(claimInput);
    return {
      delivery: claimed.delivery,
      siteId: clientId,
      execute: (signal?: AbortSignal) => this.#dispatch(clientId, () => service.deliverClaimed(claimed, signal)),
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
      ? webhookSigningKeyFingerprint(secret)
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
    const secretFingerprint = secret ? webhookSigningKeyFingerprint(secret) : "";
    return new WebhookDeliveryService({
      activity: this.#activity,
      siteId: clientId,
      siteName: site.configuration.name,
      store: {
        claimNext: input => this.#webhooks.claimNext({ ...input, clientId, siteRevision: site.revision,
          secretFingerprint, ...(epayCredentials ? { epayCredentials } : {}) }),
        completeAttempt: input => this.#webhooks.completeAttempt(input),
        canDeliver: eventId => this.#webhooks.isPaymentConfirmationActive(eventId),
      },
      config: {
        stillCurrent: ({ protocol, keyId }) => this.#sites.isCurrentRevision(clientId, site.revision) &&
          (!protocol || protocol === "native" || this.#epay?.isCurrentSigningKey(clientId, protocol, keyId) === true),
        secret: secret ?? "",
        previous: secret ? this.#sites.previousNotificationSecret(clientId, this.#clock()) : null,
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
