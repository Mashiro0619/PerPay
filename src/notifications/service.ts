import {
  assessDeliveryAck,
  type WebhookAttempt,
  acceptsAckStatus,
  parseRetryAfterMilliseconds,
  webhookHeaders,
  type WebhookDelivery,
} from "./model.ts";
import {
  type ClaimedWebhookAttempt,
  type CompleteWebhookAttemptInput,
} from "./store.ts";
import {
  WebhookTransportError,
  type WebhookTransport,
  type WebhookTransportResponse,
  type WebhookTransportErrorCode,
} from "./transport.ts";
import type { ActivityRecorder } from "../audit/activity.ts";

export interface WebhookDeliveryConfig {
  readonly secret: string;
  readonly previous?: { keyId: string; secret: string; expiresAt: number } | null;
  readonly stillCurrent?: (attempt: ClaimedWebhookAttempt["attempt"]) => boolean;
  readonly timeoutMilliseconds: number;
  readonly maximumAttempts: number;
  readonly retryBaseMilliseconds: number;
  readonly retryMaximumMilliseconds: number;
}

export interface WebhookProcessResult {
  readonly processed: boolean;
  readonly deliveryId: string | null;
  readonly status: WebhookDelivery["status"] | null;
  readonly outcome: CompleteWebhookAttemptInput["outcome"] | null;
  readonly errorCode: string | null;
}

export interface WebhookDeliveryServiceOptions {
  readonly activity?: ActivityRecorder | undefined;
  readonly siteId?: string | undefined;
  readonly siteName?: string | undefined;
  readonly store: WebhookDeliveryStore;
  readonly config: WebhookDeliveryConfig;
  readonly transport: WebhookTransport;
  readonly clock?: (() => number) | undefined;
  readonly leaseMilliseconds?: number | undefined;
}

export interface WebhookDeliveryStore {
  canDeliver?(eventId: string): boolean;
  claimNext(input: {
    readonly now: number;
    readonly leaseMilliseconds: number;
    readonly maximumAttempts: number;
  }): ClaimedWebhookAttempt | null;
  completeAttempt(input: CompleteWebhookAttemptInput): WebhookDelivery;
}

export function webhookLeaseMilliseconds(timeoutMilliseconds: number): number {
  const safeTimeout = Number.isFinite(timeoutMilliseconds) ? Math.trunc(timeoutMilliseconds) : 10_000;
  return Math.min(120_000, Math.max(30_000, safeTimeout + 15_000));
}

export class WebhookDeliveryService {
  readonly #activity: ActivityRecorder | undefined;
  readonly #siteId: string | undefined;
  readonly #siteName: string | undefined;
  readonly #store: WebhookDeliveryStore;
  readonly #config: WebhookDeliveryConfig;
  readonly #transport: WebhookTransport;
  readonly #clock: () => number;
  readonly #leaseMilliseconds: number;

  constructor(options: WebhookDeliveryServiceOptions) {
    this.#activity = options.activity;
    this.#siteId = options.siteId;
    this.#siteName = options.siteName;
    this.#store = options.store;
    this.#config = options.config;
    this.#transport = options.transport;
    this.#clock = options.clock ?? (() => Date.now());
    this.#leaseMilliseconds = options.leaseMilliseconds ?? webhookLeaseMilliseconds(options.config.timeoutMilliseconds);
    if (!Number.isSafeInteger(this.#leaseMilliseconds) || this.#leaseMilliseconds < 1_000 || this.#leaseMilliseconds > 120_000) {
      throw new RangeError("webhook lease duration is invalid");
    }
  }

  async processOne(signal?: AbortSignal): Promise<WebhookProcessResult> {
    if (signal?.aborted) return idleWebhookResult();
    const claimed = this.#store.claimNext({
      now: safeNow(this.#clock()),
      leaseMilliseconds: this.#leaseMilliseconds,
      maximumAttempts: this.#config.maximumAttempts,
    });
    return claimed ? this.deliverClaimed(claimed, signal) : idleWebhookResult();
  }

