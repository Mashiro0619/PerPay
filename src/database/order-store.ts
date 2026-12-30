import { normalizeSiteClientIds } from "../sites/model.ts";
import { assertSiteOrder } from "../sites/admin-scope.ts";
import { amountCandidates, MAX_OFFSET_CENTS, type AmountOffsetMode } from "../shared/amount-allocation.ts";
import { withinCodePointLimit } from "../shared/text.ts";
import { findArchivedOrderForRequest, legacyOrderDigests } from "./archived-keys.ts";
import { insertEpayOrder, readEpayOrder } from "../epay/store.ts";
import type { EpayOrderCreation } from "../epay/order.ts";
import { assertSiteCanCreate, SiteError } from "../sites/store.ts";
import { normalizeListQuery, ORDER_SORT_FIELDS, type ListQuery, type OrderSort } from "../shared/list-query.ts";
import { assertChangedOnce, readByKey, statementFor } from "./statement.ts";
import { orderSelection } from "./order-selection.ts";
import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { AdminOperationError, adminOperationIdSchema } from "./admin-operation-store.ts";
import {
  advanceOrderTime,
  OrderClockError,
  orderClockForDatabase,
  storedOrderTime,
  type OrderTimeSource,
} from "./order-clock.ts";

import {
  CREATE_ORDER_REQUEST_FINGERPRINT_VERSION,
  DEFAULT_AMOUNT_REUSE_COOLDOWN_SECONDS,
  MIN_AMOUNT_REUSE_COOLDOWN_SECONDS,
  MAX_AMOUNT_REUSE_COOLDOWN_SECONDS,
  IDEMPOTENCY_KEY_DIGEST_VERSION,
  MAX_ORDER_CLOCK_AHEAD_MILLISECONDS,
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
import { auditOrderSnapshot, currentAuditContext } from "../audit/context.ts";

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

type OrderSnapshot = Omit<StoredOrderAggregate, "checkoutToken">;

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
      .refine((s) => withinCodePointLimit(s, 500), "操作理由最多 500 个字符")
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

// Only fixed schema names enter SQL. Every column requires a fresh bound value for each order.
function orderInsert<Column extends string>(table: string, action: string, columns: readonly Column[]) {
  const params = columns.map(column => `$${column}`).join(", ");
  const insert = statementFor(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${params})`);
  return (db: DatabaseSync, row: Record<Column, SQLInputValue>) => {
    assertChangedOnce(insert(db).run(row).changes, action);
  };
}

const insertPaymentOrder = orderInsert("payment_orders", "payment order insert", [
  "order_id", "api_client_id", "alipay_account_id", "merchant_order_no", "idempotency_key_digest",
  "idempotency_key_digest_version", "request_fingerprint", "request_fingerprint_version",
  "webhook_target_request_fingerprint", "requested_amount_cents", "payable_amount_cents",
  "allocation_offset_max_cents", "amount_reuse_cooldown_seconds", "received_amount_cents", "currency",
  "product_name", "note", "note_fingerprint", "note_fingerprint_version", "return_url",
  "return_url_fingerprint", "return_url_fingerprint_version", "collection_profile_id", "checkout_status",
  "payment_status", "refund_status", "payment_basis", "eligible_from", "created_at", "expires_at",
  "closed_at", "updated_at", "version", "order_origin", "allocation_mode", "allocation_prefer_original",
  "metadata_json",
]);

const insertWebhookTarget = orderInsert("webhook_targets", "webhook target insert", [
  "target_id", "order_id", "api_client_id", "target_format", "target_url", "allowed_origin",
  "url_fingerprint", "request_fingerprint", "request_fingerprint_version", "created_at",
]);

const insertCheckout = orderInsert("checkout_sessions", "checkout session insert", [
  "checkout_id", "order_id", "token_digest", "token_key_version", "terminal_observation_milliseconds",
]);

const insertAmountSlot = orderInsert("amount_slots", "amount slot insert", [
  "slot_id", "order_id", "alipay_account_id", "collection_profile_id", "payable_amount_cents",
  "generation", "occupied_from", "released_at", "release_reason",
]);

export class OrderStore {
  readonly #database: DatabaseOwner;
  readonly #checkoutKeyRotationMilliseconds: number;
  readonly #checkoutTerminalObservationMilliseconds: number;
  readonly #clock: OrderTimeSource;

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
    this.#checkoutKeyRotationMilliseconds = checkoutKeyRotationMilliseconds;
    this.#checkoutTerminalObservationMilliseconds = checkoutTerminalObservationMilliseconds;
    this.#clock = orderClockForDatabase(database, physicalClock);
  }

  // Normal callers supply the source, so only the store derives its fingerprints.
  syncCollectionCode(codePayload: string, providerAccountKey: string, accountId?: string): SyncCollectionProfileResult {
    return this.#syncProfile({
      codePayload,
      providerAccountKey,
      ...fingerprintCollectionCodeProfile(codePayload, providerAccountKey),
      ...(accountId === undefined ? {} : { alipayAccountId: accountId, activate: false }),
    });
  }

  syncCollectionProfile(input: SyncCollectionProfileInput): SyncCollectionProfileResult {
    const expected = fingerprintCollectionCodeProfile(input.codePayload, input.providerAccountKey ?? "primary");
    if (input.payloadFingerprint !== expected.payloadFingerprint || input.profileFingerprint !== expected.profileFingerprint) {
      throw new Error("collection profile input fingerprints are invalid");
    }
    return this.#syncProfile(input);
  }

  #syncProfile(input: SyncCollectionProfileInput): SyncCollectionProfileResult {
    const provider = input.providerAccountKey ?? "primary";
    const resolve = (db: DatabaseSync, now: number, writable: boolean): SyncCollectionProfileResult | null => {
      const active = readActiveProfile(db);
      const current = active?.profileFingerprint === input.profileFingerprint;
      const activate = !current && input.activate !== false;
      if (activate && !writable) return null;

      const existing = current ? active : profileByFingerprint(db, input.profileFingerprint);
      if (!existing && !writable) return null;
      const profile = existing ?? insertCollectionProfile(db, input, provider, now);
      if (profile.providerAccountKey !== provider) {
        throw new Error("collection profile belongs to another provider account generation");
      }
      if (input.alipayAccountId !== undefined && profile.alipayAccountId !== input.alipayAccountId) {
        throw new Error("collection profile belongs to another Alipay account");
      }

      const activatedAt = activate ? Math.max(now, active?.createdAt ?? 0) : now;
      const previousProfileId = current || activate ? active?.profileId ?? null : null;
      if (activate) activateProfile(db, profile.profileId, previousProfileId, activatedAt);
      return { profile, changed: activate || !existing, created: !existing, previousProfileId, activatedAt };
    };

    // Another request can install or activate the profile before we get the lock.
    return this.#database.read(db => resolve(db, this.#peekLogicalNow(db), false))
      ?? this.#database.write(db => resolve(db, this.#logicalNow(db), true)!);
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
      const origin = input.epay ? "EPAY" : input.adminTest ? "ADMIN_TEST" : "NATIVE";
      const fingerprintVersion = input.epay ? 1 : CREATE_ORDER_REQUEST_FINGERPRINT_VERSION;

      const { apiClientId, idempotencyKeyDigest } = input;
      let idempotent = readAggregateByIdempotencyDigest(connection, apiClientId, idempotencyKeyDigest);
      const legacyDigests = idempotent
        ? []
        : legacyOrderDigests(connection, apiClientId, input.request.idempotency_key);
      for (const digest of legacyDigests) {
        idempotent = readAggregateByIdempotencyDigest(connection, apiClientId, digest);
        if (idempotent) break;
      }
      if (idempotent) {
        if (checkoutDue(idempotent.order, now)) {
          const { orderId } = idempotent.order;
          finishCheckout(connection, idempotent.order, now, "expiry");
          idempotent = readAggregateById(connection, apiClientId, orderId);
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

      const archivedOrder = findArchivedOrderForRequest(
        connection,
        apiClientId,
        idempotencyKeyDigest,
        input.request.merchant_order_no,
        legacyDigests,
      );
      if (archivedOrder) return { kind: "archived_order", ...archivedOrder };

      if (input.siteRevision !== undefined) {
        assertSiteCanCreate(connection, input.apiClientId, now, input.siteRevision);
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

      const profiles = readOrderProfiles(connection, input.collectionProfileIds);
      if (!profiles.length || !profiles.every(profile => profile !== null)) {
        throw new Error("collection profile is not initialized");
      }
      const mode = input.amountOffsetMode ?? "INCREASE";
      const amounts = amountCandidates(input.request.amount_cents, mode, input.amountOffsetMaximumCents,
        input.allowZeroAmountOffset === true);
      if (!amounts.length) return { kind: "no_eligible_amount" };
      const allocation = allocateAmountSlot(connection, profiles, amounts, now);
      if (allocation.kind === "amount_slots_exhausted") return allocation;
      const { profile } = allocation;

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
      insertPaymentOrder(connection, {
        order_id: orderId,
        api_client_id: input.apiClientId,
        alipay_account_id: profile.alipayAccountId,
        merchant_order_no: input.request.merchant_order_no,
        idempotency_key_digest: input.idempotencyKeyDigest,
        idempotency_key_digest_version: IDEMPOTENCY_KEY_DIGEST_VERSION,
        request_fingerprint: input.requestFingerprint,
        request_fingerprint_version: fingerprintVersion,
        webhook_target_request_fingerprint: input.webhookTarget?.requestFingerprint ?? null,
        requested_amount_cents: input.request.amount_cents,
        payable_amount_cents: allocation.payableAmountCents,
        allocation_offset_max_cents: input.amountOffsetMaximumCents,
        amount_reuse_cooldown_seconds: amountReuseCooldownSeconds,
        received_amount_cents: null,
        currency: "CNY",
        product_name: input.request.product_name,
        note: input.request.note ?? null,
        note_fingerprint: fingerprintOrderNote(input.request.note ?? null),
        note_fingerprint_version: ORDER_NOTE_FINGERPRINT_VERSION,
        return_url: input.returnUrl ?? null,
        return_url_fingerprint: fingerprintOrderReturnUrl(input.returnUrl ?? null),
        return_url_fingerprint_version: ORDER_RETURN_URL_FINGERPRINT_VERSION,
        collection_profile_id: profile.profileId,
        checkout_status: "OPEN",
        payment_status: "UNPAID",
        refund_status: "NONE",
        payment_basis: "NONE",
        eligible_from: now,
        created_at: now,
        expires_at: expiresAt,
        closed_at: null,
        updated_at: now,
        version: 1,
        order_origin: origin,
        allocation_mode: mode,
        allocation_prefer_original: input.allowZeroAmountOffset ? 1 : 0,
        metadata_json: JSON.stringify(input.request.metadata ?? {}),
      });

      if (input.epay) insertEpayOrder(connection, { ...input.epay, orderId, createdAt: now });

      if (input.webhookTarget) {
        insertWebhookTarget(connection, {
          target_id: randomUUID(),
          order_id: orderId,
          api_client_id: input.apiClientId,
          target_format: input.webhookTarget.format,
          target_url: input.webhookTarget.url,
          allowed_origin: input.webhookTarget.allowedOrigin,
          url_fingerprint: input.webhookTarget.urlFingerprint,
          request_fingerprint: input.webhookTarget.requestFingerprint,
          request_fingerprint_version: input.webhookTarget.requestFingerprintVersion,
          created_at: now,
        });
      }

      insertCheckout(connection, {
        checkout_id: checkoutId,
        order_id: orderId,
        token_digest: tokenDigest,
        token_key_version: key.version,
        terminal_observation_milliseconds: checkoutTerminalObservationMilliseconds,
      });

      insertAmountSlot(connection, {
        slot_id: slotId,
        order_id: orderId,
        alipay_account_id: profile.alipayAccountId,
        collection_profile_id: profile.profileId,
        payable_amount_cents: allocation.payableAmountCents,
        generation: allocation.generation,
        occupied_from: now,
        released_at: null,
        release_reason: null,
      });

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
    return this.#currentOrder(
      (connection) => readAggregateById(connection, apiClientId, orderId),
      withCheckoutToken,
    );
  }

  orderByMerchantOrderNumber(
    apiClientId: string,
    merchantOrderNo: string,
  ): StoredOrderAggregate | undefined {
    return this.#currentOrder(
      (connection) => readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo),
      withCheckoutToken,
    );
  }

  ordersById(apiClientId: string, ids: readonly string[]): StoredOrderAggregate[] {
    if (ids.length === 0) return [];
    const requested = JSON.stringify(ids);
    // Projection runs only on the final snapshot, after any required expiry transaction.
    const keys = new Map<number, Uint8Array>();
    return this.#currentOrders(connection => {
      const rows = selectOrdersById(connection).all(requested, apiClientId) as unknown as AggregateRow[];
      if (rows.length !== ids.length || rows.some((row, index) => row.order_id !== ids[index])) return [];
      return rows.map((row) => decodeOrder(row));
    }, (connection, snapshot) => {
      const version = snapshot.checkout.tokenKeyVersion;
      let key = keys.get(version);
      if (!key) {
        key = readCheckoutTokenKey(connection, version);
        keys.set(version, key);
      }
      return withVerifiedToken(snapshot, key);
    });
  }

  #currentOrder<T extends StoredOrderAggregate | StoredAdminOrderDetail>(
    lookup: (connection: DatabaseSync) => OrderSnapshot | undefined,
    project: (connection: DatabaseSync, snapshot: OrderSnapshot, now: number) => T,
  ): T | undefined {
    return this.#currentOrders(connection => {
      const snapshot = lookup(connection);
      return snapshot ? [snapshot] : [];
    }, project)[0];
  }

  #currentOrders<T>(
    lookup: (connection: DatabaseSync) => OrderSnapshot[],
    project: (connection: DatabaseSync, snapshot: OrderSnapshot, now: number) => T,
  ): T[] {
    const current = this.#database.read(connection => {
      const now = this.#peekLogicalNow(connection);
      const rows = lookup(connection);
      if (rows.some(row => checkoutDue(row.order, now))) return null;
      return rows.map(row => project(connection, row, now));
    });
    if (current !== null) return current;

    // Recheck ownership and deadlines under the write lock. Expire only the
    // requested orders and commit their individual events together.
    return this.#database.write(connection => {
      const now = this.#logicalNow(connection);
      const rows = lookup(connection);
      // A requested page can contain the same key more than once.
      const due = new Map<string, PaymentOrder>();
      for (const { order } of rows) if (checkoutDue(order, now)) due.set(order.orderId, order);
      for (const order of due.values()) finishCheckout(connection, order, now, "expiry");
      const updated = due.size ? lookup(connection) : rows;
      if (updated.length !== rows.length) throw new Error("expired order aggregate cannot be read");
      return updated.map(row => project(connection, row, now));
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

    function readPage(connection: DatabaseSync, now: number, canExpire: boolean) {
      const { standard, where, parameters: values, orderBy } = orderSelection(query, clientIds, filters, cursor);
      let select: string;
      let parameters = values;
      if (standard && filters.checkoutStatus === "EXPIRED") {
        // SQLite merges two ordered index scans. Both branches share the page
        // boundary and the limit applies to their combined result.
        const source = filters.paymentStatus === null ? ADMIN_ORDER_CHECKOUT_SELECT : ADMIN_ORDER_CHECKOUT_PAYMENT_SELECT;
        const branch = source + " WHERE " + (where.length ? where.join(" AND ") + " AND " : "");
        select = `${branch}orders.checkout_status = 'EXPIRED'
          UNION ALL
          ${branch}orders.checkout_status = 'OPEN' AND orders.expires_at <= ?`;
        parameters = [...values, ...values, now];
      } else {
        if (filters.checkoutStatus === "EXPIRED") {
          where.push("(orders.checkout_status = 'EXPIRED' OR (orders.checkout_status = 'OPEN' AND orders.expires_at <= ?))");
          values.push(now);
        } else if (filters.checkoutStatus === "OPEN") {
          where.push("orders.checkout_status = 'OPEN' AND orders.expires_at > ?");
          values.push(now);
        } else if (filters.checkoutStatus === "CLOSED") {
          where.push("orders.checkout_status = 'CLOSED'");
        }
        select = ADMIN_ORDER_SELECT + (where.length ? " WHERE " + where.join(" AND ") : "");
      }

      const statement = connection.prepare(`${select} ORDER BY ${orderBy} LIMIT ?`);
      const readRows = () => statement.all(...parameters, limit + 1) as unknown as AdminOrderRow[];
      let rows = readRows();
      if (canExpire) {
        const due = rows.filter(row => row.checkout_status === "OPEN" && toSafeInteger(row.expires_at, "order expiry") <= now);
        for (const row of due) {
          finishCheckout(connection, {
            orderId: row.order_id, apiClientId: row.api_client_id, version: row.order_version,
          }, now, "expiry");
        }
        if (due.length) rows = readRows();
      }
      return buildStoredAdminOrderPage(rows, limit, standard ? undefined : query);
    }

    const fast = this.#database.read((connection) => {
      const now = this.#peekLogicalNow(connection);
      const overdue = connection
        .prepare("SELECT 1 FROM payment_orders WHERE checkout_status = 'OPEN' AND expires_at <= ? LIMIT 1")
        .get(now);
      if (overdue) return null;
      return readPage(connection, now, false);
    });
    if (fast !== null) return fast;
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      expireDueOrders(connection, now, EXPIRY_SWEEP_LIMIT);
      return readPage(connection, now, true);
    });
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
    return this.#currentOrder(
      (connection) => readAggregateByAdminId(connection, orderId),
      mapStoredAdminOrderDetail,
    );
  }

  adminOrderByMerchantOrderNumber(
    apiClientId: string,
    merchantOrderNo: string,
  ): StoredAdminOrderDetail | undefined {
    return this.#currentOrder(
      (connection) => readAggregateByMerchantOrderNumber(connection, apiClientId, merchantOrderNo),
      mapStoredAdminOrderDetail,
    );
  }

  closeOrder(apiClientId: string, identifier: string, byMerchantNo = false, nativeOnly = false): StoredOrderAggregate | undefined {
    return this.#database.write((connection) => {
      const now = this.#logicalNow(connection);
      let aggregate = byMerchantNo
        ? readAggregateByMerchantOrderNumber(connection, apiClientId, identifier)
        : readAggregateById(connection, apiClientId, identifier);
      if (!aggregate || (nativeOnly && aggregate.order.origin !== "NATIVE")) return undefined;
      const { order } = aggregate;
      const due = checkoutDue(order, now);
      if (order.checkoutStatus !== "OPEN") return withCheckoutToken(connection, aggregate);
      // The native API returns a paid order unchanged, even at its deadline.
      if (order.paymentStatus !== "UNPAID" && (nativeOnly || !due)) return withCheckoutToken(connection, aggregate);
      finishCheckout(connection, order, now, due ? "expiry" : "api");
      aggregate = readAggregateById(connection, apiClientId, order.orderId);
      if (!aggregate) throw new Error(due ? "expired order aggregate cannot be read" : "closed order aggregate cannot be read");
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
      finishCheckout(connection, aggregate.order, now, {
        actorId: input.actorId,
        requestId: input.requestId,
        remoteAddressHash: input.remoteAddressHash,
        operationId: validated.operation_id,
        reason: normalizedReason,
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
      const physicalNow = this.#clock.read(connection);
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
      if (checkoutDue(aggregate.order, now)) {
        finishCheckout(connection, aggregate.order, now, "expiry");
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
    const physicalNow = this.#clock.read(connection);
    assertOrderClockIsUsable(logicalNow, physicalNow);
    return Math.max(logicalNow, physicalNow);
  }

  #logicalNow(connection: DatabaseSync): number {
    const physicalNow = this.#clock.read(connection);
    const now = advanceOrderTime(connection, physicalNow);
    if (now !== undefined) return toSafeInteger(now, "logical order time");
    assertOrderClockIsUsable(readOrderClock(connection), physicalNow);
    throw new Error("order clock is not initialized");
  }
}

function assertOrderClockIsUsable(logicalNow: number, physicalNow: number): void {
  if (logicalNow - physicalNow > MAX_ORDER_CLOCK_AHEAD_MILLISECONDS) {
    throw new OrderClockError();
  }
}

const openAmountSlot = statementFor(`
  SELECT order_id AS orderId, api_client_id AS apiClientId, version, expires_at, amount_reuse_cooldown_seconds
    FROM payment_orders
   WHERE alipay_account_id = ? AND payable_amount_cents = ? AND checkout_status = 'OPEN'
`);
const latestAmountSlot = statementFor(`
  SELECT slot.generation, slot.released_at, orders.checkout_status,
         orders.closed_at, orders.expires_at, orders.amount_reuse_cooldown_seconds
    FROM amount_slots AS slot
    JOIN payment_orders AS orders ON orders.order_id = slot.order_id
   WHERE slot.alipay_account_id = ? AND slot.payable_amount_cents = ?
   ORDER BY slot.generation DESC LIMIT 1
`);

// Only skip proven blockers. A gap, overdue checkout or unsafe timestamp
// needs an ordered read, including any expiry events and the slot re-read.
const busyAmounts = statementFor(`
  SELECT MIN(CASE WHEN o.order_id IS NULL THEN a.key END) AS gap,
         MIN(o.expires_at + 1000 * o.amount_reuse_cooldown_seconds) AS available_at
    FROM json_each(?) AS a
    LEFT JOIN payment_orders AS o
      ON o.alipay_account_id = ? AND o.payable_amount_cents = a.value
     AND o.checkout_status = 'OPEN' AND o.expires_at > ?
     AND o.amount_reuse_cooldown_seconds >= 0
     AND o.expires_at + 1000 * o.amount_reuse_cooldown_seconds <= ${Number.MAX_SAFE_INTEGER}
`);

// Once cooling starts blocking the search, include the latest generation
// when there is no open order. Validate it inside SELECT, never filter it
// out and accidentally use an older generation.
const heldAmounts = statementFor(`
  WITH input(amounts, account, stamp) AS (VALUES (?, ?, ?)),
  holds AS MATERIALIZED (
    SELECT a.key AS idx, input.stamp,
           CASE WHEN o.order_id IS NULL THEN (
             SELECT CASE WHEN s.generation BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
                          AND s.released_at >= 0 AND p.checkout_status <> 'OPEN'
                          AND p.closed_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
                          AND p.expires_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
                          AND p.amount_reuse_cooldown_seconds >= 0
                         THEN MAX(s.released_at,
                           CASE WHEN p.checkout_status = 'EXPIRED' THEN p.expires_at ELSE p.closed_at END
                           + 1000 * p.amount_reuse_cooldown_seconds)
                    END
               FROM amount_slots AS s JOIN payment_orders AS p ON p.order_id = s.order_id
              WHERE s.alipay_account_id = input.account AND s.payable_amount_cents = a.value
              ORDER BY s.generation DESC LIMIT 1
           ) WHEN o.expires_at > input.stamp AND o.amount_reuse_cooldown_seconds >= 0
              AND o.version BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
             THEN o.expires_at + 1000 * o.amount_reuse_cooldown_seconds END AS available_at
      FROM input CROSS JOIN json_each(input.amounts) AS a
      LEFT JOIN payment_orders AS o
        ON o.alipay_account_id = input.account AND o.payable_amount_cents = a.value AND o.checkout_status = 'OPEN'
  )
  SELECT MIN(idx) FILTER (WHERE available_at IS NULL OR available_at <= stamp
                             OR available_at > ${Number.MAX_SAFE_INTEGER}) AS gap,
         MIN(available_at) FILTER (WHERE available_at > stamp
                                    AND available_at <= ${Number.MAX_SAFE_INTEGER}) AS available_at
    FROM holds
`);

function allocateAmountSlot(
  connection: DatabaseSync,
  profiles: readonly CollectionProfile[],
  amounts: readonly number[],
  now: number,
): { kind: "allocated"; profile: CollectionProfile; payableAmountCents: number; generation: number }
  | Extract<CreateStoredOrderResult, { kind: "amount_slots_exhausted" }> {
  let earliest = Infinity;
  const findOpen = openAmountSlot(connection);
  const findLatest = latestAmountSlot(connection);
  for (const profile of profiles) {
    const { alipayAccountId } = profile;
    let probe = busyAmounts;
    let batch = 8;
    for (let index = 0; index < amounts.length;) {
      if (index === batch && index + 8 <= amounts.length) {
        batch *= 2;
        const rest = amounts.slice(index, batch);
        const { gap, available_at } = probe(connection).get(JSON.stringify(rest), alipayAccountId, now)!;
        // The minimum only matters if every amount is exhausted.
        if (available_at !== null) earliest = Math.min(earliest, Number(available_at));
        if (gap === null) {
          index += rest.length;
          continue;
        }
        index += Number(gap);
      }
      const payableAmountCents = amounts[index++]!;
      const open = findOpen.get(alipayAccountId, payableAmountCents) as CheckoutVersion & {
        expires_at: bigint | number;
        amount_reuse_cooldown_seconds: bigint | number;
      } | undefined;
      if (open) {
        const expiresAt = toSafeInteger(open.expires_at, "order expiry");
        if (expiresAt > now) {
          earliest = Math.min(earliest, amountReuseAvailableAt(expiresAt, open.amount_reuse_cooldown_seconds));
          continue;
        }
        finishCheckout(connection, open, now, "expiry");
      }

      const latest = findLatest.get(alipayAccountId, payableAmountCents) as AmountSlot | undefined;
      if (!latest) {
        return { kind: "allocated", profile, payableAmountCents, generation: 1 };
      }
      const availableAt = releasedSlotAvailableAt(latest);
      if (availableAt > now) {
        probe = heldAmounts;
        earliest = Math.min(earliest, availableAt);
        continue;
      }
      const generation = toSafeInteger(latest.generation, "amount slot generation") + 1;
      if (!Number.isSafeInteger(generation)) {
        throw new Error("amount slot generation is outside the safe integer range");
      }
      return { kind: "allocated", profile, payableAmountCents, generation };
    }
  }
  if (!Number.isFinite(earliest) || earliest <= now) {
    throw new Error("exhausted amount slots have no future release time");
  }
  return {
    kind: "amount_slots_exhausted",
    retryAfterSeconds: Math.max(1, Math.ceil((earliest - now) / 1_000)),
  };
}

interface AmountSlot {
  generation: bigint | number;
  released_at: bigint | number | null;
  checkout_status: CheckoutStatus;
  closed_at: bigint | number | null;
  expires_at: bigint | number;
  amount_reuse_cooldown_seconds: bigint | number;
}

function releasedSlotAvailableAt(latest: AmountSlot): number {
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
  return Math.max(
    toSafeInteger(latest.released_at, "amount slot release time"),
    amountReuseAvailableAt(endedAt, latest.amount_reuse_cooldown_seconds),
  );
}

function amountReuseAvailableAt(endedAt: number, cooldown: bigint | number): number {
  const seconds = toSafeInteger(cooldown, "amount reuse cooldown");
  return toSafeInteger(endedAt + seconds * 1_000, "amount reuse time");
}

const dueOrders = statementFor(`
  SELECT order_id AS orderId, api_client_id AS apiClientId, version, expires_at FROM payment_orders
   WHERE checkout_status = 'OPEN' AND expires_at <= ?
   ORDER BY expires_at, order_id LIMIT ?
`);

function expireDueOrders(connection: DatabaseSync, now: number, limit: number): void {
  const rows = dueOrders(connection).all(now, limit) as Array<CheckoutVersion & { expires_at: bigint | number }>;
  for (const row of rows) {
    toSafeInteger(row.expires_at, "order expiry");
    finishCheckout(connection, row, now, "expiry");
  }
}

function checkoutDue(order: PaymentOrder, now: number): boolean {
  return order.checkoutStatus === "OPEN" && order.expiresAt <= now;
}

type CheckoutVersion = {
  readonly orderId: string;
  readonly apiClientId: string;
  readonly version: bigint | number;
};

type AdminClosure = Pick<AdminCloseOrderInput, "actorId" | "requestId" | "remoteAddressHash" | "operationId"> & {
  readonly reason: string | null;
};

const endCheckout = statementFor(`
  UPDATE payment_orders
     SET checkout_status = $status, closed_at = $now, updated_at = $now, version = version + 1
   WHERE order_id = $order AND api_client_id = $site AND version = $version AND checkout_status = 'OPEN'
     AND (($status = 'EXPIRED' AND expires_at <= $now)
       OR ($status = 'CLOSED' AND expires_at > $now AND payment_status = 'UNPAID'))
`);

// The caller has checked authorization and replay. Bind the transition to
// the version just read, and use the same cause in both event histories.
function finishCheckout(
  connection: DatabaseSync,
  order: CheckoutVersion,
  now: number,
  cause: "expiry" | "api" | AdminClosure,
): void {
  const admin = typeof cause === "object" ? cause : undefined;
  const expired = cause === "expiry";
  const version = toSafeInteger(order.version, "order version");
  const result = endCheckout(connection).run({
    $status: expired ? "EXPIRED" : "CLOSED", $now: now,
    $order: order.orderId, $site: order.apiClientId, $version: version,
  });
  assertChangedOnce(result.changes, expired ? "checkout expiry" : admin ? "administrator checkout close" : "checkout close");
  insertOrderEvent(connection, {
    orderId: order.orderId,
    sequence: version + 1,
    type: expired ? "CHECKOUT_EXPIRED" : "CHECKOUT_CLOSED",
    occurredAt: now,
    details: admin ? {
      reason: "admin_request",
      actor_id: admin.actorId,
      ...(admin.reason !== null ? { admin_reason: admin.reason } : {}),
      operation_id: admin.operationId,
    } : { reason: expired ? "ttl_elapsed" : "api_request" },
    audit: admin,
  });
}

const addOrderEvent = statementFor(`
  INSERT INTO order_events(
    event_id, order_id, sequence, event_type, occurred_at, details_json, details_fingerprint
  ) VALUES (?, ?, ?, ?, ?, ?, ?)
`);

function insertOrderEvent(
  connection: DatabaseSync,
  input: {
    readonly orderId: string;
    readonly sequence: number;
    readonly type: "CREATED" | "CHECKOUT_CLOSED" | "CHECKOUT_EXPIRED";
    readonly occurredAt: number;
    readonly details: Readonly<Record<string, unknown>>;
    readonly audit?: AdminClosure | undefined;
  },
): void {
  const detailsJson = JSON.stringify(input.details);
  const result = addOrderEvent(connection).run(
    randomUUID(),
    input.orderId,
    input.sequence,
    input.type,
    input.occurredAt,
    detailsJson,
    orderEventDetailsFingerprint(detailsJson),
  );
  assertChangedOnce(result.changes, "order event insert");
  const order = auditOrderSnapshot(connection, input.orderId);
  if (!order) throw new Error("order audit snapshot is missing");
  const scope = currentAuditContext();
  const automatic = input.type === "CHECKOUT_EXPIRED";
  appendAuditEvent(connection, {
    occurredAt: input.occurredAt,
    actorType: input.audit ? "ADMIN" : automatic ? "SYSTEM" : scope?.actorType ?? "SYSTEM",
    actorId: input.audit?.actorId ?? (automatic ? undefined : scope?.actorId ?? undefined),
    requestId: input.audit?.requestId,
    remoteAddressHash: input.audit?.remoteAddressHash,
    action: input.type === "CREATED" ? "orders.created" : input.type === "CHECKOUT_CLOSED" ? "orders.checkout_closed" : "orders.checkout_expired",
    outcome: "SUCCESS", subjectType: "order", subjectId: input.orderId,
    context: {
      ...order.context,
      ...(automatic ? { sourceAddress: null, userAgent: null } : {}),
    },
    details: {
      order_id: input.orderId,
      order_version: input.sequence,
      ...order.details,
      ...(input.audit
        ? {
            operation_id: input.audit.operationId,
            ...(input.audit.reason !== null ? { reason: input.audit.reason } : {}),
          }
        : {}),
    },
  });
}

type AdminOrderRow = {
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
  token_key_version: bigint | number;
  terminal_observation_milliseconds: bigint | number;
  profile_version: bigint | number;
  provider_account_key: string;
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

type AggregateRow = AdminOrderRow & {
  checkout_id: string;
  token_digest: string;
  code_payload: string;
  payload_fingerprint: string;
  profile_fingerprint: string;
  evidence_policy: "UNIQUE_AMOUNT_AUTO";
};

// Keep the joins and integrity checks on every path. Only a full order needs
// the checkout credentials and the actual collection code.
const CHECKOUT_COLUMNS = `
    checkout.checkout_id,
    checkout.token_digest,
    profile.code_payload,
    profile.payload_fingerprint,
    profile.profile_fingerprint,
    profile.evidence_policy,`;

function orderSelect(view: "page" | "full", index?: string) {
  return `
  SELECT
    orders.order_id,${view === "full" ? CHECKOUT_COLUMNS : ""}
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
    checkout.token_key_version,
    checkout.terminal_observation_milliseconds,
    profile.version AS profile_version,
    COALESCE(profile_provider.provider_account_key, profile.provider_account_key)
      AS provider_account_key,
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
  FROM payment_orders AS orders${index ? " INDEXED BY " + index : ""}
  JOIN checkout_sessions AS checkout ON checkout.order_id = orders.order_id
  JOIN collection_profiles AS profile ON profile.profile_id = orders.collection_profile_id
  LEFT JOIN collection_profile_provider_accounts AS profile_provider
    ON profile_provider.profile_id = profile.profile_id
  LEFT JOIN webhook_targets AS target ON target.order_id = orders.order_id
`;
}

const AGGREGATE_SELECT = orderSelect("full");
const ADMIN_ORDER_SELECT = orderSelect("page");
const ADMIN_ORDER_CHECKOUT_SELECT = orderSelect("page", "payment_orders_checkout_created_idx");
const ADMIN_ORDER_CHECKOUT_PAYMENT_SELECT = orderSelect("page", "payment_orders_checkout_payment_created_idx");

function buildStoredAdminOrderPage(
  rows: readonly AdminOrderRow[],
  limit: number,
  query?: ListQuery<OrderSort>,
): StoredAdminOrderPage {
  const selected = rows.slice(0, limit);
  const last = selected.at(-1);
  return Object.freeze({
    orders: Object.freeze(selected.map((row) => decodeOrder(row))),
    nextCursor: rows.length > limit && last
      ? Object.freeze({
          createdAt: toSafeInteger(last.created_at, "administrator order cursor time"),
          orderId: last.order_id,
          ...(query ? { position: { value: last[query.sortBy] === null ? null : toSafeInteger(last[query.sortBy]!, "order sort value"), keys: [last.order_id] } } : {}),
        })
      : null,
  });
}

function orderLookup<Keys extends [string] | [string, string]>(where: string) {
  const select = statementFor(`${AGGREGATE_SELECT} WHERE ${where}`);
  return (connection: DatabaseSync, ...keys: Keys): OrderSnapshot | undefined => {
    const row = select(connection).get(...keys) as AggregateRow | undefined;
    return row ? decodeOrder(row) : undefined;
  };
}

const readAggregateById = orderLookup<[siteId: string, orderId: string]>(
  "orders.api_client_id = ? AND orders.order_id = ?",
);
const readAggregateByMerchantOrderNumber = orderLookup<[siteId: string, merchantOrderNo: string]>(
  "orders.api_client_id = ? AND orders.merchant_order_no = ?",
);
const readAggregateByIdempotencyDigest = orderLookup<[siteId: string, digest: string]>(
  "orders.api_client_id = ? AND orders.idempotency_key_digest = ?",
);
const readAggregateByAdminId = orderLookup<[orderId: string]>("orders.order_id = ?");
const readAggregateByTokenDigest = orderLookup<[digest: string]>("checkout.token_digest = ?");

// Drive indexed lookups from the bounded page in its original order.
const selectOrdersById = statementFor(`
  SELECT found.* FROM json_each(?) AS requested
  CROSS JOIN (${AGGREGATE_SELECT}) AS found
  WHERE found.order_id = requested.value AND found.api_client_id = ?
  ORDER BY requested.key
`);

function checkedVersion<T extends number>(raw: bigint | number, label: string, current: T, legacy?: T): T {
  const version = toSafeInteger(raw, `${label} version`);
  if (version === current) return current;
  if (version === legacy) return legacy;
  throw new Error(`unsupported ${label} version ${version}`);
}

function decodeOrder(row: AggregateRow): OrderSnapshot;
function decodeOrder(row: AdminOrderRow): StoredAdminOrder;
function decodeOrder(row: AdminOrderRow | AggregateRow): StoredAdminOrder | OrderSnapshot {
  checkedVersion(row.idempotency_key_digest_version, "idempotency key digest", IDEMPOTENCY_KEY_DIGEST_VERSION);
  const fingerprintVersion = checkedVersion(
    row.request_fingerprint_version, "request fingerprint", CREATE_ORDER_REQUEST_FINGERPRINT_VERSION, 1,
  );
  checkedVersion(row.note_fingerprint_version, "order note fingerprint", ORDER_NOTE_FINGERPRINT_VERSION);
  if (row.note_fingerprint !== fingerprintOrderNote(row.note)) {
    throw new Error("order note fingerprint does not match its note");
  }
  checkedVersion(row.return_url_fingerprint_version, "order return URL fingerprint", ORDER_RETURN_URL_FINGERPRINT_VERSION);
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
  const tokenKeyVersion = toSafeInteger(row.token_key_version, "checkout token key version");
  const terminalObservationMilliseconds = toSafeInteger(
    row.terminal_observation_milliseconds,
    "checkout terminal observation interval",
  );
  const profileVersion = toSafeInteger(row.profile_version, "collection profile version");
  const profileCreatedAt = toSafeInteger(row.profile_created_at, "collection profile creation time");
  const webhookTarget = mapWebhookTarget(row);
  if (!("checkout_id" in row)) return Object.freeze({ order, webhookTarget });

  return {
    order,
    checkout: {
      checkoutId: row.checkout_id,
      orderId: row.order_id,
      tokenDigest: row.token_digest,
      tokenKeyVersion,
      terminalObservationMilliseconds,
    },
    collectionProfile: {
      profileId: row.collection_profile_id,
      alipayAccountId: row.alipay_account_id,
      version: profileVersion,
      providerAccountKey: row.provider_account_key,
      codePayload: row.code_payload,
      payloadFingerprint: row.payload_fingerprint,
      profileFingerprint: row.profile_fingerprint,
      evidencePolicy: row.evidence_policy,
      createdAt: profileCreatedAt,
    },
    webhookTarget,
  };
}

function mapStoredAdminOrderDetail(
  connection: DatabaseSync,
  aggregate: OrderSnapshot,
  now: number,
): StoredAdminOrderDetail {
  return {
    order: aggregate.order,
    webhookTarget: aggregate.webhookTarget,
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

function mapWebhookTarget(row: AdminOrderRow): StoredWebhookTarget | null {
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
  aggregate: OrderSnapshot,
): StoredOrderAggregate {
  return withVerifiedToken(aggregate, readCheckoutTokenKey(connection, aggregate.checkout.tokenKeyVersion));
}

function withVerifiedToken(aggregate: OrderSnapshot, key: Uint8Array): StoredOrderAggregate {
  const checkoutToken = deriveCheckoutToken(key, aggregate.checkout.checkoutId);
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

const checkoutKeyByVersion = statementFor("SELECT key_material FROM checkout_token_keys WHERE key_version = ?");

function readCheckoutTokenKey(connection: DatabaseSync, version: number): Uint8Array {
  const row = checkoutKeyByVersion(connection).get(version) as { key_material: Uint8Array } | undefined;
  if (!row || !(row.key_material instanceof Uint8Array) || row.key_material.byteLength !== 32) {
    throw new Error(`checkout token key version ${version} is missing or invalid`);
  }
  return row.key_material;
}

const activeCheckoutKey = statementFor(`
  SELECT key_version, key_material, activated_at FROM checkout_token_keys WHERE retired_at IS NULL
`);

function readOrRotateActiveCheckoutTokenKey(
  connection: DatabaseSync,
  now: number,
  rotationMilliseconds: number,
): CheckoutTokenKey {
  const row = activeCheckoutKey(connection).get() as {
    key_version: bigint | number;
    key_material: Uint8Array;
    activated_at: bigint | number;
  } | undefined;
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
  aggregate: OrderSnapshot,
  now: number,
): boolean {
  // A read-only link lookup may precede the expiration sweep.
  return aggregate.order.checkoutStatus === "OPEN"
    ? now - aggregate.order.expiresAt < aggregate.checkout.terminalObservationMilliseconds
    : isTerminalCheckoutObservable(aggregate, now);
}

function isTerminalCheckoutObservable(
  aggregate: OrderSnapshot,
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

const PROFILE_FIELDS = `
  profile.profile_id, profile.alipay_account_id, profile.version,
  COALESCE(link.provider_account_key, profile.provider_account_key) AS provider_account_key,
  profile.code_payload, profile.payload_fingerprint,
  profile.profile_fingerprint, profile.evidence_policy, profile.created_at`;
const PROFILE_PROVIDER = "LEFT JOIN collection_profile_provider_accounts AS link ON link.profile_id = profile.profile_id";
const PROFILE_SELECT = `SELECT ${PROFILE_FIELDS} FROM collection_profiles AS profile ${PROFILE_PROVIDER}`;

const profileById = readByKey(`${PROFILE_SELECT} WHERE profile.profile_id = ?`, mapCollectionProfile);
const profileByFingerprint = readByKey(
  `${PROFILE_SELECT} WHERE profile.profile_fingerprint = ?`, mapCollectionProfile,
);
const activeProfile = statementFor(`${PROFILE_SELECT}
  JOIN active_collection_profile AS active ON active.profile_id = profile.profile_id
  WHERE active.singleton_key = 1`);

// Preserve draw order and missing candidates. Every existing row must pass its
// fingerprint checks before any amount slot is allocated, even on fallback.
const profilesInOrder = statementFor(`
  SELECT ${PROFILE_FIELDS}
    FROM json_each(?) AS candidate
    LEFT JOIN collection_profiles AS profile ON profile.profile_id = candidate.value
    ${PROFILE_PROVIDER}
   ORDER BY candidate.key
`);

function readOrderProfiles(connection: DatabaseSync, ids?: readonly string[]) {
  if (ids === undefined) return [readActiveProfile(connection)];
  if (ids.length < 2) return ids.map(id => profileById(connection, id));
  const rows = profilesInOrder(connection).all(JSON.stringify(ids)) as (CollectionProfileRow | { profile_id: null })[];
  if (rows.length !== ids.length) throw new Error("collection profile list is inconsistent");
  return rows.map((row, index) => row.profile_id === ids[index] ? mapCollectionProfile(row) : null);
}

function readActiveProfile(connection: DatabaseSync) {
  const row = activeProfile(connection).get();
  return row ? mapCollectionProfile(row as unknown as CollectionProfileRow) : null;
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

const nextProfileVersion = statementFor("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM collection_profiles");
const addProfile = statementFor(`
  INSERT INTO collection_profiles(
    profile_id, alipay_account_id, version, provider_account_key, code_payload,
    payload_fingerprint, profile_fingerprint, evidence_policy, created_at
  ) VALUES (?, ?, ?, 'primary', ?, ?, ?, 'UNIQUE_AMOUNT_AUTO', ?)
`);

function insertCollectionProfile(db: DatabaseSync, input: SyncCollectionProfileInput, provider: string, now: number) {
  const row = nextProfileVersion(db).get() as { version: bigint | number };
  const version = toSafeInteger(row.version, "collection profile version");
  const id = randomUUID();
  const inserted = addProfile(db).run(
    id, input.alipayAccountId ?? "default", version, input.codePayload,
    input.payloadFingerprint, input.profileFingerprint, now,
  );
  assertChangedOnce(inserted.changes, "collection profile insert");
  linkCollectionProfileProvider(db, id, provider, now);
  const profile = profileById(db, id);
  if (!profile) throw new Error("inserted collection profile cannot be read");
  return profile;
}

const setActiveProfile = statementFor(`
  UPDATE active_collection_profile SET profile_id = ?, activated_at = ? WHERE singleton_key = 1
`);
const initialProfile = statementFor(`
  INSERT INTO active_collection_profile(singleton_key, profile_id, activated_at) VALUES (1, ?, ?)
`);
const nextActivation = statementFor("SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM collection_profile_activations");
const recordActivation = statementFor(`
  INSERT INTO collection_profile_activations(
    activation_id, sequence, profile_id, previous_profile_id, activated_at, reason
  ) VALUES (?, ?, ?, ?, ?, 'CONFIG_SYNC')
`);

function activateProfile(db: DatabaseSync, id: string, previous: string | null, now: number) {
  const statement = previous === null ? initialProfile : setActiveProfile;
  const result = statement(db).run(id, now);
  assertChangedOnce(result.changes, previous === null ? "initial collection profile activation" : "collection profile activation");
  const row = nextActivation(db).get() as { sequence: bigint | number };
  const sequence = toSafeInteger(row.sequence, "profile activation sequence");
  const history = recordActivation(db).run(randomUUID(), sequence, id, previous, now);
  assertChangedOnce(history.changes, "collection profile activation history insert");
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
  const now = storedOrderTime(connection);
  if (now === undefined) throw new Error("order clock is not initialized");
  return toSafeInteger(now, "logical order time");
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
