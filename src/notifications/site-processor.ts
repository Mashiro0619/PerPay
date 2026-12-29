import { randomUUID } from "node:crypto";
import { assessWebhookAck, prepareWebhookTarget, webhookHeaders, webhookSigningKeyFingerprint } from "./model.ts";

import { SiteError, type SiteStore } from "../sites/store.ts";
import type { WebhookDelivery } from "./model.ts";
import { WebhookDeliveryService, idleWebhookResult, webhookLeaseMilliseconds, type WebhookProcessResult } from "./service.ts";
import { WebhookStoreError, type ClaimDeliveryForRetryInput, type WebhookStore } from "./store.ts";
import { NodeWebhookTransport, WebhookTransportError, type WebhookTransport } from "./transport.ts";
import type { ActivityRecorder } from "../audit/activity.ts";
import type { EpayStore } from "../epay/store.ts";

export interface SiteRetryWebhookInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryId: string;
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
  readonly recordAudit?: boolean | undefined;
}

export interface PreparedWebhookRetry {
  readonly delivery: WebhookDelivery;
  readonly siteId: string;
  readonly execute: (signal?: AbortSignal) => Promise<WebhookProcessResult>;
}

type DeferredRetry = Omit<PreparedWebhookRetry, "execute"> & { readonly execute: null };
type ClaimRetry = WebhookStore["claimDeliveryForRetry"];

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
    if (signal?.aborted || this.#busy.size >= this.concurrency) return idleWebhookResult();
    const visited = new Set<string>();
    while (true) {
      if (signal?.aborted || this.#busy.size >= this.concurrency) return idleWebhookResult();
      const clientId = this.#sites.nextNotificationSite(this.#lastClientId, this.#clock(), this.#busy);
      if (!clientId || visited.has(clientId)) return idleWebhookResult();
      visited.add(clientId);
      this.#lastClientId = clientId;
      const service = this.#sender(clientId, "automatic")?.service;
      if (!service) continue;
      const result = await this.#dispatch(clientId, () => service().processOne(signal));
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

  retryDelivery(input: SiteRetryWebhookInput, claimRetry?: ClaimRetry): PreparedWebhookRetry;
  retryDelivery(input: SiteRetryWebhookInput, claimRetry: ClaimRetry, reserved: ReadonlySet<string>): PreparedWebhookRetry | DeferredRetry;
  retryDelivery(
    input: SiteRetryWebhookInput,
    claimRetry: ClaimRetry = candidate => this.#webhooks.claimDeliveryForRetry(candidate),
    reserved?: ReadonlySet<string>,
  ): PreparedWebhookRetry | DeferredRetry {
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
    const target = this.#sender(clientId, "retry");
    const origin = target?.origin ?? null;
    const claimInput: ClaimDeliveryForRetryInput = {
      ...input,
      activeAllowedOrigin: origin,
      now,
      leaseMilliseconds: webhookLeaseMilliseconds(target?.policy.timeout_milliseconds ?? 10_000),
      maximumAttempts: target?.policy.maximum_attempts ?? 1,
      ...(target?.keys ?? { secretFingerprint: "" }),
    };
    // Inspect a deferred item now, then reload its credentials and claim it when a slot opens.
    if (!target?.service || (reserved && !this.canDispatch(clientId, reserved))) {
      const delivery = this.#webhooks.inspectRetryEligibility(claimInput);
      if (!target?.service) throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
      return { delivery, siteId: clientId, execute: null };
    }
    const service = target.service();
    if (!this.canDispatch(clientId)) throw new WebhookStoreError("webhook_unavailable", "通知正在发送，请稍后重试");
    const claimed = claimRetry(claimInput);
    return {
      delivery: claimed.delivery,
      siteId: clientId,
      execute: (signal?: AbortSignal) => this.#dispatch(clientId, () => service.deliverClaimed(claimed, signal)),
    };
  }

  #sender(clientId: string, mode: "automatic" | "retry") {
    const current = this.#sites.notificationSite(clientId, mode === "automatic");
    if (!current) return null;
    const { site, secret } = current;
    const policy = site.configuration.policy.notification_delivery;
    const origin = site.configuration.notifications_enabled ? site.configuration.notification_origin : null;
    if (mode === "automatic" && !origin) throw new Error("website notification settings are incomplete");
    const epayCredentials = this.#epay?.credentialsForSite(clientId);
    const keys = {
      siteRevision: site.revision,
      secretFingerprint: secret ? webhookSigningKeyFingerprint(secret) : "",
      ...(epayCredentials ? { epayCredentials } : {}),
    };
    const service = origin ? () => new WebhookDeliveryService({
      activity: this.#activity,
      siteId: clientId,
      siteName: site.configuration.name,
      store: {
        claimNext: input => this.#webhooks.claimNext({ ...input, clientId, ...keys }),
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
    }) : null;
    return { origin, policy, keys, service };
  }
}