  deliverClaimed(claimed: ClaimedWebhookAttempt, signal?: AbortSignal): Promise<WebhookProcessResult> {
    return this.#activity ? this.#activity.runTask("webhook.delivery", {
      subjectType: "webhook_delivery", subjectId: claimed.delivery.deliveryId, siteId: this.#siteId, siteName: this.#siteName,
      details: { order_id: claimed.event.orderId, attempt_number: claimed.attempt.attemptNumber },
    }, () => this.#deliver(claimed, signal), result => ({ outcome: result.outcome === "ACKNOWLEDGED" ? "SUCCESS" : "FAILURE",
      details: { status: result.status, delivery_outcome: result.outcome, error_code: result.errorCode },
    })) : this.#deliver(claimed, signal);
  }

  async #deliver(
    claimed: ClaimedWebhookAttempt,
    signal: AbortSignal | undefined,
  ): Promise<WebhookProcessResult> {
    let response: WebhookTransportResponse | WebhookTransportError;
    try {
      response = await this.#send(claimed, signal);
    } catch (error) {
      response = error instanceof WebhookTransportError
        ? error
        : new WebhookTransportError({
          code: "transport_network",
          message: "通知投递发生未知错误",
          retryable: true,
          cause: error,
        });
    }

    const decision = this.#outcome(claimed.attempt.protocol, response);
    // A persistence failure must escape without recording a second delivery outcome.
    const delivery = this.#store.completeAttempt({
      deliveryId: claimed.delivery.deliveryId,
      attemptId: claimed.attempt.attemptId,
      leaseToken: claimed.attempt.leaseToken,
      maximumAttempts: this.#config.maximumAttempts,
      retryBaseMilliseconds: this.#config.retryBaseMilliseconds,
      retryMaximumMilliseconds: this.#config.retryMaximumMilliseconds,
      resolvedAddressesFingerprint: response.resolvedAddressesFingerprint,
      connectedAddress: response.connectedAddress,
      ...decision,
    });
    const { outcome, errorCode } = decision;
    return { processed: true, deliveryId: delivery.deliveryId, status: delivery.status, outcome, errorCode };
  }

  #outcome(protocol: WebhookAttempt["protocol"], response: WebhookTransportResponse | WebhookTransportError) {
    if (response instanceof WebhookTransportError) {
      const now = safeNow(this.#clock());
      if (response.code === "transport_cancelled" && response.beforeSend) {
        return {
          now, outcome: "RETRYABLE_FAILURE", errorCode: "transport_cancelled_before_send",
          retryDelayOverrideMilliseconds: 0,
        } as const;
      }
      const outcome = isUncertainTransportOutcome(response.code)
        ? "OUTCOME_UNKNOWN"
        : response.retryable ? "RETRYABLE_FAILURE" : "PERMANENT_FAILURE";
      return { now, outcome, errorCode: response.code } as const;
    }

    const { status } = response;
    const ack = assessDeliveryAck(response, protocol);
    const retryable = !ack.acknowledged && isRetryableAckFailure(status, protocol);
    const now = safeNow(this.#clock());
    const delay = retryable && (status === 429 || status === 503 || (status >= 300 && status < 400))
      ? parseRetryAfterMilliseconds(response.retryAfter, now, this.#config.retryMaximumMilliseconds)
      : null;
    return {
      now,
      outcome: ack.acknowledged ? "ACKNOWLEDGED" : retryable ? "RETRYABLE_FAILURE" : "PERMANENT_FAILURE",
      errorCode: ack.acknowledged ? null : ack.code,
      httpStatus: status,
      responseBytes: response.body.byteLength,
      responseFingerprint: response.responseFingerprint,
      ackCode: ack.code,
      ...(delay !== null ? { retryDelayOverrideMilliseconds: delay } : {}),
    } as const;
  }

  async #send(claimed: ClaimedWebhookAttempt, signal: AbortSignal | undefined) {
    if (claimed.preparationError) {
      throw new WebhookTransportError({ code: claimed.preparationError, message: "历史通知地址不符合当前易支付参数要求，停止投递", retryable: false, beforeSend: true });
    }
    const native = !claimed.attempt.protocol || claimed.attempt.protocol === "native";
    const previous = native && claimed.attempt.previousKeyId ? this.#config.previous : null;
    const beforeSend = () => {
      if (claimed.event.eventType === "PAYMENT_CONFIRMED" && this.#store.canDeliver &&
          !this.#store.canDeliver(claimed.event.eventId)) {
        throw new WebhookTransportError({ code: "payment_confirmation_revoked",
          message: "原付款确认已撤销，停止投递成功通知", retryable: false, beforeSend: true });
      }
      // DNS can outlast a rotation or a grace period. Reclaim with fresh credentials
      // instead of sending signatures different from the recorded attempt.
      if (this.#config.stillCurrent?.(claimed.attempt) === false || (native && claimed.attempt.previousKeyId &&
          (!previous || previous.keyId !== claimed.attempt.previousKeyId || previous.expiresAt <= this.#clock()))) {
        throw new WebhookTransportError({ code: "transport_cancelled",
          message: "通知配置或签名密钥已变化，将重新投递", retryable: true, beforeSend: true });
      }
    };
    beforeSend();
    if (!native) {
      if (!this.#transport.get || !claimed.attempt.requestUrl) {
        throw new WebhookTransportError({ code: "webhook_target_invalid", message: "易支付通知传输未配置", retryable: false, beforeSend: true });
      }
      return this.#transport.get({ targetUrl: claimed.attempt.requestUrl,
        timeoutMilliseconds: this.#config.timeoutMilliseconds, signal, beforeSend });
    }
    const body = Buffer.from(claimed.event.payloadJson, "utf8");
    const headers = webhookHeaders({
      siteId: claimed.target.apiClientId,
      timestamp: Math.floor(claimed.attempt.requestTimestamp / 1000),
      deliveryId: claimed.delivery.deliveryId,
      eventId: claimed.event.eventId,
      attemptNumber: claimed.attempt.attemptNumber,
      body,
    }, this.#config.secret, previous?.secret);

    return this.#transport.post({ targetUrl: claimed.target.targetUrl, body, headers,
      timeoutMilliseconds: this.#config.timeoutMilliseconds, signal, beforeSend });
  }
}

function isUncertainTransportOutcome(code: WebhookTransportErrorCode): boolean {
  return code === "transport_cancelled" ||
    code === "transport_timeout" ||
    code === "transport_network";
}

function isRetryableAckFailure(status: number, protocol: WebhookAttempt["protocol"]): boolean {
  return acceptsAckStatus(status, protocol) || (status >= 201 && status <= 204) ||
    (status >= 300 && status < 400) || status >= 500 ||
    [401, 403, 404, 408, 409, 419, 422, 425, 429].includes(status);
}

export function idleWebhookResult(): WebhookProcessResult {
  return { processed: false, deliveryId: null, status: null, outcome: null, errorCode: null };
}

function safeNow(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("webhook clock is invalid");
  return value;
}
