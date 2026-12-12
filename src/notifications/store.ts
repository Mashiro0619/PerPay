import { assertSiteResource } from "../sites/admin-scope.ts";
import { auditSiteContext } from "../audit/context.ts";
import { AdminOperationError } from "../database/admin-operation-store.ts";
import type { EpayCredentials } from "../epay/model.ts";
import { EMPTY_WEBHOOK_BODY_FINGERPRINT, epayConfirmationActive, prepareEpayAttempt } from "./epay.ts";
import { readSite } from "../sites/store.ts";
import {
  buildSiteInClause,
  normalizeSiteClientIds,
  siteClientIdSchema,
} from "../sites/model.ts";
import { normalizeListQuery, DELIVERY_SORT_FIELDS, type DeliverySort, type ListQuery, type ListPosition } from "../shared/list-query.ts";
import { listKeyset, listSearch, listCreatedDates } from "../database/list-query.ts";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { DatabaseSync } from "node:sqlite";

import type { AppDatabase } from "../database/database.ts";
import { appendAuditEvent } from "../database/identity-store.ts";
import { LIVE_NOTIFICATION_TARGET } from "./live-target.ts";
import {
  MAX_WEBHOOK_BATCH_ITEMS,
  MAX_WEBHOOK_RESPONSE_BYTES,
  deriveBatchRedeliveryId,
  webhookDeliveryRequestFingerprint,
  webhookRetryDelayMilliseconds,
  isValidWebhookReason,
  type WebhookAttempt,
  type WebhookAttemptOutcome,
  type WebhookBatchRedeliverItemResult,
  type WebhookBatchRedeliverResult,
  type WebhookBatchRetryResult,
  type WebhookDelivery,
  type WebhookDeliveryStatus,
  type WebhookEvent,
  type WebhookTargetFormat,
} from "./model.ts";

type DatabaseOwner = Pick<AppDatabase, "read" | "write">;

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
const MAX_LEASE_MILLISECONDS = 120_000;
const REDELIVERY_BLOCKED_REASON_SQL = `CASE
  WHEN outbox.event_type = 'PAYMENT_CONFIRMED'
   AND NOT EXISTS (
     SELECT 1 FROM payment_orders AS confirmed_order
      JOIN payment_matches AS confirmed_match
        ON confirmed_match.created_by_operation_id = outbox.financial_operation_id
     WHERE confirmed_order.order_id = outbox.aggregate_id
       AND confirmed_order.payment_status = 'CONFIRMED'
       AND confirmed_match.status = 'SETTLED'
   )
  THEN 'payment_confirmation_revoked'
  ELSE NULL
END AS redelivery_blocked_reason`;

const EFFECTIVE_DELIVERY_ATTEMPTS_SQL = `(delivery.attempt_count - (
  SELECT COUNT(*) FROM webhook_attempts AS cancelled_attempt
   WHERE cancelled_attempt.delivery_id = delivery.delivery_id
     AND cancelled_attempt.error_code = 'transport_cancelled_before_send'
))`;

const EFFECTIVE_TABLE_ATTEMPTS_SQL = `(attempt_count - (
  SELECT COUNT(*) FROM webhook_attempts AS cancelled_attempt
   WHERE cancelled_attempt.delivery_id = webhook_deliveries.delivery_id
     AND cancelled_attempt.error_code = 'transport_cancelled_before_send'
))`;

export interface WebhookSigningKey {
  readonly keyVersion: number;
  readonly keyId: string;
  readonly secretFingerprint: string;
  readonly activatedAt: number;
  readonly retiredAt: number | null;
}

export interface WebhookTargetProjection {
  readonly targetId: string;
  readonly orderId: string;
  readonly apiClientId: string;
  readonly format: WebhookTargetFormat;
  readonly targetUrl: string;
  readonly allowedOrigin: string;
  readonly urlFingerprint: string;
  readonly createdAt: number;
}

export interface ClaimedWebhookAttempt {
  readonly preparationError?: "webhook_target_invalid" | undefined;
  readonly delivery: WebhookDelivery;
  readonly event: WebhookEvent;
  readonly target: WebhookTargetProjection;
  readonly attempt: WebhookAttempt;
  readonly key: WebhookSigningKey;
}

export interface CompleteWebhookAttemptInput {
  readonly deliveryId: string;
  readonly attemptId: string;
  readonly leaseToken: string;
  readonly outcome: Exclude<WebhookAttemptOutcome, "STARTED">;
  readonly now: number;
  readonly maximumAttempts: number;
  readonly retryBaseMilliseconds: number;
  readonly retryMaximumMilliseconds: number;
  readonly retryDelayOverrideMilliseconds?: number | null;
  readonly resolvedAddressesFingerprint?: string | null;
  readonly connectedAddress?: string | null;
  readonly httpStatus?: number | null;
  readonly responseBytes?: number | null;
  readonly responseFingerprint?: string | null;
  readonly ackCode?: string | null;
  readonly errorCode?: string | null;
}

export interface WebhookReplayResult {
  readonly delivery: WebhookDelivery;
  readonly replayed: boolean;
}

export interface ClaimDeliveryForRetryInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryId: string;
  readonly actorId: string;
  readonly activeAllowedOrigin: string | null;
  readonly now: number;
  readonly leaseMilliseconds: number;
  readonly maximumAttempts: number;
  readonly siteRevision?: number | undefined;
  readonly secretFingerprint?: string | undefined;
  readonly epayCredentials?: EpayCredentials | null | undefined;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
  readonly recordAudit?: boolean | undefined;
}

export interface InspectRetryEligibilityInput {
  readonly expectedClientId?: string | undefined;
  readonly deliveryId: string;
  readonly actorId: string;
  readonly activeAllowedOrigin: string | null;
  readonly now: number;
  readonly maximumAttempts: number;
  readonly siteRevision?: number | undefined;
  readonly secretFingerprint?: string | undefined;
  readonly epayCredentials?: EpayCredentials | null | undefined;
}

export interface ReplayWebhookBatchInput {
  readonly expectedClientId?: string | undefined;
  readonly operationId: string;
  readonly deliveryIds: readonly string[];
  readonly actorId: string;
  readonly reason: string;
  readonly activeAllowedOrigin: string | null;
  readonly now: number;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
}

export interface WebhookDeliveryPage {
  readonly deliveries: readonly WebhookDeliverySummary[];
  readonly nextCursor: WebhookDeliveryCursor | null;
}

export interface WebhookDeliverySummary {
  readonly isLatest: boolean;
  readonly redeliveryBlockedReason: "payment_confirmation_revoked" | null;
  readonly lastHttpStatus: number | null;
  readonly delivery: WebhookDelivery;
  readonly eventType: string;
  readonly orderId: string;
  readonly targetFormat: WebhookTargetFormat;
  readonly targetUrl: string;
  readonly targetUrlFingerprint: string;
}

export interface WebhookDeliveryCursor {
  readonly position?: ListPosition;
  readonly createdAt: number;
  readonly deliveryId: string;
}

export interface WebhookDeliveryDetail {
  readonly isLatest: boolean;
  readonly latestDeliveryId: string;
  readonly redeliveryBlockedReason: "payment_confirmation_revoked" | null;
  readonly delivery: WebhookDelivery;
  readonly event: WebhookEvent;
  readonly target: WebhookTargetProjection;
  readonly attempts: readonly WebhookAttempt[];
}

export interface WebhookDeliveryDetailPage {
  readonly deliveries: readonly WebhookDeliveryDetail[];
  readonly nextCursor: WebhookDeliveryCursor | null;
}

export type WebhookStoreErrorCode =
  | "webhook_delivery_not_found"
  | "webhook_operation_conflict"
  | "webhook_delivery_state_conflict"
  | "webhook_payment_confirmation_revoked"
  | "webhook_disabled"
  | "webhook_target_inactive"
  | "webhook_unavailable"
  | "webhook_signing_key_rollback"
  | "webhook_signing_key_unavailable";

export class WebhookStoreError extends Error {
  readonly code: WebhookStoreErrorCode;

  constructor(code: WebhookStoreErrorCode, message: string) {
    super(message);
    this.name = "WebhookStoreError";
    this.code = code;
  }
}

export class WebhookStore {
  readonly #database: DatabaseOwner;

  constructor(database: DatabaseOwner) {
    this.#database = database;
  }

  isPaymentConfirmationActive(eventId: string): boolean {
    return this.#database.read(connection => isPaymentConfirmationDeliverable(connection, eventId));
  }

  syncSigningKey(input: {
    readonly secretFingerprint: string;
    readonly now: number;
  }): WebhookSigningKey {
    assertFingerprint(input.secretFingerprint, "webhook signing key fingerprint");
    assertTime(input.now, "webhook signing key time");
    throw new Error("website scope is required for notification keys");
  }

  counts(options: { readonly activePendingOnly?: boolean } = {}): {
    readonly pending: number;
    readonly dead: number;
  } {
    const detailed = this.detailedCounts(options);
    return {
      pending: detailed.pending,
      dead: detailed.dead,
    };
  }

