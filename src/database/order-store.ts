import {
  buildSiteInClause,
  normalizeSiteClientIds,
} from "../sites/model.ts";
import { assertSiteOrder } from "../sites/admin-scope.ts";
import { amountCandidates, MAX_OFFSET_CENTS, type AmountOffsetMode } from "../shared/amount-allocation.ts";
import { findArchivedOrderForRequest } from "./archived-keys.ts";
import { insertEpayOrder, readEpayOrder } from "../epay/store.ts";
import type { EpayOrderCreation } from "../epay/order.ts";
import { assertSiteCanCreate, readSite, SiteError } from "../sites/store.ts";
import { normalizeListQuery, isDefaultQuery, ORDER_SORT_FIELDS, type ListQuery, type OrderSort } from "../shared/list-query.ts";
import { listKeyset, listSearch, listCreatedDates } from "./list-query.ts";
import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { AdminOperationError, adminOperationIdSchema } from "./admin-operation-store.ts";
import { OrderClockError, orderClockForDatabase, type OrderClock } from "./order-clock.ts";

import {
  CREATE_ORDER_REQUEST_FINGERPRINT_VERSION,
  DEFAULT_AMOUNT_REUSE_COOLDOWN_SECONDS,
  MIN_AMOUNT_REUSE_COOLDOWN_SECONDS,
  MAX_AMOUNT_REUSE_COOLDOWN_SECONDS,
  IDEMPOTENCY_KEY_DIGEST_VERSION,
  MAX_ORDER_CLOCK_AHEAD_MILLISECONDS,
  digestIdempotencyKey,
  fingerprintOrderNote,
  fingerprintOrderReturnUrl,
  ORDER_RETURN_URL_FINGERPRINT_VERSION,
  ORDER_NOTE_FINGERPRINT_VERSION,
  orderEventDetailsFingerprint,
  type AdminOrderCursor,
  type AdminOrderFilters,
  type AdminOrderEventProjection,
  type CheckoutSession,
  type CheckoutStatus,
  type CreateOrderRequest,
  type PaymentBasis,
  type PaymentOrder,
  type PaymentStatus,
  type RefundStatus,
} from "../orders/model.ts";
import { deriveCheckoutToken, digestCheckoutToken } from "../orders/checkout-token.ts";
import { fingerprintCollectionCodeProfile } from "../orders/collection-profile.ts";
import {
  prepareWebhookTarget,
  WEBHOOK_TARGET_FINGERPRINT_VERSION,
  type PreparedWebhookTarget,
  type WebhookTargetErrorCode,
  type WebhookTargetFormat,
} from "../notifications/model.ts";
import type { AppDatabase } from "./database.ts";
import { appendAuditEvent, IdentityTransaction } from "./identity-store.ts";
import { auditContextAvailable, auditSiteContext, currentAuditContext } from "../audit/context.ts";

export { OrderClockError } from "./order-clock.ts";

const EXPIRY_SWEEP_LIMIT = 256;
const DEFAULT_CHECKOUT_KEY_ROTATION_MILLISECONDS = 90 * 24 * 60 * 60 * 1_000;
const DEFAULT_CHECKOUT_TERMINAL_OBSERVATION_MILLISECONDS = 24 * 60 * 60 * 1_000;
const ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type DatabaseOwner = Pick<AppDatabase, "read" | "write">;

export interface CollectionProfile {
  readonly profileId: string;
  readonly alipayAccountId: string;
  readonly version: number;
  readonly providerAccountKey: string;
  readonly codePayload: string;
  readonly payloadFingerprint: string;
  readonly profileFingerprint: string;
  readonly evidencePolicy: "UNIQUE_AMOUNT_AUTO";
  readonly createdAt: number;
}

export interface StoredOrderAggregate {
  readonly order: PaymentOrder;
  readonly checkout: CheckoutSession;
  readonly collectionProfile: CollectionProfile;
  readonly webhookTarget: StoredWebhookTarget | null;
  readonly checkoutToken: string;
}

export interface StoredAdminOrder {
  readonly order: PaymentOrder;
  readonly webhookTarget: StoredWebhookTarget | null;
}

export const adminCloseOrderRequestSchema = z
  .object({
    operation_id: adminOperationIdSchema,
    reason: z
      .string()
      .refine((s) => s.isWellFormed(), "理由须包含有效 Unicode 字符")
      .transform((s) => s.trim())
      .refine((s) => Array.from(s).length <= 500, "操作理由最多 500 个字符")
      .refine(
        (s) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(s),
        "操作理由不能包含控制字符",
      )
      .optional(),
  })
  .strict();

export interface AdminCloseOrderInput {
  readonly orderId: string;
  readonly expectedClientId?: string | undefined;
  readonly operationId: string;
  readonly reason?: string | undefined;
  readonly actorId: string;
  readonly requestId?: string | undefined;
  readonly remoteAddressHash?: string | undefined;
}

export interface StoredAdminCloseOrderResult {
  readonly order: StoredAdminOrderDetail;
  readonly replayed: boolean;
}

export interface StoredAdminOrderDetail extends StoredAdminOrder {
  readonly checkoutAvailable: boolean;
  readonly events: readonly AdminOrderEventProjection[];
}

export interface StoredAdminOrderPage {
  readonly orders: readonly StoredAdminOrder[];
  readonly nextCursor: AdminOrderCursor | null;
}

export interface StoredWebhookTarget {
  readonly targetId: string;
  readonly orderId: string;
  readonly apiClientId: string;
  readonly format: WebhookTargetFormat;
  readonly targetUrl: string;
  readonly allowedOrigin: string;
  readonly urlFingerprint: string;
  readonly requestFingerprint: string;
  readonly requestFingerprintVersion: typeof WEBHOOK_TARGET_FINGERPRINT_VERSION;
  readonly createdAt: number;
}

export interface SyncCollectionProfileInput {
  readonly providerAccountKey?: string;
  readonly alipayAccountId?: string;
  /** Account profiles are selected explicitly; the legacy singleton is only for old callers. */
  readonly activate?: boolean;
  readonly codePayload: string;
  readonly payloadFingerprint: string;
  readonly profileFingerprint: string;
}

export interface SyncCollectionProfileResult {
  readonly profile: CollectionProfile;
  readonly changed: boolean;
  readonly created: boolean;
  readonly previousProfileId: string | null;
  readonly activatedAt: number;
}

export interface CreateStoredOrderInput {
  readonly epay?: EpayOrderCreation;
  readonly adminTest?: boolean;
  readonly apiClientId: string;
  readonly collectionProfileIds?: readonly string[];
  readonly fixedProfileIdsByAccount?: ReadonlyMap<string, ReadonlyMap<number, string>>;
  readonly siteRevision?: number;
  readonly request: CreateOrderRequest;
  readonly idempotencyKeyDigest: string;
  readonly requestFingerprint: string;
  readonly ttlMilliseconds: number;
  readonly allowZeroAmountOffset?: boolean | undefined;
  readonly amountOffsetMode?: AmountOffsetMode;
  readonly amountOffsetMaximumCents: number;
  readonly amountReuseCooldownSeconds?: number | undefined;
  /** Runtime checkout policy captured when this order is created. */
  readonly checkoutKeyRotationMilliseconds?: number | undefined;
  readonly checkoutTerminalObservationMilliseconds?: number | undefined;
  readonly webhookTarget?: PreparedWebhookTarget | null;
  readonly webhookTargetRejection?: {
    readonly url: string;
    readonly code: WebhookTargetErrorCode;
    readonly format?: WebhookTargetFormat;
  } | undefined;
  readonly returnUrl?: string | null;
  readonly returnUrlRejection?: {
    readonly url: string;
    readonly code: "return_url_invalid" | "return_url_not_allowed";
  } | undefined;
}

export type CreateStoredOrderResult =
  | { readonly kind: "created"; readonly aggregate: StoredOrderAggregate }
  | { readonly kind: "existing"; readonly aggregate: StoredOrderAggregate }
  | { readonly kind: "idempotency_conflict"; readonly orderId: string }
  | { readonly kind: "merchant_order_conflict"; readonly orderId: string }
  | { readonly kind: "archived_order"; readonly orderId: string; readonly archiveId: string }
  | {
      readonly kind: "webhook_target_rejected";
      readonly code: WebhookTargetErrorCode;
    }
  | {
      readonly kind: "return_url_rejected";
      readonly code: "return_url_invalid" | "return_url_not_allowed";
    }
  | { readonly kind: "no_eligible_amount" }
  | {
      readonly kind: "amount_slots_exhausted";
      readonly retryAfterSeconds: number;
    };

export class OrderStore {
  readonly #database: DatabaseOwner;
  readonly #physicalClock: (() => number) | undefined;
  readonly #checkoutKeyRotationMilliseconds: number;
  readonly #checkoutTerminalObservationMilliseconds: number;
  readonly #clock: OrderClock;

  constructor(
    database: DatabaseOwner,
    physicalClock?: () => number,
    checkoutKeyRotationMilliseconds = DEFAULT_CHECKOUT_KEY_ROTATION_MILLISECONDS,
    checkoutTerminalObservationMilliseconds =
      DEFAULT_CHECKOUT_TERMINAL_OBSERVATION_MILLISECONDS,
  ) {
    assertPositiveSafeInteger(
      checkoutKeyRotationMilliseconds,
      "checkout token key rotation interval",
    );
    assertPositiveSafeInteger(
      checkoutTerminalObservationMilliseconds,
      "checkout terminal observation interval",
    );
    this.#database = database;
    this.#physicalClock = physicalClock;
    this.#checkoutKeyRotationMilliseconds = checkoutKeyRotationMilliseconds;
    this.#checkoutTerminalObservationMilliseconds = checkoutTerminalObservationMilliseconds;
    this.#clock = orderClockForDatabase(database);
  }