  detailedCounts(options: { readonly activePendingOnly?: boolean } = {}): {
    readonly pending: number;
    readonly dead: number;
    readonly queued: number;
    readonly leased: number;
    readonly retryWait: number;
  } {
    return this.#database.read((connection) => {
      const activePending = options.activePendingOnly === true && hasSitesTable(connection);
      // Paused websites and inactive origins keep historical queues out of active counts.
      const pendingScope = activePending ? `AND EXISTS (
        SELECT 1 FROM webhook_targets AS target JOIN sites AS site ON site.client_id = target.api_client_id
         WHERE target.target_id = delivery.target_id AND ${LIVE_NOTIFICATION_TARGET}
           AND site.deleted_at IS NULL AND json_extract(site.configuration, '$.notifications_enabled') = 1
           AND json_extract(site.configuration, '$.notification_origin') = target.allowed_origin
      )` : "";
      const row = connection
        .prepare(
          `SELECT
             COALESCE(SUM(delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') ${pendingScope}), 0) AS pending,
             COALESCE(SUM(delivery.status = 'PENDING' ${pendingScope}), 0) AS queued,
             COALESCE(SUM(delivery.status = 'LEASED' ${pendingScope}), 0) AS leased,
             COALESCE(SUM(delivery.status = 'RETRY_WAIT' ${pendingScope}), 0) AS retry_wait,
             COALESCE(SUM(
               delivery.status = 'DEAD_LETTER' AND NOT EXISTS (
                 SELECT 1 FROM webhook_deliveries AS successor
                  WHERE successor.predecessor_delivery_id = delivery.delivery_id
               )
             ), 0) AS dead
             FROM webhook_deliveries AS delivery
            WHERE delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT', 'DEAD_LETTER')`,
        )
        .get() as {
          pending: bigint | number;
          queued: bigint | number;
          leased: bigint | number;
          retry_wait: bigint | number;
          dead: bigint | number;
        };
      return {
        pending: toSafeInteger(row.pending, "webhook pending count"),
        dead: toSafeInteger(row.dead, "webhook dead letter count"),
        queued: toSafeInteger(row.queued, "webhook queued count"),
        leased: toSafeInteger(row.leased, "webhook leased count"),
        retryWait: toSafeInteger(row.retry_wait, "webhook retry wait count"),
      };
    });
  }

  materialize(limit: number, now: number, clientId?: string, allowedOrigin?: string | null): number {
    if (clientId !== undefined) siteClientIdSchema.parse(clientId);
    if (allowedOrigin !== undefined && allowedOrigin !== null) {
      assertActiveAllowedOrigin(allowedOrigin);
    }
    assertPositiveInteger(limit, "webhook materialize limit");
    assertTime(now, "webhook materialize time");
    return this.#database.write((connection) => {
      const rows = connection
        .prepare(
          `SELECT outbox.outbox_event_id, outbox.financial_operation_id,
                  outbox.aggregate_id, outbox.aggregate_version, outbox.event_type,
                  outbox.payload_json, outbox.payload_fingerprint,
                  outbox.created_at AS event_created_at,
                  target.target_id, target.order_id, target.api_client_id,
                  target.target_format, target.target_url, target.allowed_origin,
                  target.url_fingerprint, target.created_at AS target_created_at
             FROM outbox_events AS outbox
             JOIN webhook_targets AS target ON target.order_id = outbox.aggregate_id
            WHERE (? IS NULL OR target.api_client_id = ?)
              AND (? IS NULL OR target.allowed_origin = ?)
              AND ${LIVE_NOTIFICATION_TARGET}
              AND (target.target_format = 'NATIVE_JSON_V1' OR outbox.event_type = 'PAYMENT_CONFIRMED')
              AND NOT EXISTS (
                    SELECT 1 FROM webhook_deliveries AS delivery
                     WHERE delivery.outbox_event_id = outbox.outbox_event_id
                       AND delivery.target_id = target.target_id
                       AND delivery.generation = 1
                  )
            ORDER BY outbox.created_at, outbox.outbox_event_id
            LIMIT ?`,
        )
        .all(
          clientId ?? null,
          clientId ?? null,
          allowedOrigin ?? null,
          allowedOrigin ?? null,
          limit,
        ) as unknown as MaterializationRow[];
      let inserted = 0;
      for (const row of rows) {
        const deliveryTime = Math.max(
          now,
          toSafeInteger(row.event_created_at, "webhook event time"),
          toSafeInteger(row.target_created_at, "webhook target time"),
        );
        const requestFingerprint = webhookDeliveryRequestFingerprint({
          eventId: row.outbox_event_id,
          targetId: row.target_id,
          generation: 1,
          predecessorDeliveryId: null,
          requestedByType: "SYSTEM",
          requestedByActorId: null,
          reason: null,
        });
        const result = connection
          .prepare(
            `INSERT INTO webhook_deliveries(
               delivery_id, outbox_event_id, target_id, generation,
               predecessor_delivery_id, request_key, request_fingerprint,
               request_fingerprint_version, requested_by_type, requested_by_actor_id,
               reason, status, attempt_count, next_attempt_at, lease_token,
               lease_expires_at, acknowledged_at, dead_lettered_at, last_error_code,
               created_at, updated_at
             ) VALUES (?, ?, ?, 1, NULL, ?, ?, 1, 'SYSTEM', NULL, NULL,
                       'PENDING', 0, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
          )
          .run(
            randomUUID(),
            row.outbox_event_id,
            row.target_id,
            row.outbox_event_id,
            requestFingerprint,
            deliveryTime,
            deliveryTime,
            deliveryTime,
          );
        assertChangedOnce(result.changes, "webhook delivery materialization");
        inserted += 1;
      }
      return inserted;
    });
  }

  claimNext(input: {
    readonly epayCredentials?: EpayCredentials | null;
    readonly clientId?: string;
    readonly siteRevision?: number;
    readonly secretFingerprint?: string;
    readonly now: number;
    readonly leaseMilliseconds: number;
    readonly maximumAttempts: number;
  }): ClaimedWebhookAttempt | null {
    assertTime(input.now, "webhook claim time");
    if (input.clientId !== undefined) siteClientIdSchema.parse(input.clientId);
    if (
      !Number.isSafeInteger(input.leaseMilliseconds) ||
      input.leaseMilliseconds < 1 ||
      input.leaseMilliseconds > MAX_LEASE_MILLISECONDS
    ) {
      throw new RangeError("webhook lease duration is invalid");
    }
    assertPositiveInteger(input.maximumAttempts, "webhook maximum attempts");
    return this.#database.write((connection) => {
      recoverExpiredLeases(connection, input.now);
      let activeAllowedOrigin: string | null = null;
      if (input.clientId !== undefined) {
        const site = readSite(connection, input.clientId);
        if (!site || !site.configuration.notifications_enabled || !site.configuration.notification_origin || site.revision !== input.siteRevision) return null;
        activeAllowedOrigin = site.configuration.notification_origin;
      }
      const nativeKey = readActiveSigningKey(connection, input.clientId);
      deadLetterExhaustedDeliveries(connection, input.maximumAttempts, input.now, input.clientId, activeAllowedOrigin);
      const claimableFormats: WebhookTargetFormat[] = [];
      if (
        nativeKey !== null &&
        (input.secretFingerprint === undefined || nativeKey.secretFingerprint === input.secretFingerprint)
      ) {
        claimableFormats.push("NATIVE_JSON_V1");
      }
      if (input.epayCredentials?.v1KeyId && input.epayCredentials.v1Key && input.epayCredentials.v1Fingerprint) {
        claimableFormats.push("EPAY_V1");
      }
      if (
        input.epayCredentials?.platformKeyId &&
        input.epayCredentials.platformPrivateKey &&
        input.epayCredentials.platformFingerprint
      ) {
        claimableFormats.push("EPAY_V2");
      }
      if (claimableFormats.length === 0) return null;
      const formatPlaceholders = claimableFormats.map(() => "?").join(", ");
      const row = connection
        .prepare(
          `SELECT delivery.delivery_id, delivery.outbox_event_id, delivery.target_id,
                  delivery.generation, delivery.predecessor_delivery_id,
                  delivery.request_key, delivery.request_fingerprint,
                  delivery.requested_by_type, delivery.requested_by_actor_id,
                  delivery.reason, delivery.status, delivery.attempt_count,
                  delivery.next_attempt_at, delivery.acknowledged_at,
                  delivery.dead_lettered_at, delivery.last_error_code,
                  delivery.created_at, delivery.updated_at,
                  outbox.event_type, outbox.aggregate_id, outbox.aggregate_version,
                  outbox.payload_json, outbox.payload_fingerprint,
                  outbox.created_at AS event_created_at,
                  target.order_id, target.api_client_id, target.target_format,
                  target.target_url, target.allowed_origin, target.url_fingerprint,
                  target.created_at AS target_created_at
             FROM webhook_deliveries AS delivery
             JOIN outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
             JOIN webhook_targets AS target ON target.target_id = delivery.target_id
            WHERE (? IS NULL OR target.api_client_id = ?) AND delivery.status IN ('PENDING', 'RETRY_WAIT')
              AND ${LIVE_NOTIFICATION_TARGET}
              AND (? IS NULL OR target.allowed_origin = ?)
              AND target.target_format IN (${formatPlaceholders})
              AND delivery.next_attempt_at <= ?
              AND ${EFFECTIVE_DELIVERY_ATTEMPTS_SQL} < ?
            ORDER BY delivery.next_attempt_at, delivery.created_at, delivery.delivery_id
            LIMIT 1`,
        )
        .get(input.clientId ?? null, input.clientId ?? null, activeAllowedOrigin, activeAllowedOrigin, ...claimableFormats, input.now, input.maximumAttempts) as ClaimRow | undefined;
      if (!row) return null;
      const compatible = row.target_format !== "NATIVE_JSON_V1";
      const epay = compatible && input.epayCredentials
        ? prepareEpayAttempt(connection, { orderId: row.order_id, targetUrl: row.target_url, credentials: input.epayCredentials, now: input.now })
        : null;
      if (compatible && !epay) return null;
      const key = epay?.key ?? nativeKey;
      if (!key || (!compatible && input.secretFingerprint !== undefined && key.secretFingerprint !== input.secretFingerprint)) return null;
      const attemptNumber = toSafeInteger(row.attempt_count, "webhook attempt count") + 1;
      const leaseToken = randomUUID();
      const leaseExpiresAt = input.now + input.leaseMilliseconds;
      assertTime(leaseExpiresAt, "webhook lease expiry time");
      const claimed = connection
        .prepare(
          `UPDATE webhook_deliveries
              SET status = 'LEASED', attempt_count = ?, lease_token = ?,
                  lease_expires_at = ?, updated_at = ?
            WHERE delivery_id = ? AND status IN ('PENDING', 'RETRY_WAIT')`,
        )
        .run(attemptNumber, leaseToken, leaseExpiresAt, input.now, row.delivery_id);
      assertChangedOnce(claimed.changes, "webhook delivery lease");
      const attemptId = randomUUID();
      const epaySchema = hasEpayAttemptSchema(connection);
      const attemptInsert = connection
        .prepare(
          `INSERT INTO webhook_attempts(
             attempt_id, delivery_id, attempt_number, lease_token, key_version,
             request_timestamp, request_body_fingerprint, outcome,
             resolved_addresses_fingerprint, connected_address, http_status,
             response_bytes, response_fingerprint, ack_code, error_code,
             started_at, finished_at${epaySchema ? ", protocol, epay_key_id, request_method, request_url, request_fingerprint" : ""}
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'STARTED', NULL, NULL, NULL,
                     NULL, NULL, NULL, NULL, ?, NULL${epaySchema ? ", ?, ?, ?, ?, ?" : ""})`,
        )
        .run(
          attemptId,
          row.delivery_id,
          attemptNumber,
          leaseToken,
          epay ? null : key.keyVersion,
          input.now,
          epay ? EMPTY_WEBHOOK_BODY_FINGERPRINT : row.payload_fingerprint,
          input.now,
          ...(epaySchema ? [epay?.protocol ?? "native", epay ? key.keyId : null, epay ? "GET" : "POST",
            epay?.requestUrl ?? null, epay?.requestFingerprint ?? null] : []),
        );
      assertChangedOnce(attemptInsert.changes, "webhook attempt start");
      const delivery = mapDelivery({
        ...row,
        status: "LEASED",
        attempt_count: attemptNumber,
        lease_token: leaseToken,
        lease_expires_at: leaseExpiresAt,
        updated_at: input.now,
      });
      const event = mapEvent(row);
      const target = mapTarget(row);
      const attempt: WebhookAttempt = {
        attemptId,
        deliveryId: row.delivery_id,
        attemptNumber,
        leaseToken,
        keyVersion: key.keyVersion,
        keyId: key.keyId,
        requestTimestamp: input.now,
        requestBodyFingerprint: epay ? EMPTY_WEBHOOK_BODY_FINGERPRINT : row.payload_fingerprint,
        ...(epay ? { protocol: epay.protocol, requestMethod: "GET" as const, requestUrl: epay.requestUrl, requestFingerprint: epay.requestFingerprint } : {}),
        outcome: "STARTED",
        resolvedAddressesFingerprint: null,
        connectedAddress: null,
        httpStatus: null,
        responseBytes: null,
        responseFingerprint: null,
        ackCode: null,
        errorCode: null,
        startedAt: input.now,
        finishedAt: null,
      };
      return { delivery, event, target, attempt, key, ...(epay?.preparationError ? { preparationError: epay.preparationError } : {}) };
    });
  }

  completeAttempt(input: CompleteWebhookAttemptInput): WebhookDelivery {
    assertUuid(input.deliveryId, "webhook delivery ID");
    assertUuid(input.attemptId, "webhook attempt ID");
    assertUuid(input.leaseToken, "webhook lease token");
    assertTime(input.now, "webhook completion time");
    assertPositiveInteger(input.maximumAttempts, "webhook maximum attempts");
    if (!isTerminalAttemptOutcome(input.outcome)) {
      throw new RangeError("webhook attempt outcome is invalid");
    }
    return this.#database.write((connection) => {
      const current = connection
        .prepare(
          `SELECT delivery_id, status, attempt_count, lease_token, updated_at
             FROM webhook_deliveries WHERE delivery_id = ?`,
        )
        .get(input.deliveryId) as {
        delivery_id: string;
        status: string;
        attempt_count: bigint | number;
        lease_token: string | null;
        updated_at: bigint | number;
      } | undefined;
      if (
        !current ||
        current.status !== "LEASED" ||
        current.lease_token !== input.leaseToken
      ) {
        throw new WebhookStoreError(
          "webhook_delivery_state_conflict",
          "通知投递租约已经变化",
        );
      }
      const attemptNumber = toSafeInteger(current.attempt_count, "webhook attempt count");
      const attempt = connection
        .prepare(
          `SELECT attempt_id, started_at, ${hasEpayAttemptSchema(connection) ? "protocol" : "'native' AS protocol"} FROM webhook_attempts
            WHERE delivery_id = ? AND attempt_number = ? AND lease_token = ? AND outcome = 'STARTED'`,
        )
        .get(input.deliveryId, attemptNumber, input.leaseToken) as
        | { attempt_id: string; started_at: bigint | number; protocol: "native" | "epay_v1" | "epay_v2" }
        | undefined;
      if (!attempt || attempt.attempt_id !== input.attemptId) {
        throw new WebhookStoreError(
          "webhook_delivery_state_conflict",
          "通知尝试租约已经变化",
        );
      }
      const completionTime = Math.max(
        input.now,
        toSafeInteger(current.updated_at, "webhook delivery update time"),
        toSafeInteger(attempt.started_at, "webhook attempt start time"),
      );
      const evidence = validateCompleteAttemptEvidence(input, attempt.protocol);

      const {
        resolvedAddressesFingerprint,
        connectedAddress,
        httpStatus,
        responseBytes,
        responseFingerprint,
        ackCode,
        errorCode,
      } = evidence;
      const attemptUpdate = connection
        .prepare(
          `UPDATE webhook_attempts
              SET outcome = ?, resolved_addresses_fingerprint = ?, connected_address = ?,
                  http_status = ?, response_bytes = ?, response_fingerprint = ?,
                  ack_code = ?, error_code = ?, finished_at = ?
            WHERE attempt_id = ? AND outcome = 'STARTED'`,
        )
        .run(
          input.outcome,
          resolvedAddressesFingerprint,
          connectedAddress,
          httpStatus,
          responseBytes,
          responseFingerprint,
          ackCode,
          errorCode,
          completionTime,
          input.attemptId,
        );
      assertChangedOnce(attemptUpdate.changes, "webhook attempt completion");

      let status: "RETRY_WAIT" | "ACKNOWLEDGED" | "DEAD_LETTER";
      let nextAttemptAt = completionTime;
      let acknowledgedAt: number | null = null;
      let deadLetteredAt: number | null = null;
      let lastErrorCode: string | null = errorCode;
      const cancelledBeforeSendRow = connection
        .prepare(
          `SELECT COUNT(*) AS count FROM webhook_attempts
            WHERE delivery_id = ? AND error_code = 'transport_cancelled_before_send'`,
        )
        .get(input.deliveryId) as { count: bigint | number };
      const cancelledBeforeSendCount = toSafeInteger(
        cancelledBeforeSendRow.count,
        "webhook cancelled attempt count",
      );
      const effectiveAttempts = Math.max(0, attemptNumber - cancelledBeforeSendCount);
      if (input.outcome === "ACKNOWLEDGED") {
        status = "ACKNOWLEDGED";
        acknowledgedAt = completionTime;
        lastErrorCode = null;
      } else if (
        (input.outcome === "RETRYABLE_FAILURE" || input.outcome === "OUTCOME_UNKNOWN") &&
        effectiveAttempts < input.maximumAttempts
      ) {
        status = "RETRY_WAIT";
        let delayMilliseconds: number;
        if (
          input.retryDelayOverrideMilliseconds !== undefined &&
          input.retryDelayOverrideMilliseconds !== null
        ) {
          if (
            !Number.isSafeInteger(input.retryDelayOverrideMilliseconds) ||
            input.retryDelayOverrideMilliseconds < 0 ||
            input.retryDelayOverrideMilliseconds > input.retryMaximumMilliseconds
          ) {
            throw new RangeError("webhook retry delay override is invalid");
          }
          delayMilliseconds = input.retryDelayOverrideMilliseconds;
        } else {
          delayMilliseconds = webhookRetryDelayMilliseconds({
            deliveryId: input.deliveryId,
            attemptNumber: Math.max(1, effectiveAttempts),
            baseMilliseconds: input.retryBaseMilliseconds,
            maximumMilliseconds: input.retryMaximumMilliseconds,
          });
        }
        nextAttemptAt = completionTime + delayMilliseconds;
        assertTime(nextAttemptAt, "webhook next attempt time");
      } else {
        status = "DEAD_LETTER";
        deadLetteredAt = completionTime;
      }
      const deliveryUpdate = connection
        .prepare(
          `UPDATE webhook_deliveries
              SET status = ?, next_attempt_at = ?, lease_token = NULL,
                  lease_expires_at = NULL, acknowledged_at = ?, dead_lettered_at = ?,
                  last_error_code = ?, updated_at = ?
            WHERE delivery_id = ? AND status = 'LEASED' AND lease_token = ?`,
        )
        .run(
          status,
          nextAttemptAt,
          acknowledgedAt,
          deadLetteredAt,
          lastErrorCode,
          completionTime,
          input.deliveryId,
          input.leaseToken,
        );
      assertChangedOnce(deliveryUpdate.changes, "webhook delivery completion");
      const row = connection
        .prepare("SELECT * FROM webhook_deliveries WHERE delivery_id = ?")
        .get(input.deliveryId) as DeliveryRow | undefined;
      if (!row) throw new Error("completed webhook delivery cannot be read");
      return mapDelivery(row);
    });
  }

  recoverExpired(now: number): number {
    assertTime(now, "webhook recovery time");
    return this.#database.write((connection) => recoverExpiredLeases(connection, now));
  }

  replay(input: {
    readonly expectedClientId?: string | undefined;
    readonly redeliveryId: string;
    readonly deliveryId: string;
    readonly actorId: string;
    readonly reason: string;
    readonly activeAllowedOrigin: string | null;
    readonly now: number;
    readonly requestId?: string | undefined;
    readonly remoteAddressHash?: string | undefined;
  }): WebhookReplayResult {
    assertUuid(input.redeliveryId, "webhook redelivery ID");
    assertUuid(input.deliveryId, "webhook delivery ID");
    assertIdentifier(input.actorId, "webhook actor ID");
    assertReason(input.reason);
    assertActiveAllowedOrigin(input.activeAllowedOrigin);
    assertTime(input.now, "webhook replay time");
    return this.#database.write((connection) => {
      const outcome = replayOnConnection(connection, input, {
        allowedStatuses: ["ACKNOWLEDGED", "DEAD_LETTER"],
        recordAudit: true,
      });
      return { delivery: outcome.delivery, replayed: outcome.replayed };
    });
  }

  replayBatch(input: ReplayWebhookBatchInput): WebhookBatchRedeliverResult {
    assertUuid(input.operationId, "webhook batch operation ID");
    assertIdentifier(input.actorId, "webhook actor ID");
    assertReason(input.reason);
    assertActiveAllowedOrigin(input.activeAllowedOrigin);
    assertTime(input.now, "webhook batch replay time");
    if (input.deliveryIds.length < 1 || input.deliveryIds.length > MAX_WEBHOOK_BATCH_ITEMS) {
      throw new RangeError("webhook batch delivery count is invalid");
    }
    const uniqueIds: string[] = [];
    const seen = new Set<string>();
    for (const deliveryId of input.deliveryIds) {
      assertUuid(deliveryId, "webhook delivery ID");
      if (seen.has(deliveryId)) continue;
      seen.add(deliveryId);
      uniqueIds.push(deliveryId);
    }
    return this.#database.write((connection) => {
      const items: WebhookBatchRedeliverItemResult[] = [];
      let createdCount = 0;
      let replayedCount = 0;
      let skippedCount = 0;
      let latestReplayTime = input.now;
      const createdSiteIds = new Set<string>();
      for (const deliveryId of uniqueIds) {
        const redeliveryId = deriveBatchRedeliveryId(input.operationId, deliveryId);
        try {
          const result = replayOnConnection(
            connection,
            {
              expectedClientId: input.expectedClientId,
              redeliveryId,
              deliveryId,
              actorId: input.actorId,
              reason: input.reason,
              activeAllowedOrigin: input.activeAllowedOrigin,
              now: input.now,
              requestId: input.requestId,
              remoteAddressHash: input.remoteAddressHash,
            },
            {
              allowedStatuses: ["DEAD_LETTER"],
              recordAudit: false,
            },
          );
          if (result.replayed) {
            replayedCount += 1;
            items.push({
              sourceDeliveryId: deliveryId,
              outcome: "replayed",
              delivery: result.delivery,
              code: null,
              message: null,
            });
          } else {
            createdCount += 1;
            latestReplayTime = Math.max(latestReplayTime, result.delivery.createdAt);
            if (result.siteId) createdSiteIds.add(result.siteId);
            items.push({
              sourceDeliveryId: deliveryId,
              outcome: "created",
              delivery: result.delivery,
              code: null,
              message: null,
            });
          }
        } catch (error) {
          if (error instanceof WebhookStoreError || error instanceof AdminOperationError) {
            skippedCount += 1;
            items.push({
              sourceDeliveryId: deliveryId,
              outcome: "skipped",
              delivery: null,
              code: error.code,
              message: error.message,
            });
            continue;
          }
          throw error;
        }
      }
      if (createdCount > 0) {
        const inferredSiteId = input.expectedClientId ??
          (createdSiteIds.size === 1 ? [...createdSiteIds][0] ?? null : null);
        appendAuditEvent(connection, {
          occurredAt: latestReplayTime,
          actorType: "ADMIN",
          actorId: input.actorId,
          action: "webhook.delivery_batch_redelivered",
          outcome: "SUCCESS",
          subjectType: "webhook_delivery",
          subjectId: input.operationId,
          requestId: input.requestId,
          remoteAddressHash: input.remoteAddressHash,
          context: auditSiteContext(connection, inferredSiteId),
          details: {
            operation_id: input.operationId,
            delivery_count: uniqueIds.length,
            created_count: createdCount,
            replayed_count: replayedCount,
            skipped_count: skippedCount,
            reason: input.reason,
          },
        });
      }
      return {
        operationId: input.operationId,
        createdCount,
        replayedCount,
        skippedCount,
        items,
      };
    });
  }

  inspectRetryEligibility(input: InspectRetryEligibilityInput): WebhookDelivery {
    assertUuid(input.deliveryId, "webhook delivery ID");
    assertIdentifier(input.actorId, "webhook actor ID");
    assertActiveAllowedOrigin(input.activeAllowedOrigin);
    assertTime(input.now, "webhook retry time");
    assertPositiveInteger(input.maximumAttempts, "webhook maximum attempts");
    return this.#database.read((connection) => {
      const candidate = validateRetryCandidate(connection, input);
      return mapDelivery(candidate.row);
    });
  }

  acceptBatchRetry(
    input: {
      readonly expectedClientId?: string | undefined;
      readonly actorId: string;
      readonly now: number;
      readonly requestId?: string | undefined;
      readonly remoteAddressHash?: string | undefined;
    },
    prepare: (claim: WebhookStore["claimDeliveryForRetry"]) => {
      readonly result: WebhookBatchRetryResult;
      readonly siteIds: ReadonlySet<string>;
    },
  ): WebhookBatchRetryResult {
    assertIdentifier(input.actorId, "webhook actor ID");
    assertTime(input.now, "webhook batch retry audit time");
    return this.#database.write((connection) => {
      const { result, siteIds } = prepare(item => this.#claimDeliveryForRetry(connection, item));
      if (result.acceptedCount === 0) return result;

      const inferredSiteId = input.expectedClientId ??
        (siteIds.size === 1 ? [...siteIds][0]! : null);
      appendAuditEvent(connection, {
        occurredAt: input.now,
        actorType: "ADMIN",
        actorId: input.actorId,
        action: "webhook.delivery_batch_retried",
        outcome: "SUCCESS",
        subjectType: "webhook_delivery",
        subjectId: input.requestId ?? randomUUID(),
        requestId: input.requestId,
        remoteAddressHash: input.remoteAddressHash,
        context: auditSiteContext(connection, inferredSiteId),
        details: {
          delivery_count: result.items.length,
          accepted_count: result.acceptedCount,
          queued_count: result.queuedCount,
          skipped_count: result.skippedCount,
        },
      });
      return result;
    });
  }

  claimDeliveryForRetry(input: ClaimDeliveryForRetryInput): ClaimedWebhookAttempt {
    return this.#database.write((connection) => this.#claimDeliveryForRetry(connection, input));
  }

  #claimDeliveryForRetry(connection: DatabaseSync, input: ClaimDeliveryForRetryInput): ClaimedWebhookAttempt {
    assertUuid(input.deliveryId, "webhook delivery ID");
    assertIdentifier(input.actorId, "webhook actor ID");
    assertActiveAllowedOrigin(input.activeAllowedOrigin);
    assertTime(input.now, "webhook retry time");
    if (
      !Number.isSafeInteger(input.leaseMilliseconds) ||
      input.leaseMilliseconds < 1 ||
      input.leaseMilliseconds > MAX_LEASE_MILLISECONDS
    ) {
      throw new RangeError("webhook lease duration is invalid");
    }
    assertPositiveInteger(input.maximumAttempts, "webhook maximum attempts");
    const { row, retryTime, previousAttempts, epay, key } = validateRetryCandidate(connection, input);
    recoverExpiredLeases(connection, input.now);
    const attemptNumber = previousAttempts + 1;
    const leaseToken = randomUUID();
    const leaseExpiresAt = retryTime + input.leaseMilliseconds;
    assertTime(leaseExpiresAt, "webhook lease expiry time");
    const claimed = connection
      .prepare(
        `UPDATE webhook_deliveries
            SET status = 'LEASED', attempt_count = ?, lease_token = ?,
                lease_expires_at = ?, updated_at = ?
          WHERE delivery_id = ? AND status = 'RETRY_WAIT'
          RETURNING *`,
      )
      .get(attemptNumber, leaseToken, leaseExpiresAt, retryTime, row.delivery_id) as DeliveryRow | undefined;
    if (!claimed) throw new Error("webhook manual retry lease could not be acquired");
    const attemptId = randomUUID();
    const epaySchema = hasEpayAttemptSchema(connection);
    const attemptInsert = connection
      .prepare(
        `INSERT INTO webhook_attempts(
           attempt_id, delivery_id, attempt_number, lease_token, key_version,
           request_timestamp, request_body_fingerprint, outcome,
           resolved_addresses_fingerprint, connected_address, http_status,
           response_bytes, response_fingerprint, ack_code, error_code,
           started_at, finished_at${epaySchema ? ", protocol, epay_key_id, request_method, request_url, request_fingerprint" : ""}
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'STARTED', NULL, NULL, NULL,
                   NULL, NULL, NULL, NULL, ?, NULL${epaySchema ? ", ?, ?, ?, ?, ?" : ""})`,
      )
      .run(
        attemptId,
        row.delivery_id,
        attemptNumber,
        leaseToken,
        epay ? null : key.keyVersion,
        retryTime,
        epay ? EMPTY_WEBHOOK_BODY_FINGERPRINT : row.payload_fingerprint,
        retryTime,
        ...(epaySchema ? [epay?.protocol ?? "native", epay ? key.keyId : null, epay ? "GET" : "POST",
          epay?.requestUrl ?? null, epay?.requestFingerprint ?? null] : []),
      );
    assertChangedOnce(attemptInsert.changes, "webhook manual retry attempt start");
    if (input.recordAudit !== false) {
      appendAuditEvent(connection, {
        occurredAt: retryTime,
        actorType: "ADMIN",
        actorId: input.actorId,
        action: "webhook.delivery_retried",
        outcome: "SUCCESS",
        subjectType: "webhook_delivery",
        subjectId: row.delivery_id,
        requestId: input.requestId,
        remoteAddressHash: input.remoteAddressHash,
        context: auditSiteContext(connection, row.api_client_id),
        details: {
          delivery_id: row.delivery_id,
          event_id: row.outbox_event_id,
          order_id: row.order_id,
          attempt_number: attemptNumber,
          site_id: row.api_client_id,
        },
      });
    }
    const delivery = mapDelivery(claimed);
    const event = mapEvent(row);
    const target = mapTarget(row);
    const attempt: WebhookAttempt = {
      attemptId,
      deliveryId: row.delivery_id,
      attemptNumber,
      leaseToken,
      keyVersion: key.keyVersion,
      keyId: key.keyId,
      requestTimestamp: retryTime,
      requestBodyFingerprint: epay ? EMPTY_WEBHOOK_BODY_FINGERPRINT : row.payload_fingerprint,
      ...(epay ? { protocol: epay.protocol, requestMethod: "GET" as const, requestUrl: epay.requestUrl, requestFingerprint: epay.requestFingerprint } : {}),
      outcome: "STARTED",
      resolvedAddressesFingerprint: null,
      connectedAddress: null,
      httpStatus: null,
      responseBytes: null,
      responseFingerprint: null,
      ackCode: null,
      errorCode: null,
      startedAt: retryTime,
      finishedAt: null,
    };
    return { delivery, event, target, attempt, key, ...(epay?.preparationError ? { preparationError: epay.preparationError } : {}) };
  }

  eventForApiClient(apiClientId: string, eventId: string): WebhookEvent | null {
    assertIdentifier(apiClientId, "webhook API client ID");
    assertUuid(eventId, "webhook event ID");
    return this.#database.read((connection) => {
      const row = connection
        .prepare(
          `SELECT outbox_event_id, event_type, aggregate_id, aggregate_version,
                  payload_json, payload_fingerprint,
                  outbox.created_at AS event_created_at
             FROM outbox_events AS outbox
             JOIN payment_orders AS orders ON orders.order_id = outbox.aggregate_id
            WHERE orders.api_client_id = ? AND outbox.outbox_event_id = ?`,
        )
        .get(apiClientId, eventId) as EventRow | undefined;
      return row ? mapEvent(row) : null;
    });
  }

  delivery(deliveryId: string): WebhookDeliveryDetail | null {
    assertUuid(deliveryId, "webhook delivery ID");
    return this.#database.read((connection) => {
      const row = connection
        .prepare(
          `SELECT delivery.*, outbox.event_type, outbox.aggregate_id,
                  outbox.aggregate_version, outbox.payload_json,
                  outbox.payload_fingerprint, outbox.created_at AS event_created_at,
                  target.order_id, target.api_client_id, target.target_format,
                  target.target_url, target.allowed_origin,
                  target.url_fingerprint, target.created_at AS target_created_at,
                  (SELECT newer.delivery_id FROM webhook_deliveries AS newer
                    WHERE newer.outbox_event_id = delivery.outbox_event_id
                      AND newer.target_id = delivery.target_id ORDER BY newer.generation DESC LIMIT 1) AS latest_delivery_id,
                  ${REDELIVERY_BLOCKED_REASON_SQL}
             FROM webhook_deliveries AS delivery
             JOIN outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
             JOIN webhook_targets AS target ON target.target_id = delivery.target_id
            WHERE delivery.delivery_id = ?`,
        )
        .get(deliveryId) as DetailRow | undefined;
      if (!row) return null;
      const attempts = connection
        .prepare(
          `SELECT attempt_id, delivery_id, attempt_number,
              ${attemptEvidenceColumns(connection)},
                      lease_token, request_timestamp, request_body_fingerprint, outcome,
                  resolved_addresses_fingerprint, connected_address, http_status,
                  response_bytes, response_fingerprint, ack_code, error_code,
                  started_at, finished_at
             FROM webhook_attempts AS attempt
            WHERE delivery_id = ? ORDER BY attempt_number`,
        )
        .all(deliveryId) as unknown as AttemptRow[];
      return {
        isLatest: row.latest_delivery_id === row.delivery_id,
        latestDeliveryId: row.latest_delivery_id,
        redeliveryBlockedReason: row.redelivery_blocked_reason,
        delivery: mapDelivery(row),
        event: mapEvent(row),
        target: mapTarget(row),
        attempts: attempts.map(mapAttempt),
      };
    });
  }

  listDeliveriesForOrder(input: {
    readonly orderId: string;
    readonly cursor?: WebhookDeliveryCursor | null | undefined;
    readonly limit: number;
  }): WebhookDeliveryDetailPage {
    assertUuid(input.orderId, "webhook order ID");
    assertPositiveInteger(input.limit, "webhook order delivery page limit");
    if (input.limit > 200) {
      throw new RangeError("webhook order delivery page limit is too large");
    }
    if (input.cursor) {
      assertTime(input.cursor.createdAt, "webhook order delivery cursor time");
      assertUuid(input.cursor.deliveryId, "webhook order delivery cursor ID");
    }
    return this.#database.read((connection) => {
      const rows = connection
        .prepare(
          `SELECT delivery.*, outbox.event_type, outbox.aggregate_id,
                  outbox.aggregate_version, outbox.payload_json,
                  outbox.payload_fingerprint, outbox.created_at AS event_created_at,
                  target.order_id, target.api_client_id, target.target_format,
                  target.target_url, target.allowed_origin,
                  target.url_fingerprint, target.created_at AS target_created_at,
                  (SELECT newer.delivery_id FROM webhook_deliveries AS newer
                    WHERE newer.outbox_event_id = delivery.outbox_event_id
                      AND newer.target_id = delivery.target_id ORDER BY newer.generation DESC LIMIT 1) AS latest_delivery_id,
                  ${REDELIVERY_BLOCKED_REASON_SQL}
             FROM webhook_deliveries AS delivery
             JOIN outbox_events AS outbox
               ON outbox.outbox_event_id = delivery.outbox_event_id
             JOIN webhook_targets AS target
               ON target.target_id = delivery.target_id
            WHERE outbox.aggregate_id = ?
              AND target.order_id = ?
              AND (
                ? IS NULL OR delivery.created_at < ? OR
                (delivery.created_at = ? AND delivery.delivery_id < ?)
              )
            ORDER BY delivery.created_at DESC, delivery.delivery_id DESC
            LIMIT ?`,
        )
        .all(
          input.orderId,
          input.orderId,
          input.cursor?.createdAt ?? null,
          input.cursor?.createdAt ?? null,
          input.cursor?.createdAt ?? null,
          input.cursor?.deliveryId ?? null,
          input.limit + 1,
        ) as unknown as DetailRow[];
      const hasMore = rows.length > input.limit;
      const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
      const attemptsByDelivery = readAttemptsByDelivery(
        connection,
        pageRows.map((row) => row.delivery_id),
      );
      const last = pageRows.at(-1);
      return {
        deliveries: pageRows.map((row) => ({
          isLatest: row.latest_delivery_id === row.delivery_id,
          latestDeliveryId: row.latest_delivery_id,
          redeliveryBlockedReason: row.redelivery_blocked_reason,
          delivery: mapDelivery(row),
          event: mapEvent(row),
          target: mapTarget(row),
          attempts: attemptsByDelivery.get(row.delivery_id) ?? [],
        })),
        nextCursor: hasMore && last
          ? {
              createdAt: toSafeInteger(last.created_at, "webhook order delivery cursor time"),
              deliveryId: last.delivery_id,
            }
          : null,
      };
    });
  }

  listDeliveries(input: {
    readonly apiClientId?: string;
    readonly apiClientIds?: readonly string[];
    readonly status?: WebhookDeliveryStatus | undefined;
    readonly cursor?: WebhookDeliveryCursor | null | undefined;
    readonly limit: number;
    readonly query?: ListQuery<DeliverySort>;
  }): WebhookDeliveryPage {
    const clientIds = normalizeSiteClientIds(input.apiClientId, input.apiClientIds);
    assertPositiveInteger(input.limit, "webhook delivery page limit");
    if (input.limit > 200) throw new RangeError("webhook delivery page limit is too large");
    if (
      input.status !== undefined &&
      !["PENDING", "LEASED", "RETRY_WAIT", "ACKNOWLEDGED", "DEAD_LETTER"].includes(
        input.status,
      )
    ) {
      throw new RangeError("webhook delivery status filter is invalid");
    }
    const query = normalizeListQuery(input.query, DELIVERY_SORT_FIELDS, "created_at", "asc");
    return this.#database.read((connection) => {
      const expression = query.sortBy === "next_attempt_at"
        ? "CASE WHEN delivery.status IN ('PENDING', 'RETRY_WAIT') THEN delivery.next_attempt_at END"
        : "delivery." + query.sortBy;
      const position = input.cursor?.position ?? (input.cursor ? {value: input.cursor.createdAt, keys: [input.cursor.deliveryId]} : null);
      const seek = listKeyset(expression, ["delivery.delivery_id"], query.sortOrder, position, query.sortBy === "next_attempt_at");
      const httpStatusMatch = /^(?:http\s*)?([1-5]\d{2})$/i.exec(query.q.trim());
      const textSearch = listSearch(
        [
          "delivery.delivery_id",
          "delivery.outbox_event_id",
          "outbox.aggregate_id",
          "orders.merchant_order_no",
          "orders.product_name",
          "target.target_url",
          "delivery.last_error_code",
        ],
        query.q,
      );
      const httpStatusPredicate =
        "(SELECT attempt.http_status FROM webhook_attempts AS attempt WHERE attempt.delivery_id = delivery.delivery_id AND attempt.outcome != 'STARTED' ORDER BY attempt.attempt_number DESC LIMIT 1) = ?";
      const search = httpStatusMatch
        ? {
            where: textSearch.where
              ? `(${textSearch.where} OR ${httpStatusPredicate})`
              : httpStatusPredicate,
            parameters: [...textSearch.parameters, Number(httpStatusMatch[1])],
          }
        : textSearch;
      const dates = listCreatedDates("delivery.created_at", query.createdFrom, query.createdTo);
      const where = [seek.where, search.where, dates.where].filter(Boolean);
      const parameters: Array<string | number> = [...seek.parameters, ...search.parameters, ...dates.parameters];
      const siteFilter = buildSiteInClause("target.api_client_id", clientIds);
      if (siteFilter) {
        where.push(siteFilter.where);
        parameters.push(...siteFilter.parameters);
      }
      if (input.status) {
        where.push("delivery.status = ?");
        parameters.push(input.status);
      }
      if (input.cursor) {
        assertTime(input.cursor.createdAt, "webhook delivery cursor time");
        assertUuid(input.cursor.deliveryId, "webhook delivery cursor ID");
      }
      const rows = connection
        .prepare(
          `SELECT delivery.*, outbox.event_type, outbox.aggregate_id,
                  target.target_format, target.target_url, target.url_fingerprint,
                  (SELECT attempt.http_status FROM webhook_attempts AS attempt
                    WHERE attempt.delivery_id = delivery.delivery_id
                      AND attempt.outcome != 'STARTED'
                    ORDER BY attempt.attempt_number DESC LIMIT 1) AS last_http_status,
                  (SELECT newer.delivery_id FROM webhook_deliveries AS newer
                    WHERE newer.outbox_event_id = delivery.outbox_event_id
                      AND newer.target_id = delivery.target_id ORDER BY newer.generation DESC LIMIT 1) AS latest_delivery_id,
                  ${REDELIVERY_BLOCKED_REASON_SQL}
             FROM webhook_deliveries AS delivery
             JOIN outbox_events AS outbox
               ON outbox.outbox_event_id = delivery.outbox_event_id
             JOIN payment_orders AS orders ON orders.order_id = outbox.aggregate_id
             JOIN webhook_targets AS target
               ON target.target_id = delivery.target_id
            ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
            ORDER BY ${seek.orderBy} LIMIT ?`,
        )
        .all(...parameters, input.limit + 1) as unknown as DeliverySummaryRow[];
      const hasMore = rows.length > input.limit;
      const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
      const last = pageRows.at(-1);
      return {
        deliveries: pageRows.map((row) => ({
          isLatest: row.latest_delivery_id === row.delivery_id,
          redeliveryBlockedReason: row.redelivery_blocked_reason,
          lastHttpStatus: row.last_http_status === null
            ? null
            : toSafeInteger(row.last_http_status, "webhook HTTP status"),
          delivery: mapDelivery(row),
          eventType: row.event_type,
          orderId: row.aggregate_id,
          targetFormat: row.target_format,
          targetUrl: row.target_url,
          targetUrlFingerprint: row.url_fingerprint,
        })),
        nextCursor: hasMore && last
          ? { createdAt: toSafeInteger(last.created_at, "webhook cursor time"), deliveryId: last.delivery_id,
              position: {value: query.sortBy === "next_attempt_at" && !["PENDING", "RETRY_WAIT"].includes(last.status) ? null : toSafeInteger(last[query.sortBy], "webhook sort value"), keys: [last.delivery_id]} }
          : null,
      };
    });
  }
}

interface MaterializationRow extends EventRow {
  readonly target_id: string;
  readonly order_id: string;
  readonly api_client_id: string;
  readonly target_format: WebhookTargetFormat;
  readonly target_url: string;
  readonly allowed_origin: string;
  readonly url_fingerprint: string;
  readonly target_created_at: bigint | number;
}

interface EventRow {
  readonly outbox_event_id: string;
  readonly event_type: string;
  readonly aggregate_id: string;
  readonly aggregate_version: bigint | number;
  readonly payload_json: string;
  readonly payload_fingerprint: string;
  readonly event_created_at: bigint | number;
}

interface DeliveryRow {
  readonly delivery_id: string;
  readonly outbox_event_id: string;
  readonly target_id: string;
  readonly generation: bigint | number;
  readonly predecessor_delivery_id: string | null;
  readonly request_key: string;
  readonly request_fingerprint: string;
  readonly requested_by_type: "SYSTEM" | "ADMIN";
  readonly requested_by_actor_id: string | null;
  readonly reason: string | null;
  readonly status: WebhookDelivery["status"];
  readonly attempt_count: bigint | number;
  readonly next_attempt_at: bigint | number;
  readonly lease_token: string | null;
  readonly lease_expires_at: bigint | number | null;
  readonly acknowledged_at: bigint | number | null;
  readonly dead_lettered_at: bigint | number | null;
  readonly last_error_code: string | null;
  readonly created_at: bigint | number;
  readonly updated_at: bigint | number;
  readonly event_type?: string;
  readonly aggregate_id?: string;
  readonly aggregate_version?: bigint | number;
  readonly payload_json?: string;
  readonly payload_fingerprint?: string;
  readonly event_created_at?: bigint | number;
  readonly order_id?: string;
  readonly api_client_id?: string;
  readonly target_format?: WebhookTargetFormat;
  readonly target_url?: string;
  readonly allowed_origin?: string;
  readonly url_fingerprint?: string;
  readonly target_created_at?: bigint | number;
}

interface DeliverySummaryRow extends DeliveryRow {
  readonly latest_delivery_id: string;
  readonly redelivery_blocked_reason: "payment_confirmation_revoked" | null;
  readonly last_http_status: bigint | number | null;
  readonly event_type: string;
  readonly aggregate_id: string;
  readonly target_format: WebhookTargetFormat;
  readonly target_url: string;
  readonly url_fingerprint: string;
}

type ClaimRow = DeliveryRow & EventRow & {
  readonly order_id: string;
  readonly api_client_id: string;
  readonly target_format: WebhookTargetFormat;
  readonly target_url: string;
  readonly allowed_origin: string;
  readonly url_fingerprint: string;
  readonly target_created_at: bigint | number;
};
type DetailRow = DeliveryRow & EventRow & {
  readonly latest_delivery_id: string;
  readonly redelivery_blocked_reason: "payment_confirmation_revoked" | null;
  readonly order_id: string;
  readonly api_client_id: string;
  readonly target_format: WebhookTargetFormat;
  readonly target_url: string;
  readonly allowed_origin: string;
  readonly url_fingerprint: string;
  readonly target_created_at: bigint | number;
};

interface AttemptRow {
  readonly protocol: "native" | "epay_v1" | "epay_v2";
  readonly request_method: "GET" | "POST";
  readonly request_url: string | null;
  readonly request_fingerprint: string | null;
  readonly attempt_id: string;
  readonly delivery_id: string;
  readonly attempt_number: bigint | number;
  readonly key_version: bigint | number;
  readonly key_id: string | null;
  readonly lease_token: string;
  readonly request_timestamp: bigint | number;
  readonly request_body_fingerprint: string;
  readonly outcome: WebhookAttemptOutcome;
  readonly resolved_addresses_fingerprint: string | null;
  readonly connected_address: string | null;
  readonly http_status: bigint | number | null;
  readonly response_bytes: bigint | number | null;
  readonly response_fingerprint: string | null;
  readonly ack_code: string | null;
  readonly error_code: string | null;
  readonly started_at: bigint | number;
  readonly finished_at: bigint | number | null;
}

interface SigningKeyRow {
  readonly key_version: bigint | number;
  readonly key_id: string;
  readonly secret_fingerprint: string;
  readonly activated_at: bigint | number;
  readonly retired_at: bigint | number | null;
}

function isPaymentConfirmationDeliverable(
  connection: DatabaseSync,
  eventId: string,
): boolean {
  const row = connection
    .prepare("SELECT event_type FROM outbox_events WHERE outbox_event_id = ?")
    .get(eventId) as { event_type: string } | undefined;
  if (!row) return false;
  if (row.event_type !== "PAYMENT_CONFIRMED") return true;
  return epayConfirmationActive(connection, eventId);
}

function redeliveryBlockedReason(
  connection: DatabaseSync,
  _format: WebhookTargetFormat,
  eventId: string,
): WebhookDeliveryDetail["redeliveryBlockedReason"] {
  return !isPaymentConfirmationDeliverable(connection, eventId)
    ? "payment_confirmation_revoked"
    : null;
}

function readAttemptsByDelivery(
  connection: DatabaseSync,
  deliveryIds: readonly string[],
): ReadonlyMap<string, readonly WebhookAttempt[]> {
  if (deliveryIds.length === 0) return new Map();
  const rows = connection
    .prepare(
      `SELECT attempt_id, delivery_id, attempt_number,
              ${attemptEvidenceColumns(connection)},
              lease_token, request_timestamp, request_body_fingerprint, outcome,
              resolved_addresses_fingerprint, connected_address, http_status,
              response_bytes, response_fingerprint, ack_code, error_code,
              started_at, finished_at
         FROM webhook_attempts AS attempt
        WHERE delivery_id IN (SELECT value FROM json_each(?))
        ORDER BY delivery_id, attempt_number`,
    )
    .all(JSON.stringify(deliveryIds)) as unknown as AttemptRow[];
  const grouped = new Map<string, WebhookAttempt[]>();
  for (const row of rows) {
    const attempts = grouped.get(row.delivery_id) ?? [];
    attempts.push(mapAttempt(row));
    grouped.set(row.delivery_id, attempts);
  }
  return grouped;
}

function readActiveSigningKey(connection: DatabaseSync, clientId?: string): WebhookSigningKey | null {
  if (clientId === undefined && hasScopedSigningKeys(connection)) throw new Error("website scope is required for notification keys");
  const row = connection
    .prepare(
      `SELECT key_version, key_id, secret_fingerprint, activated_at, retired_at
         FROM webhook_signing_keys WHERE retired_at IS NULL${clientId === undefined ? "" : " AND client_id = ?"}`,
    )
    .get(...(clientId === undefined ? [] : [clientId])) as SigningKeyRow | undefined;
  return row ? mapSigningKey(row) : null;
}

function recoverExpiredLeases(connection: DatabaseSync, now: number): number {
  const rows = connection
    .prepare(
      `SELECT delivery.delivery_id, delivery.lease_token, delivery.attempt_count
         FROM webhook_deliveries AS delivery
         JOIN webhook_targets AS target ON target.target_id = delivery.target_id
        WHERE delivery.status = 'LEASED' AND delivery.lease_expires_at <= ?
          AND ${LIVE_NOTIFICATION_TARGET}
        ORDER BY delivery.lease_expires_at, delivery.delivery_id`,
    )
    .all(now) as Array<{
    delivery_id: string;
    lease_token: string;
    attempt_count: bigint | number;
  }>;
  let recovered = 0;
  for (const row of rows) {
    const attemptNumber = toSafeInteger(row.attempt_count, "webhook expired attempt count");
    const attemptUpdate = connection
      .prepare(
        `UPDATE webhook_attempts
            SET outcome = 'OUTCOME_UNKNOWN', error_code = 'lease_expired_outcome_unknown',
                finished_at = ?
          WHERE delivery_id = ? AND attempt_number = ? AND lease_token = ? AND outcome = 'STARTED'`,
      )
      .run(now, row.delivery_id, attemptNumber, row.lease_token);
    assertChangedOnce(attemptUpdate.changes, "webhook expired attempt recovery");
    const deliveryUpdate = connection
      .prepare(
        `UPDATE webhook_deliveries
            SET status = 'RETRY_WAIT', lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = ?, last_error_code = 'lease_expired_outcome_unknown',
                updated_at = ?
          WHERE delivery_id = ? AND status = 'LEASED' AND lease_token = ?`,
      )
      .run(now, now, row.delivery_id, row.lease_token);
    assertChangedOnce(deliveryUpdate.changes, "webhook expired delivery recovery");
    recovered += 1;
  }
  return recovered;
}

function deadLetterExhaustedDeliveries(
  connection: DatabaseSync,
  maximumAttempts: number,
  now: number,
  clientId?: string,
  allowedOrigin: string | null = null,
): number {
  const result = connection
    .prepare(
      `UPDATE webhook_deliveries
          SET status = 'DEAD_LETTER', dead_lettered_at = max(updated_at, ?),
              last_error_code = COALESCE(NULLIF(last_error_code, ''), 'maximum_attempts_reached'),
              updated_at = max(updated_at, ?)
        WHERE status IN ('PENDING', 'RETRY_WAIT')
          AND attempt_count >= ?
          AND EXISTS (
            SELECT 1 FROM webhook_targets AS target
             WHERE target.target_id = webhook_deliveries.target_id
               AND ${LIVE_NOTIFICATION_TARGET}
               AND (? IS NULL OR target.allowed_origin = ?)
               AND (? IS NULL OR target.api_client_id = ?)
          )
          AND ${EFFECTIVE_TABLE_ATTEMPTS_SQL} >= ?`,
    )
    .run(
      now,
      now,
      maximumAttempts,
      allowedOrigin,
      allowedOrigin,
      clientId ?? null,
      clientId ?? null,
      maximumAttempts,
    );
  return toSafeInteger(result.changes, "exhausted webhook delivery count");
}

function mapSigningKey(row: SigningKeyRow): WebhookSigningKey {
  return {
    keyVersion: toSafeInteger(row.key_version, "webhook key version"),
    keyId: row.key_id,
    secretFingerprint: row.secret_fingerprint,
    activatedAt: toSafeInteger(row.activated_at, "webhook key activation time"),
    retiredAt: row.retired_at === null ? null : toSafeInteger(row.retired_at, "webhook key retirement time"),
  };
}

function mapDelivery(row: DeliveryRow): WebhookDelivery {
  return {
    deliveryId: row.delivery_id,
    eventId: row.outbox_event_id,
    targetId: row.target_id,
    generation: toSafeInteger(row.generation, "webhook generation"),
    predecessorDeliveryId: row.predecessor_delivery_id,
    requestKey: row.request_key,
    requestedByType: row.requested_by_type,
    requestedByActorId: row.requested_by_actor_id,
    reason: row.reason,
    status: row.status,
    attemptCount: toSafeInteger(row.attempt_count, "webhook attempt count"),
    nextAttemptAt: toSafeInteger(row.next_attempt_at, "webhook next attempt time"),
    leaseExpiresAt: row.lease_expires_at === null
      ? null
      : toSafeInteger(row.lease_expires_at, "webhook lease expiry time"),
    acknowledgedAt: row.acknowledged_at === null ? null : toSafeInteger(row.acknowledged_at, "webhook acknowledgement time"),
    deadLetteredAt: row.dead_lettered_at === null ? null : toSafeInteger(row.dead_lettered_at, "webhook dead letter time"),
    lastErrorCode: row.last_error_code,
    createdAt: toSafeInteger(row.created_at, "webhook delivery creation time"),
    updatedAt: toSafeInteger(row.updated_at, "webhook delivery update time"),
  };
}

function mapEvent(row: EventRow): WebhookEvent {
  return {
    eventId: row.outbox_event_id,
    eventType: row.event_type,
    orderId: row.aggregate_id,
    orderVersion: toSafeInteger(row.aggregate_version, "webhook order version"),
    payloadJson: row.payload_json,
    payloadFingerprint: row.payload_fingerprint,
    createdAt: toSafeInteger(row.event_created_at, "webhook event time"),
  };
}

function mapTarget(row: {
  readonly target_id: string;
  readonly order_id: string;
  readonly api_client_id: string;
  readonly target_format: WebhookTargetFormat;
  readonly target_url: string;
  readonly allowed_origin: string;
  readonly url_fingerprint: string;
  readonly target_created_at: bigint | number;
}): WebhookTargetProjection {
  return {
    targetId: row.target_id,
    orderId: row.order_id,
    apiClientId: row.api_client_id,
    format: row.target_format,
    targetUrl: row.target_url,
    allowedOrigin: row.allowed_origin,
    urlFingerprint: row.url_fingerprint,
    createdAt: toSafeInteger(row.target_created_at, "webhook target time"),
  };
}

function mapAttempt(row: AttemptRow): WebhookAttempt {
  if (row.key_id === null) throw new Error("webhook attempt signing key is missing");
  return {
    ...(row.protocol !== "native" ? { protocol: row.protocol, requestMethod: row.request_method,
      requestUrl: row.request_url, requestFingerprint: row.request_fingerprint } : {}),
    attemptId: row.attempt_id,
    deliveryId: row.delivery_id,
    attemptNumber: toSafeInteger(row.attempt_number, "webhook attempt number"),
    leaseToken: row.lease_token,
    keyVersion: toSafeInteger(row.key_version, "webhook attempt key version"),
    keyId: row.key_id,
    requestTimestamp: toSafeInteger(row.request_timestamp, "webhook request timestamp"),
    requestBodyFingerprint: row.request_body_fingerprint,
    outcome: row.outcome,
    resolvedAddressesFingerprint: row.resolved_addresses_fingerprint,
    connectedAddress: row.connected_address,
    httpStatus: row.http_status === null ? null : toSafeInteger(row.http_status, "webhook HTTP status"),
    responseBytes: row.response_bytes === null ? null : toSafeInteger(row.response_bytes, "webhook response bytes"),
    responseFingerprint: row.response_fingerprint,
    ackCode: row.ack_code,
    errorCode: row.error_code,
    startedAt: toSafeInteger(row.started_at, "webhook attempt start time"),
    finishedAt: row.finished_at === null ? null : toSafeInteger(row.finished_at, "webhook attempt finish time"),
  };
}

function isTerminalAttemptOutcome(value: WebhookAttemptOutcome): value is Exclude<WebhookAttemptOutcome, "STARTED"> {
  return value !== "STARTED";
}

interface CompleteAttemptEvidence {
  readonly resolvedAddressesFingerprint: string | null;
  readonly connectedAddress: string | null;
  readonly httpStatus: number | null;
  readonly responseBytes: number | null;
  readonly responseFingerprint: string | null;
  readonly ackCode: string | null;
  readonly errorCode: string | null;
}

function validateCompleteAttemptEvidence(
  input: CompleteWebhookAttemptInput,
  protocol: "native" | "epay_v1" | "epay_v2" = "native",
): CompleteAttemptEvidence {
  const evidence: CompleteAttemptEvidence = {
    resolvedAddressesFingerprint: input.resolvedAddressesFingerprint ?? null,
    connectedAddress: input.connectedAddress ?? null,
    httpStatus: input.httpStatus ?? null,
    responseBytes: input.responseBytes ?? null,
    responseFingerprint: input.responseFingerprint ?? null,
    ackCode: input.ackCode ?? null,
    errorCode: input.errorCode ?? null,
  };
  if (
    evidence.resolvedAddressesFingerprint !== null &&
    !FINGERPRINT_PATTERN.test(evidence.resolvedAddressesFingerprint)
  ) {
    throw new RangeError("webhook resolved-address fingerprint is invalid");
  }
  if (
    evidence.connectedAddress !== null &&
    (
      evidence.resolvedAddressesFingerprint === null ||
      isIP(evidence.connectedAddress) === 0 ||
      evidence.connectedAddress.length > 64
    )
  ) {
    throw new RangeError("webhook connected address is invalid");
  }
  if (
    evidence.httpStatus !== null &&
    (
      !Number.isSafeInteger(evidence.httpStatus) ||
      evidence.httpStatus < 100 ||
      evidence.httpStatus > 599
    )
  ) {
    throw new RangeError("webhook HTTP status is invalid");
  }
  if (
    evidence.responseBytes !== null &&
    (
      !Number.isSafeInteger(evidence.responseBytes) ||
      evidence.responseBytes < 0 ||
      evidence.responseBytes > MAX_WEBHOOK_RESPONSE_BYTES
    )
  ) {
    throw new RangeError("webhook response byte count is invalid");
  }
  if (
    evidence.responseFingerprint !== null &&
    !FINGERPRINT_PATTERN.test(evidence.responseFingerprint)
  ) {
    throw new RangeError("webhook response fingerprint is invalid");
  }
  for (const [name, value] of [
    ["ack code", evidence.ackCode],
    ["error code", evidence.errorCode],
  ] as const) {
    if (value !== null && !/^[a-z][a-z0-9_]{0,99}$/.test(value)) {
      throw new RangeError(`webhook ${name} is invalid`);
    }
  }
  const responseEvidence = [
    evidence.httpStatus,
    evidence.responseBytes,
    evidence.responseFingerprint,
  ].filter((value) => value !== null).length;
  if (responseEvidence !== 0 && responseEvidence !== 3) {
    throw new RangeError("webhook response evidence is incomplete");
  }
  if (evidence.ackCode !== null && responseEvidence !== 3) {
    throw new RangeError("webhook ACK evidence has no complete response");
  }
  if (input.outcome === "ACKNOWLEDGED") {
    if (
      (protocol === "native" ? evidence.httpStatus !== 200 : evidence.httpStatus === null || evidence.httpStatus < 200 || evidence.httpStatus >= 300) ||
      evidence.ackCode !== "acknowledged" ||
      evidence.errorCode !== null ||
      evidence.resolvedAddressesFingerprint === null ||
      evidence.connectedAddress === null
    ) {
      throw new RangeError("acknowledged webhook attempt evidence is incomplete");
    }
  } else if (evidence.errorCode === null) {
    throw new RangeError("failed webhook attempt requires an error code");
  }
  return evidence;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${label} is invalid`);
}

function assertTime(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label} is invalid`);
}

function assertUuid(value: string, label: string): void {
  if (!UUID_V4_PATTERN.test(value)) throw new RangeError(`${label} is invalid`);
}

function assertIdentifier(value: string, label: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)) {
    throw new RangeError(`${label} is invalid`);
  }
}

function assertReason(value: string): void {
  if (!isValidWebhookReason(value)) {
    throw new RangeError("webhook replay reason is invalid");
  }
}

function assertActiveAllowedOrigin(value: string | null): void {
  if (value === null) return;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new RangeError("webhook active allowed origin is invalid");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== value ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new RangeError("webhook active allowed origin is invalid");
  }
}

function assertFingerprint(value: string, label: string): void {
  if (!FINGERPRINT_PATTERN.test(value)) throw new RangeError(`${label} is invalid`);
}

function assertChangedOnce(changes: bigint | number, label: string): void {
  if (Number(changes) !== 1) throw new Error(`${label} changed an unexpected number of rows`);
}

function toSafeInteger(value: bigint | number, label: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error(`${label} is outside the safe integer range`);
  return result;
}

const sitesTablePresenceCache = new WeakMap<DatabaseSync, boolean>();
const epayAttemptSchemaCache = new WeakMap<DatabaseSync, boolean>();
const scopedSigningKeysCache = new WeakMap<DatabaseSync, boolean>();

function hasSitesTable(connection: DatabaseSync): boolean {
  if (sitesTablePresenceCache.get(connection) === true) return true;
  const present = connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sites'").get() !== undefined;
  if (present) sitesTablePresenceCache.set(connection, true);
  return present;
}

function hasScopedSigningKeys(connection: DatabaseSync): boolean {
  if (scopedSigningKeysCache.get(connection) === true) return true;
  const present = !!connection.prepare("SELECT 1 FROM pragma_table_info('webhook_signing_keys') WHERE name = 'client_id'").get();
  if (present) scopedSigningKeysCache.set(connection, true);
  return present;
}

function hasEpayAttemptSchema(connection: DatabaseSync): boolean {
  if (epayAttemptSchemaCache.get(connection) === true) return true;
  const present = !!connection.prepare("SELECT 1 FROM pragma_table_info('webhook_attempts') WHERE name = 'protocol'").get();
  if (present) epayAttemptSchemaCache.set(connection, true);
  return present;
}

function attemptEvidenceColumns(connection: DatabaseSync): string {
  if (!hasEpayAttemptSchema(connection)) {
    return "key_version, (SELECT key_id FROM webhook_signing_keys WHERE key_version = attempt.key_version) AS key_id, " +
      "'native' AS protocol, 'POST' AS request_method, NULL AS request_url, NULL AS request_fingerprint";
  }
  return "COALESCE(key_version, (SELECT key_version FROM epay_credentials WHERE credential_id = attempt.epay_key_id)) AS key_version, " +
    "COALESCE((SELECT key_id FROM webhook_signing_keys WHERE key_version = attempt.key_version), attempt.epay_key_id) AS key_id, " +
    "protocol, request_method, request_url, request_fingerprint";
}

function replayOnConnection(
  connection: DatabaseSync,
  input: {
    readonly expectedClientId?: string | undefined;
    readonly redeliveryId: string;
    readonly deliveryId: string;
    readonly actorId: string;
    readonly reason: string;
    readonly activeAllowedOrigin: string | null;
    readonly now: number;
    readonly requestId?: string | undefined;
    readonly remoteAddressHash?: string | undefined;
  },
  options: {
    readonly allowedStatuses: readonly ("ACKNOWLEDGED" | "DEAD_LETTER")[];
    readonly recordAudit: boolean;
  },
): { readonly delivery: WebhookDelivery; readonly replayed: boolean; readonly siteId: string | null } {
  assertSiteResource(connection, input.expectedClientId, "delivery", input.deliveryId);
  const original = connection
    .prepare("SELECT * FROM webhook_deliveries WHERE delivery_id = ?")
    .get(input.deliveryId) as DeliveryRow | undefined;
  if (!original) {
    throw new WebhookStoreError("webhook_delivery_not_found", "通知投递不存在");
  }
  const existing = connection
    .prepare("SELECT * FROM webhook_deliveries WHERE request_key = ?")
    .get(input.redeliveryId) as DeliveryRow | undefined;
  if (existing) {
    const generation = toSafeInteger(existing.generation, "webhook generation");
    const expectedFingerprint = webhookDeliveryRequestFingerprint({
      eventId: existing.outbox_event_id,
      targetId: existing.target_id,
      generation,
      predecessorDeliveryId: existing.predecessor_delivery_id,
      requestedByType: "ADMIN",
      requestedByActorId: input.actorId,
      reason: input.reason,
    });
    if (
      existing.outbox_event_id !== original.outbox_event_id ||
      existing.target_id !== original.target_id ||
      existing.predecessor_delivery_id !== original.delivery_id ||
      existing.requested_by_type !== "ADMIN" ||
      existing.requested_by_actor_id !== input.actorId ||
      existing.reason !== input.reason ||
      existing.request_fingerprint !== expectedFingerprint
    ) {
      throw new WebhookStoreError(
        "webhook_operation_conflict",
        "重新发送的操作编号已经用于不同的通知请求",
      );
    }
    return { delivery: mapDelivery(existing), replayed: true, siteId: null };
  }
  const target = connection
    .prepare(`SELECT allowed_origin, api_client_id, target_format, ${LIVE_NOTIFICATION_TARGET} AS live
                FROM webhook_targets AS target WHERE target_id = ?`)
    .get(original.target_id) as { allowed_origin: string; api_client_id: string; target_format: WebhookTargetFormat; live: bigint | number } | undefined;
  if (!target) throw new Error("webhook delivery target cannot be read");
  if (!Number(target.live)) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "历史沙箱订单不支持重新发送通知。");
  }
  if (redeliveryBlockedReason(connection, target.target_format, original.outbox_event_id)) {
    throw new WebhookStoreError("webhook_payment_confirmation_revoked", "原付款确认已撤销，不能重新发送成功通知，请核对订单当前状态。");
  }
  // Modern replay reads the owner's current policy inside this transaction.
  // A caller's stale/global origin must never authorize another site's target.
  const siteMode = hasSitesTable(connection);
  const site = siteMode ? readSite(connection, target.api_client_id) : null;
  const allowedOrigin = siteMode
    ? (site?.configuration.notifications_enabled ? site.configuration.notification_origin : null)
    : input.activeAllowedOrigin;
  if (allowedOrigin === null) {
    throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
  }
  if (target.allowed_origin !== allowedOrigin) {
    throw new WebhookStoreError(
      "webhook_target_inactive",
      "通知目标不再属于当前允许的 origin",
    );
  }
  const latest = connection
    .prepare(
      `SELECT status, delivery_id, generation FROM webhook_deliveries
        WHERE outbox_event_id = ? AND target_id = ?
        ORDER BY generation DESC LIMIT 1`,
    )
    .get(original.outbox_event_id, original.target_id) as
    | { status: string; delivery_id: string; generation: bigint | number }
    | undefined;
  if (
    !latest ||
    latest.delivery_id !== original.delivery_id ||
    !options.allowedStatuses.includes(latest.status as "ACKNOWLEDGED" | "DEAD_LETTER")
  ) {
    throw new WebhookStoreError(
      "webhook_delivery_state_conflict",
      options.allowedStatuses.length === 1 && options.allowedStatuses[0] === "DEAD_LETTER"
        ? "只有最新且已停止重试的通知可批量重新发送"
        : "只有最新且已结束的通知才能重新发送",
    );
  }
  const generation = toSafeInteger(latest.generation, "webhook generation") + 1;
  const replayTime = Math.max(
    input.now,
    toSafeInteger(original.updated_at, "webhook predecessor update time"),
  );
  const requestFingerprint = webhookDeliveryRequestFingerprint({
    eventId: original.outbox_event_id,
    targetId: original.target_id,
    generation,
    predecessorDeliveryId: original.delivery_id,
    requestedByType: "ADMIN",
    requestedByActorId: input.actorId,
    reason: input.reason,
  });
  const deliveryId = randomUUID();
  const inserted = connection
    .prepare(
      `INSERT INTO webhook_deliveries(
         delivery_id, outbox_event_id, target_id, generation,
         predecessor_delivery_id, request_key, request_fingerprint,
         request_fingerprint_version, requested_by_type, requested_by_actor_id,
         reason, status, attempt_count, next_attempt_at, lease_token,
         lease_expires_at, acknowledged_at, dead_lettered_at, last_error_code,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'ADMIN', ?, ?, 'PENDING', 0, ?,
                 NULL, NULL, NULL, NULL, NULL, ?, ?)`,
    )
    .run(
      deliveryId,
      original.outbox_event_id,
      original.target_id,
      generation,
      latest.delivery_id,
      input.redeliveryId,
      requestFingerprint,
      input.actorId,
      input.reason,
      replayTime,
      replayTime,
      replayTime,
    );
  assertChangedOnce(inserted.changes, "webhook replay delivery insert");
  if (options.recordAudit) {
    appendAuditEvent(connection, {
      occurredAt: replayTime,
      actorType: "ADMIN",
      actorId: input.actorId,
      action: "webhook.delivery_redelivered",
      outcome: "SUCCESS",
      subjectType: "webhook_delivery",
      subjectId: deliveryId,
      requestId: input.requestId,
      remoteAddressHash: input.remoteAddressHash,
      context: auditSiteContext(connection, siteMode ? target.api_client_id : null),
      details: {
        predecessor_delivery_id: original.delivery_id,
        event_id: original.outbox_event_id,
        generation,
        redelivery_id: input.redeliveryId,
      },
    });
  }
  const created = connection
    .prepare("SELECT * FROM webhook_deliveries WHERE request_key = ?")
    .get(input.redeliveryId) as DeliveryRow | undefined;
  if (!created) throw new Error("created webhook replay cannot be read");
  return { delivery: mapDelivery(created), replayed: false, siteId: siteMode ? target.api_client_id : null };
}

function validateRetryCandidate(
  connection: DatabaseSync,
  input: InspectRetryEligibilityInput,
) {
  assertSiteResource(connection, input.expectedClientId, "delivery", input.deliveryId);
  const row = connection
    .prepare(
      `SELECT delivery.delivery_id, delivery.outbox_event_id, delivery.target_id,
              delivery.generation, delivery.predecessor_delivery_id,
              delivery.request_key, delivery.request_fingerprint,
              delivery.requested_by_type, delivery.requested_by_actor_id,
              delivery.reason, delivery.status, delivery.attempt_count,
              delivery.next_attempt_at, delivery.lease_token, delivery.lease_expires_at,
              delivery.acknowledged_at, delivery.dead_lettered_at, delivery.last_error_code,
              delivery.created_at, delivery.updated_at,
              outbox.event_type, outbox.aggregate_id, outbox.aggregate_version,
              outbox.payload_json, outbox.payload_fingerprint,
              outbox.created_at AS event_created_at,
              target.order_id, target.api_client_id, target.target_format,
              target.target_url, target.allowed_origin, target.url_fingerprint,
              target.created_at AS target_created_at,
              ${LIVE_NOTIFICATION_TARGET} AS live
         FROM webhook_deliveries AS delivery
         JOIN outbox_events AS outbox ON outbox.outbox_event_id = delivery.outbox_event_id
         JOIN webhook_targets AS target ON target.target_id = delivery.target_id
        WHERE delivery.delivery_id = ?`,
    )
    .get(input.deliveryId) as (ClaimRow & { readonly live: bigint | number }) | undefined;
  if (!row) {
    throw new WebhookStoreError("webhook_delivery_not_found", "通知投递不存在");
  }
  if (!Number(row.live)) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "历史沙箱订单不支持立即重试通知。");
  }
  if (redeliveryBlockedReason(connection, row.target_format, row.outbox_event_id)) {
    throw new WebhookStoreError("webhook_payment_confirmation_revoked", "原付款确认已撤销，不能重新发送成功通知，请核对订单当前状态。");
  }
  const siteMode = hasSitesTable(connection);
  const site = siteMode ? readSite(connection, row.api_client_id) : null;
  if (siteMode && input.siteRevision !== undefined && site?.revision !== input.siteRevision) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "网站通知配置已变化，请刷新后重试");
  }
  const allowedOrigin = siteMode
    ? (site?.configuration.notifications_enabled ? site.configuration.notification_origin : null)
    : input.activeAllowedOrigin;
  if (allowedOrigin === null) {
    throw new WebhookStoreError("webhook_disabled", "通知功能未启用");
  }
  if (row.allowed_origin !== allowedOrigin) {
    throw new WebhookStoreError("webhook_target_inactive", "通知目标不再属于当前允许的 origin");
  }
  const latest = connection
    .prepare(
      `SELECT status, delivery_id, lease_expires_at FROM webhook_deliveries
        WHERE outbox_event_id = ? AND target_id = ?
        ORDER BY generation DESC LIMIT 1`,
    )
    .get(row.outbox_event_id, row.target_id) as { status: string; delivery_id: string; lease_expires_at: bigint | number | null } | undefined;
  const retryableStatus = latest?.status === "RETRY_WAIT" ||
    (latest?.status === "LEASED" && latest.lease_expires_at !== null && Number(latest.lease_expires_at) <= input.now);
  if (!latest || latest.delivery_id !== row.delivery_id || !retryableStatus) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "只有等待重试的最新通知才能立即重试");
  }
  const effectiveMaximumAttempts = site
    ? site.configuration.policy.notification_delivery.maximum_attempts
    : input.maximumAttempts;
  const previousAttempts = toSafeInteger(row.attempt_count, "webhook attempt count");
  const cancelledBeforeSendRow = connection
    .prepare(
      `SELECT COUNT(*) AS count FROM webhook_attempts
        WHERE delivery_id = ? AND error_code = 'transport_cancelled_before_send'`,
    )
    .get(row.delivery_id) as { count: bigint | number };
  const effectivePreviousAttempts = Math.max(
    0,
    previousAttempts - toSafeInteger(cancelledBeforeSendRow.count, "webhook cancelled attempt count"),
  );
  if (effectivePreviousAttempts >= effectiveMaximumAttempts) {
    throw new WebhookStoreError("webhook_delivery_state_conflict", "该通知已达到最大重试次数，请刷新后重新发送");
  }
  const compatible = row.target_format !== "NATIVE_JSON_V1";
  const retryTime = Math.max(input.now, toSafeInteger(row.updated_at, "webhook delivery update time"));
  const epay = compatible && input.epayCredentials
    ? prepareEpayAttempt(connection, { orderId: row.order_id, targetUrl: row.target_url, credentials: input.epayCredentials, now: retryTime })
    : null;
  if (compatible && !epay) {
    throw new WebhookStoreError("webhook_signing_key_unavailable", "易支付通知签名密钥不可用");
  }
  const nativeKey = readActiveSigningKey(connection, siteMode ? row.api_client_id : undefined);
  const key = epay?.key ?? nativeKey;
  if (!key || (!compatible && input.secretFingerprint !== undefined && key.secretFingerprint !== input.secretFingerprint)) {
    throw new WebhookStoreError("webhook_signing_key_unavailable", "通知签名密钥不可用");
  }
  return { row, retryTime, previousAttempts, epay, key };
}