  syncCollectionProfile(input: SyncCollectionProfileInput): SyncCollectionProfileResult {
    const providerAccountKey = input.providerAccountKey ?? "primary";
    const expected = fingerprintCollectionCodeProfile(input.codePayload, providerAccountKey);
    if (
      input.payloadFingerprint !== expected.payloadFingerprint ||
      input.profileFingerprint !== expected.profileFingerprint
    ) {
      throw new Error("collection profile input fingerprints are invalid");
    }
    const existingReadOnly = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const active = readActiveCollectionProfile(connection);
      if (active?.profileFingerprint === input.profileFingerprint) {
        return {
          profile: active,
          changed: false,
          created: false,
          previousProfileId: active.profileId,
          activatedAt: now,
        } satisfies SyncCollectionProfileResult;
      }
      if (input.activate === false) {
        const profile = readCollectionProfileByFingerprint(connection, input.profileFingerprint);
        if (profile) {
          if (profile.providerAccountKey !== providerAccountKey) {
            throw new Error("collection profile belongs to another provider account generation");
          }
          if (input.alipayAccountId !== undefined && profile.alipayAccountId !== input.alipayAccountId) {
            throw new Error("collection profile belongs to another Alipay account");
          }
          return {
            profile,
            changed: false,
            created: false,
            previousProfileId: null,
            activatedAt: now,
          } satisfies SyncCollectionProfileResult;
        }
      }
      return null;
    });
    if (existingReadOnly) return existingReadOnly;

    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      const accountColumn = hasAccountColumn(connection);
      const active = readActiveCollectionProfile(connection);
      if (active?.profileFingerprint === input.profileFingerprint) {
        return {
          profile: active,
          changed: false,
          created: false,
          previousProfileId: active.profileId,
          activatedAt: now,
        };
      }

      let profile = readCollectionProfileByFingerprint(connection, input.profileFingerprint);
      let created = false;
      if (!profile) {
        const versionRow = connection
          .prepare("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM collection_profiles")
          .get() as { version: bigint | number };
        const version = toSafeInteger(versionRow.version, "collection profile version");
        const profileId = randomUUID();
        const inserted = connection
          .prepare(
            `INSERT INTO collection_profiles(
               profile_id, ${accountColumn ? "alipay_account_id," : ""} version, provider_account_key, code_payload,
               payload_fingerprint, profile_fingerprint, evidence_policy, created_at
             ) VALUES (?, ${accountColumn ? "?," : ""} ?, 'primary', ?, ?, ?, 'UNIQUE_AMOUNT_AUTO', ?)`,
          )
          .run(
            profileId,
            ...(accountColumn ? [input.alipayAccountId ?? "default"] : []),
            version,
            input.codePayload,
            input.payloadFingerprint,
            input.profileFingerprint,
            now,
          );
        assertChangedOnce(inserted.changes, "collection profile insert");
        linkCollectionProfileProvider(connection, profileId, providerAccountKey, now);
        profile = readCollectionProfileById(connection, profileId);
        if (!profile) throw new Error("inserted collection profile cannot be read");
        created = true;
      }
      if (profile.providerAccountKey !== providerAccountKey) {
        throw new Error("collection profile belongs to another provider account generation");
      }
      if (input.alipayAccountId !== undefined && profile.alipayAccountId !== input.alipayAccountId) {
        throw new Error("collection profile belongs to another Alipay account");
      }
      if (input.activate === false) {
        return { profile, changed: created, created, previousProfileId: null, activatedAt: now };
      }

      const activationTime = Math.max(now, active?.createdAt ?? 0);
      if (active) {
        const updated = connection
          .prepare(
            `UPDATE active_collection_profile
                SET profile_id = ?, activated_at = ?
              WHERE singleton_key = 1`,
          )
          .run(profile.profileId, activationTime);
        assertChangedOnce(updated.changes, "collection profile activation");
      } else {
        const inserted = connection
          .prepare(
            `INSERT INTO active_collection_profile(singleton_key, profile_id, activated_at)
             VALUES (1, ?, ?)`,
          )
          .run(profile.profileId, activationTime);
        assertChangedOnce(inserted.changes, "initial collection profile activation");
      }

      const activationSequenceRow = connection
        .prepare(
          "SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM collection_profile_activations",
        )
        .get() as { sequence: bigint | number };
      const activationInsert = connection
        .prepare(
          `INSERT INTO collection_profile_activations(
             activation_id, sequence, profile_id, previous_profile_id, activated_at, reason
           ) VALUES (?, ?, ?, ?, ?, 'CONFIG_SYNC')`,
        )
        .run(
          randomUUID(),
          toSafeInteger(activationSequenceRow.sequence, "profile activation sequence"),
          profile.profileId,
          active?.profileId ?? null,
          activationTime,
        );
      assertChangedOnce(activationInsert.changes, "collection profile activation history insert");

      return {
        profile,
        changed: true,
        created,
        previousProfileId: active?.profileId ?? null,
        activatedAt: activationTime,
      };
    });
  }

  createOrder(
    input: CreateStoredOrderInput,
    beforeCreate?: (() => void) | undefined,
  ): CreateStoredOrderResult {
    validateWebhookTargetInput(input);
    validateReturnUrlInput(input);
    const minOffsetMaximum = input.allowZeroAmountOffset === true ? 0 : 1;
    if (
      !Number.isSafeInteger(input.amountOffsetMaximumCents) ||
      input.amountOffsetMaximumCents < minOffsetMaximum ||
      input.amountOffsetMaximumCents > MAX_OFFSET_CENTS
    ) {
      throw new RangeError("amount offset maximum is invalid");
    }
    const amountReuseCooldownSeconds = input.amountReuseCooldownSeconds ?? DEFAULT_AMOUNT_REUSE_COOLDOWN_SECONDS;
    if (!Number.isSafeInteger(amountReuseCooldownSeconds) ||
      amountReuseCooldownSeconds < MIN_AMOUNT_REUSE_COOLDOWN_SECONDS ||
      amountReuseCooldownSeconds > MAX_AMOUNT_REUSE_COOLDOWN_SECONDS) {
      throw new RangeError("amount reuse cooldown is invalid");
    }
    const checkoutKeyRotationMilliseconds = input.checkoutKeyRotationMilliseconds ??
      this.#checkoutKeyRotationMilliseconds;
    const checkoutTerminalObservationMilliseconds =
      input.checkoutTerminalObservationMilliseconds ??
      this.#checkoutTerminalObservationMilliseconds;
    assertPositiveSafeInteger(
      checkoutKeyRotationMilliseconds,
      "checkout token key rotation interval",
    );
    assertPositiveSafeInteger(
      checkoutTerminalObservationMilliseconds,
      "checkout terminal observation interval",
    );
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      expireDueOrders(connection, now, EXPIRY_SWEEP_LIMIT);
      const accountColumn = hasAccountColumn(connection);
      const origin = input.epay ? "EPAY" : input.adminTest ? "ADMIN_TEST" : "NATIVE";
      const fingerprintVersion = input.epay ? 1 : CREATE_ORDER_REQUEST_FINGERPRINT_VERSION;

      let idempotent = readAggregateByIdempotencyDigest(
        connection,
        input.apiClientId,
        input.idempotencyKeyDigest,
      );
      if (idempotent) {
        if (
          idempotent.order.checkoutStatus === "OPEN" &&
          idempotent.order.expiresAt <= now
        ) {
          expireOrder(connection, idempotent.order.orderId, now);
          idempotent = readAggregateByIdempotencyDigest(
            connection,
            input.apiClientId,
            input.idempotencyKeyDigest,
          );
          if (!idempotent) throw new Error("expired idempotent order cannot be read");
        }
        if (
          idempotent.order.origin !== origin ||
          !sameEpayRequest(connection, idempotent.order.orderId, input.epay) ||
          idempotent.order.requestFingerprint !== input.requestFingerprint ||
          idempotent.order.requestFingerprintVersion !== fingerprintVersion ||
          idempotent.order.noteFingerprint !== fingerprintOrderNote(input.request.note ?? null) ||
          !sameReturnUrlRequest(
            idempotent.order.returnUrl,
            input.returnUrl ?? null,
            input.returnUrlRejection,
          ) ||
          !sameWebhookTargetRequest(
            idempotent.webhookTarget,
            input.webhookTarget ?? null,
            input.webhookTargetRejection,
            expectedWebhookTargetFormat(input.epay),
          )
        ) {
          return { kind: "idempotency_conflict", orderId: idempotent.order.orderId };
        }
        return { kind: "existing", aggregate: withCheckoutToken(connection, idempotent) };
      }

      // v14 fixed the sole API client identifier to `default`. Historical
      // v13 digests remain bound to the former, non-secret client namespace.
      // Recompute only those legacy digests so replay semantics stay exact.
      let migratedReplay = readAggregateByLegacyIdempotencyKey(
        connection,
        input.apiClientId,
        input.request.idempotency_key,
      );
      if (migratedReplay) {
        if (
          migratedReplay.order.checkoutStatus === "OPEN" &&
          migratedReplay.order.expiresAt <= now
        ) {
          expireOrder(connection, migratedReplay.order.orderId, now);
          migratedReplay = readAggregateByLegacyIdempotencyKey(
            connection,
            input.apiClientId,
            input.request.idempotency_key,
          );
          if (!migratedReplay) throw new Error("expired migrated order replay cannot be read");
        }
        if (
          migratedReplay.order.origin !== origin ||
          !sameEpayRequest(connection, migratedReplay.order.orderId, input.epay) ||
          migratedReplay.order.requestFingerprint !== input.requestFingerprint ||
          migratedReplay.order.requestFingerprintVersion !== fingerprintVersion ||
          migratedReplay.order.noteFingerprint !== fingerprintOrderNote(input.request.note ?? null) ||
          !sameReturnUrlRequest(
            migratedReplay.order.returnUrl,
            input.returnUrl ?? null,
            input.returnUrlRejection,
          ) ||
          !sameWebhookTargetRequest(
            migratedReplay.webhookTarget,
            input.webhookTarget ?? null,
            input.webhookTargetRejection,
            expectedWebhookTargetFormat(input.epay),
          )
        ) {
          return { kind: "idempotency_conflict", orderId: migratedReplay.order.orderId };
        }
        return { kind: "existing", aggregate: withCheckoutToken(connection, migratedReplay) };
      }

      const archivedOrder = findArchivedOrderForRequest(
        connection,
        input.apiClientId,
        input.idempotencyKeyDigest,
        input.request.merchant_order_no,
        input.request.idempotency_key,
      );
      if (archivedOrder) {
        return {
          kind: "archived_order",
          orderId: archivedOrder.orderId,
          archiveId: archivedOrder.archiveId,
        };
      }

      if (input.siteRevision !== undefined) {
        const site = readSite(connection, input.apiClientId);
        if (!site || site.revision !== input.siteRevision) throw new SiteError("site_revision_conflict", "网站配置已变更，请重试下单。");
        assertSiteCanCreate(connection, input.apiClientId, now);
      }
      beforeCreate?.();

      if (input.epay) {
        const configuration = connection.prepare("SELECT revision, v1_enabled, v2_enabled FROM epay_sites WHERE site_id = ?").get(input.apiClientId) as
          { revision: number | bigint; v1_enabled: number | bigint; v2_enabled: number | bigint } | undefined;
        const enabled = input.epay.protocol === "epay_v1" ? configuration?.v1_enabled : configuration?.v2_enabled;
        if (input.epay.siteId !== input.apiClientId || !configuration ||
            Number(configuration.revision) !== input.epay.configurationRevision || Number(enabled) !== 1) {
          throw new SiteError("site_revision_conflict", "易支付配置已变更，请重新下单。");
        }
      }

      if (input.webhookTargetRejection) {
        return {
          kind: "webhook_target_rejected",
          code: input.webhookTargetRejection.code,
        };
      }

      if (input.returnUrlRejection) {
        return {
          kind: "return_url_rejected",
          code: input.returnUrlRejection.code,
        };
      }

      const merchantOrder = readAggregateByMerchantOrderNumber(
        connection,
        input.apiClientId,
        input.request.merchant_order_no,
      );
      if (merchantOrder) {
        return { kind: "merchant_order_conflict", orderId: merchantOrder.order.orderId };
      }

      const profiles = input.collectionProfileIds === undefined
        ? [readActiveCollectionProfile(connection)]
        : input.collectionProfileIds.map(id => readCollectionProfileById(connection, id));
      if (profiles.length === 0 || profiles.some(profile => !profile)) {
        throw new Error("collection profile is not initialized");
      }
      const mode = input.amountOffsetMode ?? "INCREASE";
      const amounts = amountCandidates(input.request.amount_cents, mode, input.amountOffsetMaximumCents,
        input.allowZeroAmountOffset === true);
      if (!amounts.length) return { kind: "no_eligible_amount" };
      let selected: { profile: CollectionProfile; allocation: Extract<AmountAllocationResult, { kind: "allocated" }> } | undefined;
      let retryAfterSeconds = Number.POSITIVE_INFINITY;
      for (const profile of profiles) {
        const allocation = allocateAmountSlot(connection, profile!.alipayAccountId, amounts, now);
        if (allocation.kind === "allocated") { selected = { profile: profile!, allocation }; break; }
        retryAfterSeconds = Math.min(retryAfterSeconds, allocation.retryAfterSeconds);
      }
      if (!selected) return { kind: "amount_slots_exhausted", retryAfterSeconds };
      const { profile, allocation } = selected;
      let effectiveProfile = profile;
      let collectionCodeFixedAmountCents: number | null = null;
      const fixedProfileId = input.fixedProfileIdsByAccount
        ?.get(profile.alipayAccountId)
        ?.get(allocation.payableAmountCents);
      if (fixedProfileId !== undefined) {
        const fixedProfile = readCollectionProfileById(connection, fixedProfileId);
        if (!fixedProfile) throw new Error("fixed collection profile is missing");
        if (fixedProfile.alipayAccountId !== profile.alipayAccountId) {
          throw new Error("fixed collection profile belongs to another Alipay account");
        }
        if (fixedProfile.providerAccountKey !== profile.providerAccountKey) {
          throw new Error("fixed collection profile belongs to another provider account generation");
        }
        effectiveProfile = fixedProfile;
        collectionCodeFixedAmountCents = allocation.payableAmountCents;
      }

      const expiresAt = now + input.ttlMilliseconds;
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now ||
        !Number.isSafeInteger(expiresAt + amountReuseCooldownSeconds * 1_000)) {
        throw new RangeError("order expiry is outside the safe integer range");
      }

      const orderId = randomUUID();
      const checkoutId = randomUUID();
      const slotId = randomUUID();
      const key = readOrRotateActiveCheckoutTokenKey(
        connection,
        now,
        checkoutKeyRotationMilliseconds,
      );
      const checkoutToken = deriveCheckoutToken(key.material, checkoutId);
      const tokenDigest = digestCheckoutToken(checkoutToken);

      new IdentityTransaction(connection).ensureApiClientIdentity(input.apiClientId, now);
      const orderInsert = connection
        .prepare(
          `INSERT INTO payment_orders(
             order_id, api_client_id, ${accountColumn ? "alipay_account_id," : ""} merchant_order_no, idempotency_key_digest,
             idempotency_key_digest_version,
             request_fingerprint, request_fingerprint_version,
             webhook_target_request_fingerprint,
             requested_amount_cents, payable_amount_cents,
             allocation_offset_max_cents, amount_reuse_cooldown_seconds, received_amount_cents, currency,
             product_name, note, note_fingerprint, note_fingerprint_version,
             return_url, return_url_fingerprint, return_url_fingerprint_version,
             collection_profile_id, collection_code_fixed_amount_cents, checkout_status, payment_status,
             refund_status, payment_basis, eligible_from, created_at, expires_at,
             closed_at, updated_at, version, order_origin, allocation_mode, allocation_prefer_original, metadata_json
           ) VALUES (
             ?, ?, ${accountColumn ? "?," : ""} ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'CNY',
             ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', 'UNPAID', 'NONE', 'NONE', ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?
           )`,
        )
        .run(
          orderId,
          input.apiClientId,
          ...(accountColumn ? [effectiveProfile.alipayAccountId] : []),
          input.request.merchant_order_no,
          input.idempotencyKeyDigest,
          IDEMPOTENCY_KEY_DIGEST_VERSION,
          input.requestFingerprint,
          fingerprintVersion,
          input.webhookTarget?.requestFingerprint ?? null,
          input.request.amount_cents,
          allocation.payableAmountCents,
          input.amountOffsetMaximumCents,
          amountReuseCooldownSeconds,
          input.request.product_name,
          input.request.note ?? null,
          fingerprintOrderNote(input.request.note ?? null),
          ORDER_NOTE_FINGERPRINT_VERSION,
          input.returnUrl ?? null,
          fingerprintOrderReturnUrl(input.returnUrl ?? null),
          ORDER_RETURN_URL_FINGERPRINT_VERSION,
          effectiveProfile.profileId,
          collectionCodeFixedAmountCents,
          now,
          now,
          expiresAt,
          now,
          origin,
          mode,
          input.allowZeroAmountOffset ? 1 : 0,
          JSON.stringify(input.request.metadata ?? {}),
        );
      assertChangedOnce(orderInsert.changes, "payment order insert");

      if (input.epay) insertEpayOrder(connection, { ...input.epay, orderId, createdAt: now });

      if (input.webhookTarget) {
        const targetInsert = connection
          .prepare(
            `INSERT INTO webhook_targets(
               target_id, order_id, api_client_id, target_format, target_url,
               allowed_origin, url_fingerprint, request_fingerprint,
               request_fingerprint_version, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            orderId,
            input.apiClientId,
            input.webhookTarget.format,
            input.webhookTarget.url,
            input.webhookTarget.allowedOrigin,
            input.webhookTarget.urlFingerprint,
            input.webhookTarget.requestFingerprint,
            input.webhookTarget.requestFingerprintVersion,
            now,
          );
        assertChangedOnce(targetInsert.changes, "webhook target insert");
      }

      const checkoutInsert = connection
        .prepare(
          `INSERT INTO checkout_sessions(
             checkout_id, order_id, token_digest, token_key_version,
             terminal_observation_milliseconds
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          checkoutId,
          orderId,
          tokenDigest,
          key.version,
          checkoutTerminalObservationMilliseconds,
        );
      assertChangedOnce(checkoutInsert.changes, "checkout session insert");

      const slotInsert = connection
        .prepare(
          `INSERT INTO amount_slots(
             slot_id, order_id, ${accountColumn ? "alipay_account_id," : ""} collection_profile_id, payable_amount_cents,
             generation, occupied_from, released_at, release_reason
           ) VALUES (?, ?, ${accountColumn ? "?," : ""} ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          slotId,
          orderId,
          ...(accountColumn ? [effectiveProfile.alipayAccountId] : []),
          effectiveProfile.profileId,
          allocation.payableAmountCents,
          allocation.generation,
          now,
        );
      assertChangedOnce(slotInsert.changes, "amount slot insert");

      insertOrderEvent(connection, {
        orderId,
        sequence: 1,
        type: "CREATED",
        occurredAt: now,
        details: {
          amount_offset_cents: allocation.payableAmountCents - input.request.amount_cents,
          slot_generation: allocation.generation,
        },
      });

      const aggregate = readAggregateById(connection, input.apiClientId, orderId);
      if (!aggregate) throw new Error("inserted order aggregate cannot be read");
      return {
        kind: "created",
        aggregate: { ...aggregate, checkoutToken },
      };
    });
  }

  orderById(apiClientId: string, orderId: string): StoredOrderAggregate | undefined {
    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const aggregate = readAggregateById(connection, apiClientId, orderId);
      if (!aggregate) return { kind: "done", value: undefined } as const;
      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        return { kind: "expire" } as const;
      }
      return { kind: "done", value: withCheckoutToken(connection, aggregate) } as const;
    });
    if (fast.kind === "done") return fast.value;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      expireOrderByIdIfDue(connection, apiClientId, orderId, now);
      const aggregate = readAggregateById(connection, apiClientId, orderId);
      return aggregate ? withCheckoutToken(connection, aggregate) : undefined;
    });
  }

  orderByMerchantOrderNumber(
    apiClientId: string,
    merchantOrderNo: string,
  ): StoredOrderAggregate | undefined {
    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const aggregate = readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo);
      if (!aggregate) return { kind: "done", value: undefined } as const;
      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        return { kind: "expire" } as const;
      }
      return { kind: "done", value: withCheckoutToken(connection, aggregate) } as const;
    });
    if (fast.kind === "done") return fast.value;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      const current = readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo);
      if (!current) return undefined;
      expireOrderByIdIfDue(connection, apiClientId, current.order.orderId, now);
      const aggregate = readAggregateById(connection, apiClientId, current.order.orderId);
      return aggregate ? withCheckoutToken(connection, aggregate) : undefined;
    });
  }

  adminOrderPage(
    filters: AdminOrderFilters,
    cursor: AdminOrderCursor | null,
    limit: number,
    requestedQuery?: ListQuery<OrderSort>,
  ): StoredAdminOrderPage {
    validateAdminOrderPageInput(filters, cursor, limit);
    const clientIds = normalizeSiteClientIds(filters.apiClientId, filters.apiClientIds);
    const query = normalizeListQuery(requestedQuery, ORDER_SORT_FIELDS, "created_at", "desc");
    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const overdue = connection
        .prepare("SELECT 1 FROM payment_orders WHERE checkout_status = 'OPEN' AND expires_at <= ? LIMIT 1")
        .get(now);
      if (overdue) return null;
      return this.#queryAdminOrderPage(connection, filters, clientIds, cursor, limit, query, now, false);
    });
    if (fast !== null) return fast;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      expireDueOrders(connection, now, EXPIRY_SWEEP_LIMIT);
      return this.#queryAdminOrderPage(connection, filters, clientIds, cursor, limit, query, now, true);
    });
  }

  #queryAdminOrderPage(
    connection: DatabaseSync,
    filters: AdminOrderFilters,
    clientIds: readonly string[],
    cursor: AdminOrderCursor | null,
    limit: number,
    query: ReturnType<typeof normalizeListQuery<OrderSort>>,
    now: number,
    canExpire: boolean,
  ): StoredAdminOrderPage {
    if (clientIds.length > 0 || filters.alipayAccountId !== undefined || !isDefaultQuery(query, "created_at", "desc")) {
      const search = listSearch(["orders.order_id", "orders.merchant_order_no", "orders.product_name"], query.q);
      const seek = listKeyset("orders." + query.sortBy, ["orders.order_id"], query.sortOrder, cursor?.position, query.sortBy === "received_amount_cents");
      const dates = listCreatedDates("orders.created_at", query.createdFrom, query.createdTo);
      const where = [search.where, seek.where, dates.where].filter(Boolean);
      const parameters: Array<string | number> = [...search.parameters, ...seek.parameters, ...dates.parameters];
      const siteFilter = buildSiteInClause("orders.api_client_id", clientIds);
      if (siteFilter) { where.push(siteFilter.where); parameters.push(...siteFilter.parameters); }
      if (filters.alipayAccountId !== undefined) { where.push("orders.alipay_account_id = ?"); parameters.push(filters.alipayAccountId); }
      if (filters.paymentStatus !== null) { where.push("orders.payment_status = ?"); parameters.push(filters.paymentStatus); }
      if (filters.checkoutStatus === "EXPIRED") {
        where.push("(orders.checkout_status = 'EXPIRED' OR (orders.checkout_status = 'OPEN' AND orders.expires_at <= ?))"); parameters.push(now);
      } else if (filters.checkoutStatus === "OPEN") {
        where.push("orders.checkout_status = 'OPEN' AND orders.expires_at > ?"); parameters.push(now);
      } else if (filters.checkoutStatus === "CLOSED") where.push("orders.checkout_status = 'CLOSED'");
      const statement = connection.prepare(
        `${aggregateSelect(connection)} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${seek.orderBy} LIMIT ?`
      );
      const readRows = () => statement.all(...parameters, limit + 1) as unknown as AggregateRow[];
      let rows = readRows();
      if (canExpire) {
        let expired = false;
        for (const row of rows) if (row.checkout_status === "OPEN" && toSafeInteger(row.expires_at, "order expiry") <= now) {
          expireOrder(connection, row.order_id, now); expired = true;
        }
        if (expired) rows = readRows();
      }
      return buildStoredAdminOrderPage(rows, limit, query);
    }
    if (filters.checkoutStatus === "EXPIRED") {
      let rows = readExpiredAdminOrderRows(
        connection,
        filters.paymentStatus,
        cursor,
        now,
        limit + 1,
      );
      if (canExpire) {
        let expiredSelectedOrder = false;
        for (const row of rows) {
          if (
            row.checkout_status === "OPEN" &&
            toSafeInteger(row.expires_at, "order expiry") <= now
          ) {
            expireOrder(connection, row.order_id, now);
            expiredSelectedOrder = true;
          }
        }
        if (expiredSelectedOrder) {
          rows = readExpiredAdminOrderRows(
            connection,
            filters.paymentStatus,
            cursor,
            now,
            limit + 1,
          );
        }
      }
      return buildStoredAdminOrderPage(rows, limit);
    }

    const where: string[] = [];
    const parameters: Array<string | number> = [];
    if (filters.checkoutStatus !== null) {
      if (filters.checkoutStatus === "OPEN") {
        where.push("orders.checkout_status = 'OPEN' AND orders.expires_at > ?");
        parameters.push(now);
      } else {
        where.push("orders.checkout_status = 'CLOSED'");
      }
    }
    if (filters.paymentStatus !== null) {
      where.push("orders.payment_status = ?");
      parameters.push(filters.paymentStatus);
    }
    if (cursor !== null) {
      where.push("(orders.created_at, orders.order_id) < (?, ?)");
      parameters.push(cursor.createdAt, cursor.orderId);
    }
    const statement = connection.prepare(
      `${aggregateSelect(connection)}
       ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY orders.created_at DESC, orders.order_id DESC
       LIMIT ?`,
    );
    const readRows = () =>
      statement.all(...parameters, limit + 1) as unknown as AggregateRow[];
    let rows = readRows();
    if (canExpire) {
      let expiredSelectedOrder = false;
      for (const row of rows) {
        if (
          row.checkout_status === "OPEN" &&
          toSafeInteger(row.expires_at, "order expiry") <= now
        ) {
          expireOrder(connection, row.order_id, now);
          expiredSelectedOrder = true;
        }
      }
      if (expiredSelectedOrder) rows = readRows();
    }
    return buildStoredAdminOrderPage(rows, limit);
  }

  adminCheckoutToken(orderId: string): string | null | undefined {
    return this.#database.read((connection) => {
      const aggregate = readAggregateByAdminId(connection, orderId);
      if (!aggregate) return undefined;
      if (!checkoutAvailable(aggregate, this.#peekLogicalNow(connection))) return null;
      return withCheckoutToken(connection, aggregate).checkoutToken;
    });
  }

  adminOrderById(orderId: string): StoredAdminOrderDetail | undefined {
    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const aggregate = readAggregateByAdminId(connection, orderId);
      if (!aggregate) return { kind: "done", value: undefined } as const;
      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        return { kind: "expire" } as const;
      }
      return {
        kind: "done",
        value: mapStoredAdminOrderDetail(connection, aggregate, now),
      } as const;
    });
    if (fast.kind === "done") return fast.value;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      let aggregate = readAggregateByAdminId(connection, orderId);
      if (!aggregate) return undefined;
      expireOrderByIdIfDue(connection, aggregate.order.apiClientId, orderId, now);
      aggregate = readAggregateByAdminId(connection, orderId);
      if (!aggregate) throw new Error("administrator order aggregate cannot be read");
      return mapStoredAdminOrderDetail(connection, aggregate, now);
    });
  }

  adminOrderByMerchantOrderNumber(
    apiClientId: string,
    merchantOrderNo: string,
  ): StoredAdminOrderDetail | undefined {
    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const aggregate = readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo);
      if (!aggregate) return { kind: "done", value: undefined } as const;
      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        return { kind: "expire" } as const;
      }
      return {
        kind: "done",
        value: mapStoredAdminOrderDetail(connection, aggregate, now),
      } as const;
    });
    if (fast.kind === "done") return fast.value;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      let aggregate = readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo);
      if (!aggregate) return undefined;
      expireOrderByIdIfDue(connection, apiClientId, aggregate.order.orderId, now);
      aggregate = readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo);
      if (!aggregate) throw new Error("administrator merchant order aggregate cannot be read");
      return mapStoredAdminOrderDetail(connection, aggregate, now);
    });
  }

  closeOrder(apiClientId: string, identifier: string, byMerchantNo = false, nativeOnly = false): StoredOrderAggregate | undefined {
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      let aggregate = byMerchantNo
        ? readAggregateByMerchantOrderNumber(connection, apiClientId, identifier)
        : readAggregateById(connection, apiClientId, identifier);
      if (!aggregate || (nativeOnly && aggregate.order.origin !== "NATIVE")) return undefined;
      if (nativeOnly && aggregate.order.paymentStatus !== "UNPAID") return withCheckoutToken(connection, aggregate);
      const orderId = aggregate.order.orderId;

      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        expireOrder(connection, aggregate.order.orderId, now);
        aggregate = readAggregateById(connection, apiClientId, orderId);
        if (!aggregate) throw new Error("expired order aggregate cannot be read");
      }

      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.paymentStatus === "UNPAID") {
        const result = connection
          .prepare(
            `UPDATE payment_orders
                SET checkout_status = 'CLOSED',
                    closed_at = ?,
                    updated_at = ?,
                    version = version + 1
              WHERE order_id = ?
                AND api_client_id = ?
                AND checkout_status = 'OPEN'
                AND payment_status = 'UNPAID'
                AND expires_at > ?`,
          )
          .run(now, now, orderId, apiClientId, now);
        assertChangedOnce(result.changes, "checkout close");
        insertOrderEvent(connection, {
          orderId,
          sequence: aggregate.order.version + 1,
          type: "CHECKOUT_CLOSED",
          occurredAt: now,
          details: { reason: "api_request" },
        });
        aggregate = readAggregateById(connection, apiClientId, orderId);
        if (!aggregate) throw new Error("closed order aggregate cannot be read");
      }
      return withCheckoutToken(connection, aggregate);
    });
  }

  adminCloseOrder(input: AdminCloseOrderInput): StoredAdminCloseOrderResult {
    adminOperationIdSchema.parse(input.orderId);
    const validated = adminCloseOrderRequestSchema.parse({
      operation_id: input.operationId,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    const normalizedReason =
      validated.reason && validated.reason.length > 0 ? validated.reason : null;
    return this.#database.write((connection) => {
      assertSiteOrder(connection, input.expectedClientId, input.orderId);
      const now = this.#logicalNow(connection);
      let aggregate = readAggregateByAdminId(connection, input.orderId);
      if (!aggregate) {
        throw new AdminOperationError(404, "order_not_found", "订单不存在");
      }
      // The audit entry keeps the operation ID reserved after the order is archived.
      const operations = connection.prepare(
        `SELECT subject_id, actor_id, json_extract(details_json, '$.reason') AS reason
           FROM audit_events
          WHERE action = 'orders.checkout_closed' AND actor_type = 'ADMIN'
            AND outcome = 'SUCCESS' AND subject_type = 'order'
            AND json_extract(details_json, '$.operation_id') = ?
          LIMIT 2`,
      ).all(validated.operation_id) as Array<{ subject_id: string; actor_id: string; reason: string | null }>;
      const previous = operations[0];
      if (previous) {
        if (
          operations.length !== 1 ||
          previous.subject_id !== input.orderId ||
          previous.actor_id !== input.actorId ||
          (previous.reason ?? null) !== normalizedReason ||
          aggregate.order.checkoutStatus !== "CLOSED"
        ) {
          throw new AdminOperationError(
            409,
            "admin_operation_conflict",
            "操作编号已经用于其他请求，请刷新后重试",
          );
        }
        return {
          order: mapStoredAdminOrderDetail(connection, aggregate, now),
          replayed: true,
        };
      }
      if (aggregate.order.checkoutStatus === "CLOSED") {
        throw new AdminOperationError(
          409,
          "order_already_closed",
          "该订单收银台已关闭，无需重复操作",
        );
      }
      if (aggregate.order.paymentStatus !== "UNPAID") {
        throw new AdminOperationError(
          409,
          "order_close_not_allowed",
          "订单已确认收款或存在争议，不能手动关闭收银台",
        );
      }
      if (aggregate.order.checkoutStatus === "EXPIRED" || aggregate.order.expiresAt <= now) {
        throw new AdminOperationError(
          409,
          "order_already_expired",
          "该订单收银台已过期，无需手动关闭",
        );
      }
      const result = connection
        .prepare(
          `UPDATE payment_orders
              SET checkout_status = 'CLOSED',
                  closed_at = ?,
                  updated_at = ?,
                  version = version + 1
            WHERE order_id = ?
              AND checkout_status = 'OPEN'
              AND payment_status = 'UNPAID'
              AND expires_at > ?`,
        )
        .run(now, now, input.orderId, now);
      assertChangedOnce(result.changes, "administrator checkout close");
      const nextVersion = aggregate.order.version + 1;
      insertOrderEvent(connection, {
        orderId: input.orderId,
        sequence: nextVersion,
        type: "CHECKOUT_CLOSED",
        occurredAt: now,
        details: {
          reason: "admin_request",
          actor_id: input.actorId,
          ...(normalizedReason !== null ? { admin_reason: normalizedReason } : {}),
          operation_id: validated.operation_id,
        },
        audit: {
          actorType: "ADMIN",
          actorId: input.actorId,
          requestId: input.requestId,
          remoteAddressHash: input.remoteAddressHash,
          operationId: validated.operation_id,
          reason: normalizedReason,
        },
      });
      aggregate = readAggregateByAdminId(connection, input.orderId);
      if (!aggregate) throw new Error("closed administrator order aggregate cannot be read");
      return {
        order: mapStoredAdminOrderDetail(connection, aggregate, now),
        replayed: false,
      };
    });
  }

  publicCheckoutByTokenDigest(tokenDigest: string): StoredOrderAggregate | undefined {
    const current = this.#database.read((connection) => {
      const aggregate = readAggregateByTokenDigest(connection, tokenDigest);
      if (!aggregate) return { kind: "missing" } as const;
      const logicalNow = readOrderClock(connection);
      if (
        aggregate.order.checkoutStatus !== "OPEN" &&
        !isTerminalCheckoutObservable(aggregate, logicalNow)
      ) {
        return { kind: "missing" } as const;
      }
      const physicalNow = this.#readPhysicalTime(connection);
      assertOrderClockIsUsable(logicalNow, physicalNow);
      const now = Math.max(logicalNow, physicalNow);
      if (aggregate.order.checkoutStatus !== "OPEN") {
        return isTerminalCheckoutObservable(aggregate, now)
          ? { kind: "current", aggregate: withCheckoutToken(connection, aggregate) } as const
          : { kind: "terminal" } as const;
      }
      if (aggregate.order.expiresAt > now) {
        return { kind: "current", aggregate: withCheckoutToken(connection, aggregate) } as const;
      }
      return { kind: "expired" } as const;
    });
    if (current.kind === "missing") return undefined;
    if (current.kind === "current") return current.aggregate;

    // Terminal reads advance the persisted logical clock. Once the observation
    // window has elapsed, a later system-clock rollback cannot revive the link.
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      let aggregate = readAggregateByTokenDigest(connection, tokenDigest);
      if (!aggregate) return undefined;
      if (aggregate.order.checkoutStatus === "OPEN" && aggregate.order.expiresAt <= now) {
        expireOrder(connection, aggregate.order.orderId, now);
        aggregate = readAggregateByTokenDigest(connection, tokenDigest);
        if (!aggregate) throw new Error("expired checkout aggregate cannot be read");
      }
      if (
        aggregate.order.checkoutStatus !== "OPEN" &&
        !isTerminalCheckoutObservable(aggregate, now)
      ) {
        return undefined;
      }
      return withCheckoutToken(connection, aggregate);
    });
  }

  #peekLogicalNow(connection: DatabaseSync): number {
    const logicalNow = readOrderClock(connection);
    const physicalNow = this.#readPhysicalTime(connection);
    assertOrderClockIsUsable(logicalNow, physicalNow);
    return Math.max(logicalNow, physicalNow);
  }

  #logicalNow(connection: DatabaseSync): number {
    const physicalNow = this.#readPhysicalTime(connection);
    assertOrderClockIsUsable(readOrderClock(connection), physicalNow);
    const row = connection
      .prepare(
        `UPDATE order_clock
            SET last_now_ms = max(last_now_ms, ?)
          WHERE singleton_key = 1
          RETURNING last_now_ms`,
      )
      .get(physicalNow) as { last_now_ms: bigint | number } | undefined;
    if (!row) throw new Error("order clock is not initialized");
    return toSafeInteger(row.last_now_ms, "logical order time");
  }

  #readPhysicalTime(connection: DatabaseSync): number {
    if (!this.#physicalClock) return this.#clock.read(connection);
    const physicalNow = this.#physicalClock();
    if (!Number.isSafeInteger(physicalNow) || physicalNow < 0) {
      throw new RangeError("order clock must return a non-negative safe integer");
    }
    return physicalNow;
  }
}

function assertOrderClockIsUsable(logicalNow: number, physicalNow: number): void {
  if (logicalNow - physicalNow > MAX_ORDER_CLOCK_AHEAD_MILLISECONDS) {
    throw new OrderClockError();
  }
}

type AmountAllocationResult =
  | {
      readonly kind: "allocated";
      readonly payableAmountCents: number;
      readonly generation: number;
    }
  | {
      readonly kind: "exhausted";
      readonly retryAfterSeconds: number;
    };

function allocateAmountSlot(
  connection: DatabaseSync,
  alipayAccountId: string,
  amounts: readonly number[],
  now: number,
): AmountAllocationResult {
  let earliestAvailableAt: number | undefined;
  const findOpen = connection.prepare(
      `SELECT order_id, expires_at, amount_reuse_cooldown_seconds
         FROM payment_orders
        WHERE alipay_account_id = ? AND payable_amount_cents = ? AND checkout_status = 'OPEN'`,
  );
  const findLatest = connection.prepare(
    `SELECT slot.generation, slot.released_at, orders.checkout_status,
            orders.closed_at, orders.expires_at, orders.amount_reuse_cooldown_seconds
       FROM amount_slots AS slot
       JOIN payment_orders AS orders ON orders.order_id = slot.order_id
      WHERE slot.alipay_account_id = ? AND slot.payable_amount_cents = ?
      ORDER BY slot.generation DESC LIMIT 1`,
  );
  for (const payableAmountCents of amounts) {
    const open = findOpen.get(alipayAccountId, payableAmountCents) as {
      order_id: string;
      expires_at: bigint | number;
      amount_reuse_cooldown_seconds: bigint | number;
    } | undefined;
    if (open) {
      const expiresAt = toSafeInteger(open.expires_at, "order expiry");
      if (expiresAt <= now) {
        expireOrder(connection, open.order_id, now);
      } else {
        earliestAvailableAt = minimumDefined(earliestAvailableAt, amountReuseAvailableAt(
          expiresAt, toSafeInteger(open.amount_reuse_cooldown_seconds, "amount reuse cooldown"),
        ));
        continue;
      }
    }

    const latest = findLatest.get(alipayAccountId, payableAmountCents) as {
      generation: bigint | number;
      released_at: bigint | number | null;
      checkout_status: CheckoutStatus;
      closed_at: bigint | number | null;
      expires_at: bigint | number;
      amount_reuse_cooldown_seconds: bigint | number;
    } | undefined;
    if (!latest) {
      return { kind: "allocated", payableAmountCents, generation: 1 };
    }
    if (latest.released_at === null) {
      throw new Error("active amount slot is detached from its open order");
    }
    if (latest.checkout_status === "OPEN" || latest.closed_at === null) {
      throw new Error("released amount slot has no terminal order");
    }
    // A delayed expiry sweep must not restart the cooldown at its later closed_at.
    const endedAt = latest.checkout_status === "EXPIRED"
      ? toSafeInteger(latest.expires_at, "order expiry")
      : toSafeInteger(latest.closed_at, "order close time");
    const availableAt = Math.max(
      toSafeInteger(latest.released_at, "amount slot release time"),
      amountReuseAvailableAt(endedAt, toSafeInteger(latest.amount_reuse_cooldown_seconds, "amount reuse cooldown")),
    );
    if (availableAt > now) {
      earliestAvailableAt = minimumDefined(earliestAvailableAt, availableAt);
      continue;
    }
    const generation = toSafeInteger(latest.generation, "amount slot generation") + 1;
    if (!Number.isSafeInteger(generation)) {
      throw new Error("amount slot generation is outside the safe integer range");
    }
    return { kind: "allocated", payableAmountCents, generation };
  }
  if (earliestAvailableAt === undefined || earliestAvailableAt <= now) {
    throw new Error("exhausted amount slots have no future release time");
  }
  return {
    kind: "exhausted",
    retryAfterSeconds: Math.max(1, Math.ceil((earliestAvailableAt - now) / 1_000)),
  };
}

function amountReuseAvailableAt(endedAt: number, cooldownSeconds: number): number {
  const availableAt = endedAt + cooldownSeconds * 1_000;
  if (!Number.isSafeInteger(availableAt)) {
    throw new Error("amount reuse time is outside the safe integer range");
  }
  return availableAt;
}

function minimumDefined(current: number | undefined, candidate: number): number {
  return current === undefined ? candidate : Math.min(current, candidate);
}

function expireDueOrders(connection: DatabaseSync, now: number, limit: number): void {
  const rows = connection
    .prepare(
      `SELECT order_id
         FROM payment_orders
        WHERE checkout_status = 'OPEN' AND expires_at <= ?
        ORDER BY expires_at, order_id
        LIMIT ?`,
    )
    .all(now, limit) as Array<{ order_id: string }>;
  for (const row of rows) expireOrder(connection, row.order_id, now);
}

function expireOrderByIdIfDue(
  connection: DatabaseSync,
  apiClientId: string,
  orderId: string,
  now: number,
): void {
  const row = connection
    .prepare(
      `SELECT expires_at
         FROM payment_orders
        WHERE order_id = ? AND api_client_id = ? AND checkout_status = 'OPEN'`,
    )
    .get(orderId, apiClientId) as { expires_at: bigint | number } | undefined;
  if (row && toSafeInteger(row.expires_at, "order expiry") <= now) {
    expireOrder(connection, orderId, now);
  }
}

function expireOrder(connection: DatabaseSync, orderId: string, now: number): void {
  const row = connection
    .prepare(
      `SELECT version, expires_at
         FROM payment_orders
        WHERE order_id = ? AND checkout_status = 'OPEN'`,
    )
    .get(orderId) as
    | { version: bigint | number; expires_at: bigint | number }
    | undefined;
  if (!row || toSafeInteger(row.expires_at, "order expiry") > now) return;
  const sequence = toSafeInteger(row.version, "order version") + 1;
  const result = connection
    .prepare(
      `UPDATE payment_orders
          SET checkout_status = 'EXPIRED',
              closed_at = ?,
              updated_at = ?,
              version = version + 1
        WHERE order_id = ?
          AND checkout_status = 'OPEN'
          AND expires_at <= ?`,
    )
    .run(now, now, orderId, now);
  assertChangedOnce(result.changes, "checkout expiry");
  insertOrderEvent(connection, {
    orderId,
    sequence,
    type: "CHECKOUT_EXPIRED",
    occurredAt: now,
    details: { reason: "ttl_elapsed" },
  });
}

function insertOrderEvent(
  connection: DatabaseSync,
  input: {
    readonly orderId: string;
    readonly sequence: number;
    readonly type: "CREATED" | "CHECKOUT_CLOSED" | "CHECKOUT_EXPIRED";
    readonly occurredAt: number;
    readonly details: Readonly<Record<string, unknown>>;
    readonly audit?: {
      readonly actorType: "ADMIN";
      readonly actorId: string;
      readonly requestId?: string | undefined;
      readonly remoteAddressHash?: string | undefined;
      readonly operationId: string;
      readonly reason: string | null;
    };
  },
): void {
  const detailsJson = JSON.stringify(input.details);
  const result = connection
    .prepare(
      `INSERT INTO order_events(
         event_id, order_id, sequence, event_type, occurred_at,
         details_json, details_fingerprint
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      input.orderId,
      input.sequence,
      input.type,
      input.occurredAt,
      detailsJson,
      orderEventDetailsFingerprint(detailsJson),
    );
  assertChangedOnce(result.changes, "order event insert");
  if (auditContextAvailable(connection)) {
    const order = connection.prepare("SELECT api_client_id, requested_amount_cents, payable_amount_cents, checkout_status FROM payment_orders WHERE order_id = ?").get(input.orderId)!;
    const scope = currentAuditContext();
    const automatic = input.type === "CHECKOUT_EXPIRED";
    appendAuditEvent(connection, {
      occurredAt: input.occurredAt,
      actorType: input.audit?.actorType ?? (automatic ? "SYSTEM" : scope?.actorType ?? "SYSTEM"),
      actorId: input.audit?.actorId ?? (automatic ? undefined : scope?.actorId ?? undefined),
      requestId: input.audit?.requestId,
      remoteAddressHash: input.audit?.remoteAddressHash,
      action: input.type === "CREATED" ? "orders.created" : input.type === "CHECKOUT_CLOSED" ? "orders.checkout_closed" : "orders.checkout_expired",
      outcome: "SUCCESS", subjectType: "order", subjectId: input.orderId,
      context: {
        ...auditSiteContext(connection, String(order.api_client_id)),
        ...(automatic ? { sourceAddress: null, userAgent: null } : {}),
      },
      details: {
        order_id: input.orderId,
        order_version: input.sequence,
        requested_amount_cents: Number(order.requested_amount_cents),
        payable_amount_cents: Number(order.payable_amount_cents),
        checkout_status: order.checkout_status,
        ...(input.audit
          ? {
              operation_id: input.audit.operationId,
              ...(input.audit.reason !== null ? { reason: input.audit.reason } : {}),
            }
          : {}),
      },
    });
  }
}

type AggregateRow = {
  order_id: string;
  api_client_id: string;
  alipay_account_id: string;
  merchant_order_no: string;
  idempotency_key_digest: string;
  idempotency_key_digest_version: bigint | number;
  request_fingerprint: string;
  request_fingerprint_version: bigint | number;
  requested_amount_cents: bigint | number;
  payable_amount_cents: bigint | number;
  allocation_offset_max_cents: bigint | number;
  order_origin: PaymentOrder["origin"];
  amount_reuse_cooldown_seconds: bigint | number;
  received_amount_cents: bigint | number | null;
  currency: "CNY";
  product_name: string;
  note: string | null;
  note_fingerprint: string;
  note_fingerprint_version: bigint | number;
  return_url: string | null;
  return_url_fingerprint: string;
  return_url_fingerprint_version: bigint | number;
  collection_profile_id: string;
  collection_code_fixed_amount_cents: bigint | number | null;
  checkout_status: CheckoutStatus;
  payment_status: PaymentStatus;
  refund_status: RefundStatus;
  payment_basis: PaymentBasis;
  eligible_from: bigint | number;
  created_at: bigint | number;
  expires_at: bigint | number;
  closed_at: bigint | number | null;
  updated_at: bigint | number;
  order_version: bigint | number;
  checkout_id: string;
  token_digest: string;
  token_key_version: bigint | number;
  terminal_observation_milliseconds: bigint | number;
  profile_version: bigint | number;
  provider_account_key: string;
  code_payload: string;
  payload_fingerprint: string;
  profile_fingerprint: string;
  evidence_policy: "UNIQUE_AMOUNT_AUTO";
  profile_created_at: bigint | number;
  webhook_target_request_fingerprint: string | null;
  target_id: string | null;
  target_format: WebhookTargetFormat | null;
  target_url: string | null;
  target_allowed_origin: string | null;
  target_url_fingerprint: string | null;
  target_request_fingerprint: string | null;
  target_request_fingerprint_version: bigint | number | null;
  target_created_at: bigint | number | null;
};

const AGGREGATE_SELECT = `
  SELECT
    orders.order_id,
    orders.api_client_id,
    orders.alipay_account_id,
    orders.merchant_order_no,
    orders.idempotency_key_digest,
    orders.idempotency_key_digest_version,
    orders.request_fingerprint,
    orders.request_fingerprint_version,
    orders.requested_amount_cents,
    orders.payable_amount_cents,
    orders.allocation_offset_max_cents,
    orders.order_origin,
    orders.amount_reuse_cooldown_seconds,
    orders.received_amount_cents,
    orders.currency,
    orders.product_name,
    orders.note,
    orders.note_fingerprint,
    orders.note_fingerprint_version,
    orders.return_url,
    orders.return_url_fingerprint,
    orders.return_url_fingerprint_version,
    orders.collection_profile_id,
    orders.collection_code_fixed_amount_cents,
    orders.checkout_status,
    orders.payment_status,
    orders.refund_status,
    orders.payment_basis,
    orders.eligible_from,
    orders.created_at,
    orders.expires_at,
    orders.closed_at,
    orders.updated_at,
    orders.version AS order_version,
    checkout.checkout_id,
    checkout.token_digest,
    checkout.token_key_version,
    checkout.terminal_observation_milliseconds,
    profile.version AS profile_version,
    COALESCE(profile_provider.provider_account_key, profile.provider_account_key)
      AS provider_account_key,
    profile.code_payload,
    profile.payload_fingerprint,
    profile.profile_fingerprint,
    profile.evidence_policy,
    profile.created_at AS profile_created_at,
    orders.webhook_target_request_fingerprint,
    target.target_id,
    target.target_format,
    target.target_url,
    target.allowed_origin AS target_allowed_origin,
    target.url_fingerprint AS target_url_fingerprint,
    target.request_fingerprint AS target_request_fingerprint,
    target.request_fingerprint_version AS target_request_fingerprint_version,
    target.created_at AS target_created_at
  FROM payment_orders AS orders
  JOIN checkout_sessions AS checkout ON checkout.order_id = orders.order_id
  JOIN collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
  LEFT JOIN collection_profile_provider_accounts AS profile_provider
    ON profile_provider.profile_id = profile.profile_id
  LEFT JOIN webhook_targets AS target ON target.order_id = orders.order_id
`;

const ADMIN_ORDER_CHECKOUT_SELECT = AGGREGATE_SELECT.replace(
  "FROM payment_orders AS orders",
  "FROM payment_orders AS orders INDEXED BY payment_orders_checkout_created_idx",
);

const ADMIN_ORDER_CHECKOUT_PAYMENT_SELECT = AGGREGATE_SELECT.replace(
  "FROM payment_orders AS orders",
  "FROM payment_orders AS orders INDEXED BY payment_orders_checkout_payment_created_idx",
);

function hasAccountColumn(connection: DatabaseSync): boolean {
  return (connection.prepare("PRAGMA table_info(collection_profiles)").all() as { name: string }[])
    .some(column => column.name === "alipay_account_id");
}

function aggregateSelect(connection: DatabaseSync, select = AGGREGATE_SELECT): string {
  return hasAccountColumn(connection) ? select : select.replace("orders.alipay_account_id,", "'default' AS alipay_account_id,");
}

function readExpiredAdminOrderRows(
  connection: DatabaseSync,
  paymentStatus: PaymentStatus | null,
  cursor: AdminOrderCursor | null,
  now: number,
  limit: number,
): AggregateRow[] {
  const storedExpired = readAdminOrderCheckoutBranch(
    connection,
    "EXPIRED",
    paymentStatus,
    cursor,
    null,
    limit,
  );
  const overdueOpen = readAdminOrderCheckoutBranch(
    connection,
    "OPEN",
    paymentStatus,
    cursor,
    now,
    limit,
  );
  return mergeAdminOrderRows(storedExpired, overdueOpen, limit);
}

function readAdminOrderCheckoutBranch(
  connection: DatabaseSync,
  checkoutStatus: "OPEN" | "EXPIRED",
  paymentStatus: PaymentStatus | null,
  cursor: AdminOrderCursor | null,
  expiresAtMaximum: number | null,
  limit: number,
): AggregateRow[] {
  const where = ["orders.checkout_status = ?"];
  const parameters: Array<string | number> = [checkoutStatus];
  if (expiresAtMaximum !== null) {
    where.push("orders.expires_at <= ?");
    parameters.push(expiresAtMaximum);
  }
  if (paymentStatus !== null) {
    where.push("orders.payment_status = ?");
    parameters.push(paymentStatus);
  }
  if (cursor !== null) {
    where.push("(orders.created_at, orders.order_id) < (?, ?)");
    parameters.push(cursor.createdAt, cursor.orderId);
  }
  const select = paymentStatus === null
    ? ADMIN_ORDER_CHECKOUT_SELECT
    : ADMIN_ORDER_CHECKOUT_PAYMENT_SELECT;
  return connection
    .prepare(
      `${aggregateSelect(connection, select)}
       WHERE ${where.join(" AND ")}
       ORDER BY orders.created_at DESC, orders.order_id DESC
       LIMIT ?`,
    )
    .all(...parameters, limit) as unknown as AggregateRow[];
}

function mergeAdminOrderRows(
  left: readonly AggregateRow[],
  right: readonly AggregateRow[],
  limit: number,
): AggregateRow[] {
  const merged: AggregateRow[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  while (merged.length < limit && (leftIndex < left.length || rightIndex < right.length)) {
    const leftRow = left[leftIndex];
    const rightRow = right[rightIndex];
    if (
      leftRow !== undefined &&
      (rightRow === undefined || compareAdminOrderRows(leftRow, rightRow) <= 0)
    ) {
      merged.push(leftRow);
      leftIndex += 1;
    } else if (rightRow !== undefined) {
      merged.push(rightRow);
      rightIndex += 1;
    }
  }
  return merged;
}

function compareAdminOrderRows(left: AggregateRow, right: AggregateRow): number {
  const leftCreatedAt = toSafeInteger(left.created_at, "administrator order creation time");
  const rightCreatedAt = toSafeInteger(right.created_at, "administrator order creation time");
  if (leftCreatedAt !== rightCreatedAt) return leftCreatedAt > rightCreatedAt ? -1 : 1;
  if (left.order_id === right.order_id) return 0;
  return left.order_id > right.order_id ? -1 : 1;
}

function buildStoredAdminOrderPage(
  rows: readonly AggregateRow[],
  limit: number,
  query?: ListQuery<OrderSort>,
): StoredAdminOrderPage {
  const selected = rows.slice(0, limit);
  const last = selected.at(-1);
  return Object.freeze({
    orders: Object.freeze(selected.map((row) => mapStoredAdminOrder(mapAggregate(row)))),
    nextCursor: rows.length > limit && last
      ? Object.freeze({
          createdAt: toSafeInteger(last.created_at, "administrator order cursor time"),
          orderId: last.order_id,
          ...(query ? { position: { value: last[query.sortBy] === null ? null : toSafeInteger(last[query.sortBy]!, "order sort value"), keys: [last.order_id] } } : {}),
        })
      : null,
  });
}

function readAggregateById(
  connection: DatabaseSync,
  apiClientId: string,
  orderId: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const row = connection
    .prepare(`${aggregateSelect(connection)} WHERE orders.api_client_id = ? AND orders.order_id = ?`)
    .get(apiClientId, orderId) as AggregateRow | undefined;
  return row ? mapAggregate(row) : undefined;
}

function readAggregateByAdminId(
  connection: DatabaseSync,
  orderId: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const row = connection
    .prepare(`${aggregateSelect(connection)} WHERE orders.order_id = ?`)
    .get(orderId) as AggregateRow | undefined;
  return row ? mapAggregate(row) : undefined;
}

function readAggregateByMerchantOrderNumber(
  connection: DatabaseSync,
  apiClientId: string,
  merchantOrderNo: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const row = connection
    .prepare(
      `${aggregateSelect(connection)}
       WHERE orders.api_client_id = ? AND orders.merchant_order_no = ?`,
    )
    .get(apiClientId, merchantOrderNo) as AggregateRow | undefined;
  return row ? mapAggregate(row) : undefined;
}

function readAggregateByIdempotencyDigest(
  connection: DatabaseSync,
  apiClientId: string,
  digest: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const row = connection
    .prepare(
      `${aggregateSelect(connection)}
       WHERE orders.api_client_id = ? AND orders.idempotency_key_digest = ?`,
    )
    .get(apiClientId, digest) as AggregateRow | undefined;
  return row ? mapAggregate(row) : undefined;
}

function readAggregateByLegacyIdempotencyKey(
  connection: DatabaseSync,
  apiClientId: string,
  idempotencyKey: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const namespaces = connection.prepare(
    `SELECT namespace_id
       FROM api_client_idempotency_namespaces
      WHERE client_id = ?
      ORDER BY namespace_id`,
  ).all(apiClientId) as Array<{ namespace_id: string }>;
  for (const namespace of namespaces) {
    const aggregate = readAggregateByIdempotencyDigest(
      connection,
      apiClientId,
      digestIdempotencyKey(namespace.namespace_id, idempotencyKey),
    );
    if (aggregate) return aggregate;
  }
  return undefined;
}

function readAggregateByTokenDigest(
  connection: DatabaseSync,
  digest: string,
): Omit<StoredOrderAggregate, "checkoutToken"> | undefined {
  const row = connection
    .prepare(`${aggregateSelect(connection)} WHERE checkout.token_digest = ?`)
    .get(digest) as AggregateRow | undefined;
  return row ? mapAggregate(row) : undefined;
}

function mapAggregate(row: AggregateRow): Omit<StoredOrderAggregate, "checkoutToken"> {
  const idempotencyDigestVersion = toSafeInteger(
    row.idempotency_key_digest_version,
    "idempotency key digest version",
  );
  if (idempotencyDigestVersion !== IDEMPOTENCY_KEY_DIGEST_VERSION) {
    throw new Error(`unsupported idempotency key digest version ${idempotencyDigestVersion}`);
  }
  const fingerprintVersion = toSafeInteger(
    row.request_fingerprint_version,
    "request fingerprint version",
  );
  if (fingerprintVersion !== 1 && fingerprintVersion !== CREATE_ORDER_REQUEST_FINGERPRINT_VERSION) {
    throw new Error(`unsupported request fingerprint version ${fingerprintVersion}`);
  }
  const noteFingerprintVersion = toSafeInteger(
    row.note_fingerprint_version,
    "order note fingerprint version",
  );
  if (noteFingerprintVersion !== ORDER_NOTE_FINGERPRINT_VERSION) {
    throw new Error(`unsupported order note fingerprint version ${noteFingerprintVersion}`);
  }
  if (row.note_fingerprint !== fingerprintOrderNote(row.note)) {
    throw new Error("order note fingerprint does not match its note");
  }
  const returnUrlFingerprintVersion = toSafeInteger(
    row.return_url_fingerprint_version,
    "order return URL fingerprint version",
  );
  if (returnUrlFingerprintVersion !== ORDER_RETURN_URL_FINGERPRINT_VERSION) {
    throw new Error(`unsupported order return URL fingerprint version ${returnUrlFingerprintVersion}`);
  }
  if (row.return_url_fingerprint !== fingerprintOrderReturnUrl(row.return_url)) {
    throw new Error("order return URL fingerprint does not match its return URL");
  }
  const order: PaymentOrder = {
    orderId: row.order_id,
    apiClientId: row.api_client_id,
    alipayAccountId: row.alipay_account_id,
    providerAccountKey: row.provider_account_key,
    merchantOrderNo: row.merchant_order_no,
    idempotencyKeyDigest: row.idempotency_key_digest,
    idempotencyKeyDigestVersion: IDEMPOTENCY_KEY_DIGEST_VERSION,
    requestFingerprint: row.request_fingerprint,
    requestFingerprintVersion: fingerprintVersion,
    requestedAmountCents: toSafeInteger(row.requested_amount_cents, "requested amount"),
    payableAmountCents: toSafeInteger(row.payable_amount_cents, "payable amount"),
    origin: row.order_origin,
    allocationOffsetMaximumCents: toSafeInteger(
      row.allocation_offset_max_cents,
      "allocation offset maximum",
    ),
    amountReuseCooldownSeconds: toSafeInteger(row.amount_reuse_cooldown_seconds, "amount reuse cooldown"),
    receivedAmountCents: nullableSafeInteger(row.received_amount_cents, "received amount"),
    currency: row.currency,
    productName: row.product_name,
    note: row.note,
    noteFingerprint: row.note_fingerprint,
    returnUrl: row.return_url,
    returnUrlFingerprint: row.return_url_fingerprint,
    collectionProfileId: row.collection_profile_id,
    collectionCodeFixedAmountCents: nullableSafeInteger(
      row.collection_code_fixed_amount_cents,
      "collection code fixed amount",
    ),
    checkoutStatus: row.checkout_status,
    paymentStatus: row.payment_status,
    refundStatus: row.refund_status,
    paymentBasis: row.payment_basis,
    eligibleFrom: toSafeInteger(row.eligible_from, "eligible time"),
    createdAt: toSafeInteger(row.created_at, "created time"),
    expiresAt: toSafeInteger(row.expires_at, "expiry time"),
    closedAt: nullableSafeInteger(row.closed_at, "checkout end time"),
    updatedAt: toSafeInteger(row.updated_at, "updated time"),
    version: toSafeInteger(row.order_version, "order version"),
  };
  return {
    order,
    checkout: {
      checkoutId: row.checkout_id,
      orderId: row.order_id,
      tokenDigest: row.token_digest,
      tokenKeyVersion: toSafeInteger(row.token_key_version, "checkout token key version"),
      terminalObservationMilliseconds: toSafeInteger(
        row.terminal_observation_milliseconds,
        "checkout terminal observation interval",
      ),
    },
    collectionProfile: {
      profileId: row.collection_profile_id,
      alipayAccountId: row.alipay_account_id,
      version: toSafeInteger(row.profile_version, "collection profile version"),
      providerAccountKey: row.provider_account_key,
      codePayload: row.code_payload,
      payloadFingerprint: row.payload_fingerprint,
      profileFingerprint: row.profile_fingerprint,
      evidencePolicy: row.evidence_policy,
      createdAt: toSafeInteger(row.profile_created_at, "collection profile creation time"),
    },
    webhookTarget: mapWebhookTarget(row),
  };
}

function mapStoredAdminOrder(
  aggregate: Omit<StoredOrderAggregate, "checkoutToken">,
): StoredAdminOrder {
  return Object.freeze({
    order: aggregate.order,
    webhookTarget: aggregate.webhookTarget,
  });
}

function mapStoredAdminOrderDetail(
  connection: DatabaseSync,
  aggregate: Omit<StoredOrderAggregate, "checkoutToken">,
  now: number,
): StoredAdminOrderDetail {
  return {
    ...mapStoredAdminOrder(aggregate),
    checkoutAvailable: checkoutAvailable(aggregate, now),
    events: readAdminOrderEvents(connection, aggregate.order.orderId),
  };
}

type AdminOrderEventRow = {
  readonly event_id: string;
  readonly sequence: bigint | number;
  readonly event_type: AdminOrderEventProjection["eventType"];
  readonly occurred_at: bigint | number;
  readonly details_json: string;
};

function readAdminOrderEvents(
  connection: DatabaseSync,
  orderId: string,
): readonly AdminOrderEventProjection[] {
  const rows = connection
    .prepare(
      `SELECT event_id, sequence, event_type, occurred_at, details_json
         FROM order_events
        WHERE order_id = ?
        ORDER BY sequence`,
    )
    .all(orderId) as unknown as AdminOrderEventRow[];
  return Object.freeze(rows.map((row) => Object.freeze({
    eventId: row.event_id,
    sequence: toSafeInteger(row.sequence, "administrator order event sequence"),
    eventType: row.event_type,
    occurredAt: toSafeInteger(row.occurred_at, "administrator order event time"),
    detailsJson: row.details_json,
  })));
}

function mapWebhookTarget(row: AggregateRow): StoredWebhookTarget | null {
  const values = [
    row.target_id,
    row.target_format,
    row.target_url,
    row.target_allowed_origin,
    row.target_url_fingerprint,
    row.target_request_fingerprint,
    row.target_request_fingerprint_version,
    row.target_created_at,
  ];
  if (values.every((value) => value === null)) {
    if (row.webhook_target_request_fingerprint !== null) {
      throw new Error("webhook target commitment has no target");
    }
    return null;
  }
  if (row.webhook_target_request_fingerprint === null) {
    throw new Error("webhook target has no order commitment");
  }
  if (values.some((value) => value === null)) {
    throw new Error("webhook target projection is incomplete");
  }
  const prepared = prepareWebhookTarget(
    row.target_url as string,
    row.target_allowed_origin as string,
    row.target_format as WebhookTargetFormat,
  );
  if (
    row.target_format !== prepared.format ||
    row.target_url_fingerprint !== prepared.urlFingerprint ||
    row.target_request_fingerprint !== prepared.requestFingerprint ||
    row.webhook_target_request_fingerprint !== prepared.requestFingerprint ||
    toSafeInteger(
      row.target_request_fingerprint_version as bigint | number,
      "webhook target fingerprint version",
    ) !== prepared.requestFingerprintVersion
  ) {
    throw new Error("webhook target fingerprints do not match its URL");
  }
  return {
    targetId: row.target_id as string,
    orderId: row.order_id,
    apiClientId: row.api_client_id,
    format: prepared.format,
    targetUrl: prepared.url,
    allowedOrigin: prepared.allowedOrigin,
    urlFingerprint: prepared.urlFingerprint,
    requestFingerprint: prepared.requestFingerprint,
    requestFingerprintVersion: prepared.requestFingerprintVersion,
    createdAt: toSafeInteger(row.target_created_at as bigint | number, "webhook target time"),
  };
}

function sameWebhookTarget(
  stored: StoredWebhookTarget | null,
  requested: PreparedWebhookTarget | null,
): boolean {
  if (!stored || !requested) return stored === null && requested === null;
  return stored.format === requested.format &&
    stored.targetUrl === requested.url &&
    stored.allowedOrigin === requested.allowedOrigin &&
    stored.urlFingerprint === requested.urlFingerprint &&
    stored.requestFingerprint === requested.requestFingerprint &&
    stored.requestFingerprintVersion === requested.requestFingerprintVersion;
}

function expectedWebhookTargetFormat(epay: EpayOrderCreation | undefined): WebhookTargetFormat {
  if (!epay) return "NATIVE_JSON_V2";
  return epay.protocol === "epay_v1" ? "EPAY_V1" : "EPAY_V2";
}

function sameWebhookTargetRequest(
  stored: StoredWebhookTarget | null,
  requested: PreparedWebhookTarget | null,
  rejected: CreateStoredOrderInput["webhookTargetRejection"],
  expectedFormat: WebhookTargetFormat,
): boolean {
  if (!rejected) return sameWebhookTarget(stored, requested);
  if (!stored || requested) return false;
  const format = rejected.format ?? expectedFormat;
  if (stored.format !== format) return false;
  try {
    return sameWebhookTarget(
      stored,
      prepareWebhookTarget(rejected.url, stored.allowedOrigin, format),
    );
  } catch {
    return false;
  }
}

function sameReturnUrlRequest(
  stored: string | null,
  requested: string | null,
  rejected: CreateStoredOrderInput["returnUrlRejection"],
): boolean {
  if (!rejected) return stored === requested;
  if (stored === null) return false;
  try {
    return new URL(rejected.url).toString() === stored;
  } catch {
    return false;
  }
}

function sameEpayRequest(connection: DatabaseSync, orderId: string, input: EpayOrderCreation | undefined): boolean {
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'epay_orders'").get()) {
    return input === undefined;
  }
  const existing = readEpayOrder(connection, orderId);
  if (!existing || !input) return !existing && !input;
  return existing.siteId === input.siteId && existing.protocol === input.protocol &&
    existing.requestFingerprint === input.requestFingerprint && existing.param === input.param &&
    existing.returnUrl === input.returnUrl;
}

function validateWebhookTargetInput(input: CreateStoredOrderInput): void {
  const requestedUrl = input.request.notify_url ?? null;
  const target = input.webhookTarget ?? null;
  const rejected = input.webhookTargetRejection;
  if (target && rejected) {
    throw new RangeError("order webhook target input is ambiguous");
  }
  if (requestedUrl === null) {
    if (target || rejected) throw new RangeError("order webhook target has no request URL");
    return;
  }
  if (rejected) {
    if (rejected.url !== requestedUrl) {
      throw new RangeError("rejected order webhook target does not match the request");
    }
    if (rejected.format !== undefined && rejected.format !== expectedWebhookTargetFormat(input.epay)) {
      throw new RangeError("rejected order webhook target format does not match the request");
    }
    return;
  }
  if (!target) throw new RangeError("order webhook target is missing");
  const prepared = prepareWebhookTarget(requestedUrl, target.allowedOrigin, target.format);
  if (
    target.format !== prepared.format ||
    target.url !== prepared.url ||
    target.allowedOrigin !== prepared.allowedOrigin ||
    target.urlFingerprint !== prepared.urlFingerprint ||
    target.requestFingerprint !== prepared.requestFingerprint ||
    target.requestFingerprintVersion !== prepared.requestFingerprintVersion
  ) {
    throw new RangeError("order webhook target does not match the request");
  }
}

function validateReturnUrlInput(input: CreateStoredOrderInput): void {
  const requestedUrl = input.request.return_url ?? null;
  const returnUrl = input.returnUrl ?? null;
  const rejected = input.returnUrlRejection;
  if (returnUrl !== null && rejected) {
    throw new RangeError("order return URL input is ambiguous");
  }
  if (requestedUrl === null) {
    if (returnUrl !== null || rejected) {
      throw new RangeError("order return URL has no request URL");
    }
    return;
  }
  if (rejected) {
    if (rejected.url !== requestedUrl) {
      throw new RangeError("rejected order return URL does not match the request");
    }
    return;
  }
  if (returnUrl === null) {
    throw new RangeError("order return URL is missing");
  }
  try {
    if (new URL(requestedUrl).toString() !== returnUrl) {
      throw new RangeError("order return URL does not match the request");
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new RangeError("order return URL is invalid", { cause: error });
  }
}

function withCheckoutToken(
  connection: DatabaseSync,
  aggregate: Omit<StoredOrderAggregate, "checkoutToken">,
): StoredOrderAggregate {
  const checkoutToken = deriveCheckoutToken(
    readCheckoutTokenKey(connection, aggregate.checkout.tokenKeyVersion),
    aggregate.checkout.checkoutId,
  );
  if (digestCheckoutToken(checkoutToken) !== aggregate.checkout.tokenDigest) {
    throw new Error("checkout token key does not match the persisted token digest");
  }
  return {
    ...aggregate,
    checkoutToken,
  };
}

interface CheckoutTokenKey {
  readonly version: number;
  readonly material: Buffer;
  readonly activatedAt: number;
}

function readCheckoutTokenKey(connection: DatabaseSync, version: number): Buffer {
  const row = connection
    .prepare("SELECT key_material FROM checkout_token_keys WHERE key_version = ?")
    .get(version) as { key_material: Uint8Array } | undefined;
  if (!row || !(row.key_material instanceof Uint8Array) || row.key_material.byteLength !== 32) {
    throw new Error(`checkout token key version ${version} is missing or invalid`);
  }
  return Buffer.from(row.key_material);
}

function readOrRotateActiveCheckoutTokenKey(
  connection: DatabaseSync,
  now: number,
  rotationMilliseconds: number,
): CheckoutTokenKey {
  const row = connection
    .prepare(
      `SELECT key_version, key_material, activated_at
         FROM checkout_token_keys
        WHERE retired_at IS NULL`,
    )
    .get() as
      | {
          key_version: bigint | number;
          key_material: Uint8Array;
          activated_at: bigint | number;
        }
      | undefined;
  if (!row || !(row.key_material instanceof Uint8Array) || row.key_material.byteLength !== 32) {
    throw new Error("active checkout token key is missing or invalid");
  }

  const current: CheckoutTokenKey = {
    version: toSafeInteger(row.key_version, "checkout token key version"),
    material: Buffer.from(row.key_material),
    activatedAt: toSafeInteger(row.activated_at, "checkout token key activation time"),
  };
  if (now - current.activatedAt < rotationMilliseconds) return current;

  const nextVersion = current.version + 1;
  if (!Number.isSafeInteger(nextVersion)) {
    throw new Error("checkout token key version is outside the safe integer range");
  }
  const retired = connection
    .prepare(
      `UPDATE checkout_token_keys
          SET retired_at = ?
        WHERE key_version = ? AND retired_at IS NULL`,
    )
    .run(now, current.version);
  assertChangedOnce(retired.changes, "checkout token key retirement");

  const material = randomBytes(32);
  const inserted = connection
    .prepare(
      `INSERT INTO checkout_token_keys(
         key_version, key_material, activated_at, retired_at
       ) VALUES (?, ?, ?, NULL)`,
    )
    .run(nextVersion, material, now);
  assertChangedOnce(inserted.changes, "checkout token key rotation");
  return { version: nextVersion, material, activatedAt: now };
}

function checkoutAvailable(
  aggregate: Omit<StoredOrderAggregate, "checkoutToken">,
  now: number,
): boolean {
  // A read-only link lookup may precede the expiration sweep.
  return aggregate.order.checkoutStatus === "OPEN"
    ? now - aggregate.order.expiresAt < aggregate.checkout.terminalObservationMilliseconds
    : isTerminalCheckoutObservable(aggregate, now);
}

function isTerminalCheckoutObservable(
  aggregate: Omit<StoredOrderAggregate, "checkoutToken">,
  now: number,
): boolean {
  const closedAt = aggregate.order.closedAt;
  if (closedAt === null) {
    throw new Error("terminal checkout is missing its close time");
  }
  const terminalAt = aggregate.order.checkoutStatus === "EXPIRED"
    ? aggregate.order.expiresAt
    : closedAt;
  return now - terminalAt < aggregate.checkout.terminalObservationMilliseconds;
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
}

function readActiveCollectionProfile(connection: DatabaseSync): CollectionProfile | undefined {
  const row = connection
    .prepare(
      `SELECT profile.profile_id, ${hasAccountColumn(connection) ? "profile.alipay_account_id" : "'default' AS alipay_account_id"}, profile.version,
              COALESCE(link.provider_account_key, profile.provider_account_key)
                AS provider_account_key,
              profile.code_payload, profile.payload_fingerprint,
              profile.profile_fingerprint, profile.evidence_policy, profile.created_at
         FROM active_collection_profile AS active
         JOIN collection_profiles AS profile ON profile.profile_id = active.profile_id
         LEFT JOIN collection_profile_provider_accounts AS link
           ON link.profile_id = profile.profile_id
        WHERE active.singleton_key = 1`,
    )
    .get() as CollectionProfileRow | undefined;
  return row ? mapCollectionProfile(row) : undefined;
}

function readCollectionProfileByFingerprint(
  connection: DatabaseSync,
  fingerprint: string,
): CollectionProfile | undefined {
  const row = connection
    .prepare(
      `SELECT profile.profile_id, ${hasAccountColumn(connection) ? "profile.alipay_account_id" : "'default' AS alipay_account_id"}, profile.version,
              COALESCE(link.provider_account_key, profile.provider_account_key)
                AS provider_account_key,
              profile.code_payload, profile.payload_fingerprint,
              profile.profile_fingerprint, profile.evidence_policy, profile.created_at
         FROM collection_profiles AS profile
         LEFT JOIN collection_profile_provider_accounts AS link
           ON link.profile_id = profile.profile_id
        WHERE profile.profile_fingerprint = ?`,
    )
    .get(fingerprint) as CollectionProfileRow | undefined;
  return row ? mapCollectionProfile(row) : undefined;
}

function readCollectionProfileById(
  connection: DatabaseSync,
  profileId: string,
): CollectionProfile | undefined {
  const row = connection
    .prepare(
      `SELECT profile.profile_id, ${hasAccountColumn(connection) ? "profile.alipay_account_id" : "'default' AS alipay_account_id"}, profile.version,
              COALESCE(link.provider_account_key, profile.provider_account_key)
                AS provider_account_key,
              profile.code_payload, profile.payload_fingerprint,
              profile.profile_fingerprint, profile.evidence_policy, profile.created_at
         FROM collection_profiles AS profile
         LEFT JOIN collection_profile_provider_accounts AS link
           ON link.profile_id = profile.profile_id
        WHERE profile.profile_id = ?`,
    )
    .get(profileId) as CollectionProfileRow | undefined;
  return row ? mapCollectionProfile(row) : undefined;
}

interface CollectionProfileRow {
  readonly profile_id: string;
  readonly alipay_account_id: string;
  readonly version: bigint | number;
  readonly provider_account_key: string;
  readonly code_payload: string;
  readonly payload_fingerprint: string;
  readonly profile_fingerprint: string;
  readonly evidence_policy: "UNIQUE_AMOUNT_AUTO";
  readonly created_at: bigint | number;
}

function mapCollectionProfile(row: CollectionProfileRow): CollectionProfile {
  const expected = fingerprintCollectionCodeProfile(row.code_payload, row.provider_account_key);
  if (
    row.payload_fingerprint !== expected.payloadFingerprint ||
    row.profile_fingerprint !== expected.profileFingerprint
  ) {
    throw new Error("collection profile fingerprints do not match its code payload");
  }
  return {
    profileId: row.profile_id,
    alipayAccountId: row.alipay_account_id,
    version: toSafeInteger(row.version, "collection profile version"),
    providerAccountKey: row.provider_account_key,
    codePayload: row.code_payload,
    payloadFingerprint: row.payload_fingerprint,
    profileFingerprint: row.profile_fingerprint,
    evidencePolicy: row.evidence_policy,
    createdAt: toSafeInteger(row.created_at, "collection profile creation time"),
  };
}

function linkCollectionProfileProvider(
  connection: DatabaseSync,
  profileId: string,
  providerAccountKey: string,
  linkedAt: number,
): void {
  const binding = connection.prepare(
    `SELECT 1 AS present
       FROM provider_account_bindings
      WHERE provider_account_key = ?`,
  ).get(providerAccountKey);
  if (!binding) {
    if (providerAccountKey === "primary") return;
    throw new Error("collection profile provider account must be bound first");
  }
  const inserted = connection.prepare(
    `INSERT INTO collection_profile_provider_accounts(
       profile_id, provider_account_key, linked_at
     ) VALUES (?, ?, ?)`,
  ).run(profileId, providerAccountKey, linkedAt);
  assertChangedOnce(inserted.changes, "collection profile provider link insert");
}

function readOrderClock(connection: DatabaseSync): number {
  const row = connection
    .prepare("SELECT last_now_ms FROM order_clock WHERE singleton_key = 1")
    .get() as { last_now_ms: bigint | number } | undefined;
  if (!row) throw new Error("order clock is not initialized");
  return toSafeInteger(row.last_now_ms, "logical order time");
}

function assertChangedOnce(changes: bigint | number, action: string): void {
  if (Number(changes) !== 1) throw new Error(`${action} changed ${String(changes)} rows`);
}

function nullableSafeInteger(value: bigint | number | null, label: string): number | null {
  return value === null ? null : toSafeInteger(value, label);
}

function validateAdminOrderPageInput(
  filters: AdminOrderFilters,
  cursor: AdminOrderCursor | null,
  limit: number,
): void {
  if (
    filters.checkoutStatus !== null &&
    !["OPEN", "EXPIRED", "CLOSED"].includes(filters.checkoutStatus)
  ) {
    throw new RangeError("administrator checkout status filter is invalid");
  }
  if (
    filters.paymentStatus !== null &&
    !["UNPAID", "CONFIRMED", "DISPUTED"].includes(filters.paymentStatus)
  ) {
    throw new RangeError("administrator payment status filter is invalid");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError("administrator order page limit is invalid");
  }
  if (
    cursor !== null &&
    (!Number.isSafeInteger(cursor.createdAt) ||
      cursor.createdAt < 0 ||
      !ORDER_ID_PATTERN.test(cursor.orderId))
  ) {
    throw new RangeError("administrator order cursor is invalid");
  }
}

function toSafeInteger(value: bigint | number, label: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${label} is outside the safe integer range`);
  return number;
}
