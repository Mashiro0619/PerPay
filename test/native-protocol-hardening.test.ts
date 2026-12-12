import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  brotliCompressSync,
  deflateSync,
  gzipSync,
  zstdCompressSync,
} from "node:zlib";

import { createApp } from "../src/http/app.ts";
import { adminWorkItemSummary } from "../src/http/admin-work-items.ts";
import { PublicCheckoutRateLimiter } from "../src/http/public-checkout-rate-limit.ts";
import { OrderStore } from "../src/database/order-store.ts";
import {
  isValidWebhookDnsHostname,
  runWithDeadline,
} from "../src/infrastructure/network/public-address.ts";
import {
  assessWebhookAck,
  parseRetryAfterMilliseconds,
  webhookBodyFingerprint,
  webhookSignature,
} from "../src/notifications/model.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { WebhookScheduler } from "../src/notifications/scheduler.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import { WebhookStore, WebhookStoreError } from "../src/notifications/store.ts";
import {
  NodeWebhookTransport,
  WebhookTransportError,
} from "../src/notifications/transport.ts";
import { signApiRequest } from "../src/security/api-signature.ts";
import { createConfiguredHttpServices, HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

class FakeClientRequest extends EventEmitter {
  write(): boolean {
    return true;
  }
  end(): this {
    return this;
  }
  destroy(): this {
    return this;
  }
}

class FakeIncomingResponse extends EventEmitter {
  readonly headersDistinct: Record<string, string[]>;
  readonly statusCode: number;
  readonly socket: { readonly remoteAddress: string };
  complete = false;
  destroyCount = 0;

  constructor(
    headersDistinct: Record<string, string[]>,
    statusCode: number,
    remoteAddress = "8.8.8.8",
  ) {
    super();
    this.headersDistinct = headersDistinct;
    this.statusCode = statusCode;
    this.socket = { remoteAddress };
  }

  destroy(): this {
    this.destroyCount += 1;
    return this;
  }
}

function makeSignedHeaders(
  secret: string,
  clientId: string,
  method: string,
  target: string,
  body: Buffer,
  nowMs = Date.now(),
): Record<string, string> {
  const signed = signApiRequest({
    secret: Buffer.from(secret, "base64url"),
    method,
    target,
    body,
    clientId,
    timestamp: String(Math.floor(nowMs / 1000)),
    nonce: randomBytes(32).toString("base64url"),
  });
  return {
    "x-perpay-signature-version": signed.version,
    "x-perpay-client-id": signed.clientId,
    "x-perpay-timestamp": signed.timestamp,
    "x-perpay-nonce": signed.nonce,
    "x-perpay-signature": signed.signature,
  };
}

describe("1.2.0 native protocol hardening", () => {
  it("never triggers unhandledRejection when runWithDeadline expires immediately and cancels operation", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
      let rejectPending!: (error: Error) => void;
      const pending = new Promise<string>((_resolve, reject) => {
        rejectPending = reject;
      });
      await assert.rejects(
        runWithDeadline(
          pending,
          1_000,
          undefined,
          {
            now: () => 1_000,
            scheduleTimeout: setTimeout,
            cancelTimeout: clearTimeout,
          },
          {
            onTimeout: () => new Error("timed out"),
            onAbort: () => new Error("aborted"),
            cancelOperation: () => {
              queueMicrotask(() => rejectPending(new Error("ECANCELLED")));
            },
          },
        ),
        /timed out/,
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });

  it("rejects single-label webhook hostnames and empty webhook signing secrets", () => {
    assert.equal(isValidWebhookDnsHostname("localhost"), false);
    assert.equal(isValidWebhookDnsHostname("intranet"), false);
    assert.equal(isValidWebhookDnsHostname("hooks.example.test"), true);

    assert.throws(
      () =>
        webhookSignature({
          secret: "",
          keyId: randomUUID(),
          timestamp: 1_700_000_000_000,
          deliveryId: randomUUID(),
          eventId: randomUUID(),
          attemptNumber: 1,
          body: Buffer.from("{}", "utf8"),
        }),
      /webhook signing secret is invalid/,
    );
  });

  it("accepts RFC 9110 quoted charset and bounded gzip/deflate/br/zstd ACKs, while rejecting zip bombs & chained encodings", () => {
    const eventId = randomUUID();
    const deliveryId = randomUUID();
    const validAck = Buffer.from(
      JSON.stringify({
        schema: "perpay:webhook-ack:v1",
        ack: true,
        event_id: eventId,
        delivery_id: deliveryId,
      }),
      "utf8",
    );

    // RFC 9110 quoted charset and trailing semicolon
    for (const contentType of [
      'application/json; charset="utf-8"',
      'application/json; charset = "UTF-8";',
      "application/json;",
    ]) {
      assert.deepEqual(
        assessWebhookAck({
          status: 200,
          contentType,
          contentEncoding: null,
          body: validAck,
          eventId,
          deliveryId,
        }),
        { acknowledged: true, code: "acknowledged" },
        contentType,
      );
    }

    // Compressed ACKs: gzip, deflate, br, zstd
    for (const [encoding, compressed] of [
      ["gzip", gzipSync(validAck)],
      ["x-gzip", gzipSync(validAck)],
      ["deflate", deflateSync(validAck)],
      ["br", brotliCompressSync(validAck)],
      ["zstd", zstdCompressSync(validAck)],
    ] as const) {
      assert.deepEqual(
        assessWebhookAck({
          status: 200,
          contentType: "application/json; charset=utf-8",
          contentEncoding: encoding,
          body: compressed,
          eventId,
          deliveryId,
        }),
        { acknowledged: true, code: "acknowledged" },
        encoding,
      );
    }

    // Chained encodings and zip bomb exceeding 16 KiB decompressed
    assert.deepEqual(
      assessWebhookAck({
        status: 200,
        contentType: "application/json",
        contentEncoding: "gzip, br",
        body: gzipSync(validAck),
        eventId,
        deliveryId,
      }),
      { acknowledged: false, code: "ack_content_encoding_invalid" },
    );
    const bomb = gzipSync(Buffer.alloc(32 * 1024, 0x20));
    assert.deepEqual(
      assessWebhookAck({
        status: 200,
        contentType: "application/json",
        contentEncoding: "gzip",
        body: bomb,
        eventId,
        deliveryId,
      }),
      { acknowledged: false, code: "ack_content_encoding_invalid" },
    );

    // Retry-After parsing, strict RFC 9110 HTTP-date validation, and clamping
    const now = 1_750_000_000_000;
    assert.equal(parseRetryAfterMilliseconds("45", now, 60_000), 45_000);
    assert.equal(parseRetryAfterMilliseconds("0", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("00000000000000000000", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("0000000000000005", now, 60_000), 5_000);
    assert.equal(parseRetryAfterMilliseconds("999999999", now, 60_000), 60_000);
    assert.equal(parseRetryAfterMilliseconds("9".repeat(309), now, 60_000), 60_000);
    assert.equal(parseRetryAfterMilliseconds("-2030", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("2030.5", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("+2030", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("retry in 2030", now, 60_000), null);
    assert.equal(
      parseRetryAfterMilliseconds(new Date(now + 12_000).toUTCString(), now, 60_000),
      12_000,
    );
    // RFC 9110 asctime() MUST be parsed as GMT regardless of local host timezone
    assert.equal(
      parseRetryAfterMilliseconds(
        "Sun Nov  6 08:49:37 2030",
        Date.UTC(2030, 10, 6, 8, 49, 0),
        60_000,
      ),
      37_000,
    );
    // RFC 9110 obsolete RFC 850 2-digit year uses rolling 50-year window relative to `now`
    assert.equal(
      parseRetryAfterMilliseconds(
        "Saturday, 01-Jan-50 00:00:30 GMT",
        Date.UTC(2025, 0, 1, 0, 0, 0),
        60_000,
      ),
      60_000,
    );
    assert.equal(
      parseRetryAfterMilliseconds(
        "Sunday, 06-Nov-94 08:49:37 GMT",
        Date.UTC(2025, 0, 1, 0, 0, 0),
        60_000,
      ),
      null,
    );
    assert.equal(
      parseRetryAfterMilliseconds(
        "Wednesday, 01-Jan-10 00:00:30 GMT",
        Date.UTC(2090, 0, 1, 0, 0, 0),
        60_000,
      ),
      60_000,
    );
    // Calendar and time rollover must be rejected strictly; valid leap days accepted
    assert.equal(parseRetryAfterMilliseconds("Mon, 31 Feb 2030 00:00:00 GMT", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("Mon, 29 Feb 2030 00:00:00 GMT", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("Mon, 00 Jan 2030 00:00:00 GMT", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("Mon, 15 Jan 2030 24:00:00 GMT", now, 60_000), null);
    assert.equal(parseRetryAfterMilliseconds("Mon, 15 Jan 2030 00:00:99 GMT", now, 60_000), null);
    assert.equal(
      parseRetryAfterMilliseconds(
        "Tue, 29 Feb 2028 00:00:30 GMT",
        Date.UTC(2028, 1, 29, 0, 0, 0),
        60_000,
      ),
      30_000,
    );
  });

  it("rejects out-of-range HTTP statuses, preserves >16 KiB non-200 error pages for retry, and fails fast on premature close", async () => {
    const makeTransport = (onIncoming: (onResponse: (res: IncomingMessage) => void) => void) =>
      new NodeWebhookTransport("https://hooks.example.test", {
        startHostnameResolution: () => ({
          result: Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
          cancel: () => undefined,
        }),
        request: (_options, onResponse) => {
          const client = new FakeClientRequest();
          queueMicrotask(() => onIncoming(onResponse));
          return client as unknown as ClientRequest;
        },
      });

    // 1. Out-of-range HTTP status 999 -> retryable response_status_invalid (never crashes DB CHECK)
    const waf999 = makeTransport((onResponse) => {
      const response = new FakeIncomingResponse({ "content-type": ["text/html"] }, 999);
      onResponse(response as unknown as IncomingMessage);
      response.complete = true;
      response.emit("end");
    });
    await assert.rejects(
      waf999.post({
        targetUrl: "https://hooks.example.test/webhook",
        body: Buffer.from("{}", "utf8"),
        headers: {},
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "response_status_invalid" &&
        error.retryable === true,
    );

    // 2. Oversized 502 error page (>16 KiB) with duplicate headers + Retry-After -> resolves cleanly with status 502
    const big502 = makeTransport((onResponse) => {
      const response = new FakeIncomingResponse(
        {
          "content-type": ["text/html", "text/plain"],
          "retry-after": ["25"],
        },
        502,
      );
      onResponse(response as unknown as IncomingMessage);
      response.emit("data", Buffer.alloc(24 * 1024, 0x41));
    });
    const res502 = await big502.post({
      targetUrl: "https://hooks.example.test/webhook",
      body: Buffer.from("{}", "utf8"),
      headers: {},
      timeoutMilliseconds: 5_000,
    });
    assert.equal(res502.status, 502);
    assert.equal(res502.body.byteLength, 16 * 1024);
    assert.equal(res502.retryAfter, "25");

    // 2b. EasyPay GET 201 is an ACK candidate, so >16 KiB overflow and duplicate headers MUST still be rejected
    const bigEpay201 = makeTransport((onResponse) => {
      const response = new FakeIncomingResponse({ "content-type": ["text/plain"] }, 201);
      onResponse(response as unknown as IncomingMessage);
      response.emit("data", Buffer.concat([Buffer.from("success", "utf8"), Buffer.alloc(20 * 1024, 0x20)]));
    });
    await assert.rejects(
      bigEpay201.get({
        targetUrl: "https://hooks.example.test/notify",
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "response_body_too_large" &&
        error.retryable === false,
    );
    const dupHeaderEpay201 = makeTransport((onResponse) => {
      const response = new FakeIncomingResponse(
        { "content-encoding": ["gzip", "br"] },
        201,
      );
      onResponse(response as unknown as IncomingMessage);
    });
    await assert.rejects(
      dupHeaderEpay201.get({
        targetUrl: "https://hooks.example.test/notify",
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "response_headers_invalid" &&
        error.retryable === false,
    );

    // 3. Premature close without end/complete -> immediate retryable transport_network
    const premature = makeTransport((onResponse) => {
      const response = new FakeIncomingResponse({ "content-type": ["application/json"] }, 200);
      onResponse(response as unknown as IncomingMessage);
      response.emit("data", Buffer.from('{"ack":', "utf8"));
      response.emit("close");
    });
    await assert.rejects(
      premature.post({
        targetUrl: "https://hooks.example.test/webhook",
        body: Buffer.from("{}", "utf8"),
        headers: {},
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "transport_network" &&
        error.retryable === true,
    );

    // 4. OpenSSL read/EOF ERR_SSL_* errors stay transport_network (not tls_verification_failed),
    // while explicit ERR_SSL_CERTIFICATE_VERIFY_FAILED is classified as tls_verification_failed.
    const sslEofTransport = new NodeWebhookTransport(
      "https://hooks.example.test",
      {
        startHostnameResolution: () => ({
          result: Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
          cancel: () => undefined,
        }),
        request: () => {
          const req = new FakeClientRequest();
          queueMicrotask(() => {
            const err = Object.assign(new Error("unexpected eof"), {
              code: "ERR_SSL_UNEXPECTED_EOF_WHILE_READING",
            });
            req.emit("error", err);
          });
          return req as unknown as ClientRequest;
        },
      },
    );
    await assert.rejects(
      sslEofTransport.post({
        targetUrl: "https://hooks.example.test/webhook",
        body: Buffer.from("{}", "utf8"),
        headers: {},
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "transport_network",
    );

    const sslCertTransport = new NodeWebhookTransport(
      "https://hooks.example.test",
      {
        startHostnameResolution: () => ({
          result: Promise.resolve([{ address: "8.8.8.8", family: 4 }]),
          cancel: () => undefined,
        }),
        request: () => {
          const req = new FakeClientRequest();
          queueMicrotask(() => {
            const err = Object.assign(new Error("verify failed"), {
              code: "ERR_SSL_CERTIFICATE_VERIFY_FAILED",
            });
            req.emit("error", err);
          });
          return req as unknown as ClientRequest;
        },
      },
    );
    await assert.rejects(
      sslCertTransport.post({
        targetUrl: "https://hooks.example.test/webhook",
        body: Buffer.from("{}", "utf8"),
        headers: {},
        timeoutMilliseconds: 5_000,
      }),
      (error: unknown) =>
        error instanceof WebhookTransportError &&
        error.code === "tls_verification_failed",
    );
  });

  it("blocks revoked native PAYMENT_CONFIRMED deliveries, delivers PAYMENT_DISPUTED, respects SIGTERM budget & origin changes, and avoids full scans", async () => {
    const f = await createSitePaymentFixture();
    try {
      const site = f.createSite("原生加固站");
      const api = f.sites.rotateSecret(site.clientId, "api_secret", site.revision, { actorId: "admin" });
      const webhookRot = f.sites.rotateSecret(site.clientId, "webhook_secret", api.site.revision, { actorId: "admin" });
      assert.ok(webhookRot.keyId);
      assert.equal(webhookRot.site.webhookKeyId, webhookRot.keyId);

      // Update site notification origin & enable notifications
      const originA = "https://hooks-a.example.test";
      const enabled = f.sites.update(
        site.clientId,
        {
          revision: webhookRot.site.revision,
          configuration: {
            ...webhookRot.site.configuration,
            notifications_enabled: true,
            notification_origin: originA,
            policy: {
              ...webhookRot.site.configuration.policy,
              notification_delivery: {
                ...webhookRot.site.configuration.policy.notification_delivery,
                maximum_attempts: 1,
              },
            },
          },
        },
        { actorId: "admin" },
      );

      const webhooks = new WebhookStore(f.database);
      const reconciliation = new ReconciliationStore(f.database);
      const settleOrder = (merchantOrderNo: string, amountCents: number, notifyUrl: string) => {
        const order = f.orders.forSite(enabled.clientId).create(
          createOrderRequestSchema.parse({
            merchant_order_no: merchantOrderNo,
            idempotency_key: randomUUID(),
            amount_cents: amountCents,
            product_name: merchantOrderNo,
            notify_url: notifyUrl,
          }),
        ).order;
        const ledger = new LedgerStore(f.database);
        const fmt = (ms: number) =>
          new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
        const occurredAt = order.createdAt + 1_000;
        const ingestNow = order.createdAt + 2_000;
        const run = ledger.startIngestRun({
          providerAccountKey: f.snapshot.activeProviderAccountKey!,
          start: fmt(order.createdAt - 60_000),
          end: fmt(order.createdAt + 60_000),
          pageSize: 1,
          now: ingestNow,
        });
        const extId = randomUUID();
        const amount = (order.payableAmountCents / 100).toFixed(2);
        const occurred = fmt(occurredAt);
        const recorded = ledger.recordPage({
          ingestRunId: run.ingestRunId,
          page: {
            pageNo: 1,
            pageSize: 1,
            totalSize: 1,
            hasMore: false,
            details: [{
              raw: { account_log_id: extId, amount, direction: "CREDIT", occurred_at: occurred },
              accountLogId: extId,
              occurredAt: occurred,
              amount,
              direction: "CREDIT",
              alipayOrderNo: extId,
              merchantOrderNo: null,
              transMemo: null,
              otherAccount: null,
            }],
          },
          evidence: {
            httpStatus: 200,
            headers: {},
            body: JSON.stringify({ extId, amount }),
            traceId: extId,
            signatureVerified: true,
          },
          now: ingestNow,
        });
        const entry = recorded.normalized[0];
        assert.ok(entry && entry.kind === "created");
        const settlement = reconciliation.settleManually({
          financialOperationId: randomUUID(),
          orderId: order.orderId,
          ledgerEntryId: entry.entry.ledgerEntryId,
          actorId: "admin",
          now: ingestNow + 1,
        });
        f.setNow(ingestNow + 2);
        return { order, match: settlement.paymentMatch };
      };

      const settled = settleOrder("NATIVE-REVOKED-01", 1200, `${originA}/cb`);
      assert.equal(webhooks.materialize(16, f.now(), enabled.clientId), 1);

      // 1. Pre-send SIGTERM cancellation does NOT burn the maximum_attempts = 1 budget
      const cancelledProcessor = new SiteWebhookProcessor({
        sites: f.sites,
        webhooks,
        clock: () => f.now(),
        transport: () => ({
          async post() {
            throw new WebhookTransportError({
              code: "transport_cancelled",
              message: "shutdown before send",
              retryable: true,
              beforeSend: true,
            });
          },
        }),
      });
      const cancelledResult = await cancelledProcessor.processOne();
      assert.equal(cancelledResult.processed, true);
      assert.equal(cancelledResult.status, "RETRY_WAIT");
      assert.equal(cancelledResult.errorCode, "transport_cancelled_before_send");
      assert.equal(
        webhooks.delivery(cancelledResult.deliveryId!)?.delivery.nextAttemptAt,
        f.now(),
      );

      // 2. Retry-After on 429 overrides exponential backoff
      const rateLimitedProcessor = new SiteWebhookProcessor({
        sites: f.sites,
        webhooks,
        clock: () => f.now(),
        transport: () => ({
          async post() {
            const body = Buffer.from("too many requests", "utf8");
            return {
              status: 429,
              contentType: "text/plain",
              contentEncoding: null,
              retryAfter: "42",
              body,
              responseFingerprint: webhookBodyFingerprint(body),
              resolvedAddressesFingerprint: "a".repeat(64),
              connectedAddress: "8.8.8.8",
            };
          },
        }),
      });
      // Bump max attempts to 3 first so 429 transitions to RETRY_WAIT
      const bumped = f.sites.update(
        site.clientId,
        {
          revision: enabled.revision,
          configuration: {
            ...enabled.configuration,
            policy: {
              ...enabled.configuration.policy,
              notification_delivery: {
                ...enabled.configuration.policy.notification_delivery,
                maximum_attempts: 3,
                retry_maximum_seconds: 120,
              },
            },
          },
        },
        { actorId: "admin" },
      );
      const retryAfterResult = await rateLimitedProcessor.processOne();
      assert.equal(retryAfterResult.status, "RETRY_WAIT");
      assert.equal(
        webhooks.delivery(retryAfterResult.deliveryId!)?.delivery.nextAttemptAt,
        f.now() + 42_000,
      );

      // 3. Reverse settlement -> PAYMENT_CONFIRMED is revoked & stopped (0 HTTP sent),
      //    while PAYMENT_DISPUTED is STILL delivered and acknowledged!
      f.setNow(f.now() + 50_000);
      reconciliation.reverseSettlement({
        financialOperationId: randomUUID(),
        paymentMatchId: settled.match.paymentMatchId,
        actorId: "admin",
        reason: "mistaken settlement",
        now: f.now(),
      });
      assert.equal(webhooks.materialize(16, f.now(), bumped.clientId), 1);

      const sentPayloads: Array<{ eventType: string }> = [];
      const liveProcessor = new SiteWebhookProcessor({
        sites: f.sites,
        webhooks,
        clock: () => f.now(),
        transport: () => ({
          async post(input) {
            input.beforeSend?.();
            const parsed = JSON.parse(input.body.toString("utf8")) as {
              event_type: string;
              event_id: string;
            };
            sentPayloads.push({ eventType: parsed.event_type });
            const ack = Buffer.from(
              JSON.stringify({
                schema: "perpay:webhook-ack:v1",
                ack: true,
                event_id: parsed.event_id,
                delivery_id: input.headers["x-perpay-webhook-delivery-id"],
              }),
              "utf8",
            );
            return {
              status: 200,
              contentType: 'application/json; charset="utf-8"',
              contentEncoding: "gzip",
              body: gzipSync(ack),
              responseFingerprint: webhookBodyFingerprint(gzipSync(ack)),
              resolvedAddressesFingerprint: "b".repeat(64),
              connectedAddress: "8.8.8.8",
            };
          },
        }),
      });

      const firstOutcome = await liveProcessor.processOne();
      const secondOutcome = await liveProcessor.processOne();
      const results = [firstOutcome, secondOutcome];
      const revokedRes = results.find((r) => r.errorCode === "payment_confirmation_revoked");
      const disputedRes = results.find((r) => r.outcome === "ACKNOWLEDGED");
      assert.ok(revokedRes, "revoked PAYMENT_CONFIRMED must be stopped cleanly");
      assert.equal(revokedRes.status, "DEAD_LETTER");
      assert.ok(disputedRes, "PAYMENT_DISPUTED must still deliver and acknowledge");
      assert.deepEqual(sentPayloads, [{ eventType: "PAYMENT_DISPUTED" }]);

      // Revoked native confirmation must NOT appear as an active work item and must reject replay
      assert.equal(adminWorkItemSummary(f.database, bumped.clientId).notification_failures, 0);
      assert.equal(
        webhooks.delivery(revokedRes.deliveryId!)?.redeliveryBlockedReason,
        "payment_confirmation_revoked",
      );
      assert.throws(
        () =>
          webhooks.replay({
            redeliveryId: randomUUID(),
            deliveryId: revokedRes.deliveryId!,
            actorId: "admin",
            reason: "should block",
            activeAllowedOrigin: originA,
            now: f.now(),
          }),
        (error: unknown) =>
          error instanceof WebhookStoreError &&
          error.code === "webhook_payment_confirmation_revoked",
      );

      // 4. Changing notification_origin excludes old-origin pending & RETRY_WAIT deliveries without dead-lettering or leaving ghost work items
      const order2 = settleOrder("NATIVE-ORIGIN-02", 1500, `${originA}/cb`);
      assert.equal(webhooks.materialize(16, f.now(), bumped.clientId, originA), 1);
      // Fail attempt #1 on order2 so it enters RETRY_WAIT and appears in active work items first
      const claimedOrder2 = webhooks.claimNext({
        clientId: bumped.clientId,
        siteRevision: bumped.revision,
        now: f.now(),
        leaseMilliseconds: 30_000,
        maximumAttempts: 5,
      });
      assert.ok(claimedOrder2);
      webhooks.completeAttempt({
        deliveryId: claimedOrder2.delivery.deliveryId,
        attemptId: claimedOrder2.attempt.attemptId,
        leaseToken: claimedOrder2.attempt.leaseToken,
        outcome: "RETRYABLE_FAILURE",
        now: f.now() + 1_000,
        maximumAttempts: 5,
        retryBaseMilliseconds: 5_000,
        retryMaximumMilliseconds: 60_000,
        errorCode: "transport_timeout",
      });
      assert.equal(adminWorkItemSummary(f.database, bumped.clientId).notification_failures, 1);

      const switchedOrigin = f.sites.update(
        site.clientId,
        {
          revision: bumped.revision,
          configuration: {
            ...bumped.configuration,
            notification_origin: "https://hooks-b.example.test",
          },
        },
        { actorId: "admin" },
      );
      assert.equal(f.sites.nextNotificationSite(null, f.now() + 20_000), null);
      assert.equal(webhooks.detailedCounts({ activePendingOnly: true }).pending, 0);
      // Old-origin RETRY_WAIT delivery must NOT linger as an unresolvable ghost work item
      assert.equal(adminWorkItemSummary(f.database, bumped.clientId).notification_failures, 0);
      const idleRes = await liveProcessor.processOne();
      assert.equal(idleRes.processed, false);
      // Old delivery stayed RETRY_WAIT (was NOT killed into DEAD_LETTER)
      const order2Delivery = webhooks
        .listDeliveries({ apiClientId: bumped.clientId, limit: 10 })
        .deliveries.find((item) => item.orderId === order2.order.orderId);
      assert.equal(order2Delivery?.delivery.status, "RETRY_WAIT");
      // Restoring notification_origin makes it actionable again
      f.sites.update(
        site.clientId,
        {
          revision: switchedOrigin.revision,
          configuration: {
            ...switchedOrigin.configuration,
            notification_origin: originA,
          },
        },
        { actorId: "admin" },
      );
      assert.equal(adminWorkItemSummary(f.database, bumped.clientId).notification_failures, 1);

      // 4b. deadLetterExhaustedDeliveries uses correlated EXISTS (no full SCAN target)
      const deadLetterPlan = f.database.read((connection) =>
        connection
          .prepare(
            `EXPLAIN QUERY PLAN
             UPDATE webhook_deliveries
                SET status = 'DEAD_LETTER'
              WHERE status IN ('PENDING', 'RETRY_WAIT')
                AND attempt_count >= 5
                AND EXISTS (
                  SELECT 1 FROM webhook_targets AS target
                   WHERE target.target_id = webhook_deliveries.target_id
                     AND target.allowed_origin = 'https://hooks-a.example.test'
                )`,
          )
          .all() as Array<{ detail: string }>,
      );
      const deadLetterDetails = deadLetterPlan.map((row) => row.detail);
      assert.ok(
        !deadLetterDetails.some((detail) => detail.startsWith("SCAN target")),
        deadLetterDetails.join(" | "),
      );

      // 5. WebhookScheduler calls detailedCounts only ONCE per idle tick (not 3x)
      let countQueries = 0;
      const scheduler = new WebhookScheduler({
        service: {
          async processOne() {
            return { processed: false, deliveryId: null, status: null, outcome: null, errorCode: null };
          },
        },
        store: {
          counts() {
            countQueries += 1;
            return { pending: 0, dead: 0 };
          },
          detailedCounts() {
            countQueries += 1;
            return { pending: 0, dead: 0, queued: 0, leased: 0, retryWait: 0 };
          },
        },
      });
      await scheduler.trigger("idle_check");
      assert.equal(countQueries, 1);

      // 6. Verify detailedCounts SQL uses webhook_deliveries_due_idx (no full table scan of ACKNOWLEDGED history)
      const plan = f.database.read((connection) =>
        connection
          .prepare(
            `EXPLAIN QUERY PLAN
             SELECT
               COALESCE(SUM(delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT') AND EXISTS (
                 SELECT 1 FROM webhook_targets AS target JOIN sites AS site ON site.client_id = target.api_client_id
                  WHERE target.target_id = delivery.target_id
               )), 0) AS pending,
               COALESCE(SUM(delivery.status = 'DEAD_LETTER' AND NOT EXISTS (
                 SELECT 1 FROM webhook_deliveries AS successor
                  WHERE successor.predecessor_delivery_id = delivery.delivery_id
               )), 0) AS dead
              FROM webhook_deliveries AS delivery
             WHERE delivery.status IN ('PENDING', 'LEASED', 'RETRY_WAIT', 'DEAD_LETTER')`,
          )
          .all() as Array<{ detail: string }>,
      );
      const planDetails = plan.map((row) => row.detail);
      assert.ok(
        planDetails.some((detail) => detail.includes("webhook_deliveries_due_idx")),
        planDetails.join(" | "),
      );
      assert.ok(
        !planDetails.some((detail) => detail.startsWith("SCAN delivery")),
        planDetails.join(" | "),
      );

      // 7. closeOrder lazily refreshes an expired paid order's checkout.status to EXPIRED
      const expiredPaidAfterClose = new OrderStore(
        f.database,
        () => order2.order.checkout.expiresAt + 10_000,
      ).closeOrder(bumped.clientId, order2.order.orderId);
      assert.equal(expiredPaidAfterClose?.order.paymentStatus, "CONFIRMED");
      assert.equal(expiredPaidAfterClose?.order.checkoutStatus, "EXPIRED");
    } finally {
      f.close();
    }
  });

  it("hardens /api/v1/* against clientId enumeration, returns 422 error.fields, accepts {} on close, distinguishes 401 rotation vs 409 replay, and exposes webhook_key_id", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-native-hardening-"));
    const apiSecret = randomBytes(32).toString("base64url");
    const services = await createConfiguredHttpServices({
      directory,
      apiSecret,
      collectionCodePayload: "https://qr.alipay.com/hardening-fixture",
      publicUrl: "http://localhost:6190",
    });
    const nowMs = Date.now();
    const health = () => ({
      enabled: true,
      state: "healthy" as const,
      inFlight: false,
      lastAttemptAt: nowMs,
      lastSuccessAt: nowMs,
      lastErrorCode: null,
      consecutiveFailures: 0,
    });
    const app = createApp({
      ...services,
      startedAt: new Date(nowMs),
      ledgerHealth: health,
      reconciliationHealth: () => ({ ...health(), pendingOrders: 0, continuationPending: false }),
    });
    try {
      // 1. Oversized chunked body returns 413 for BOTH unknown and active clientIds (no 401/413 oracle)
      const huge = Buffer.alloc(70 * 1024, 0x61);
      for (const candidateClientId of ["nonexistent_client", "default"]) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(huge);
            controller.close();
          },
        });
        const res = await app.request("/api/v1/orders", {
          method: "POST",
          headers: {
            ...makeSignedHeaders(apiSecret, candidateClientId, "POST", "/api/v1/orders", huge),
            "content-type": "application/json",
          },
          body: stream,
          duplex: "half",
        } as RequestInit);
        assert.equal(res.status, 413, `expected 413 for ${candidateClientId}`);
      }

      // 2. /api/v1/* skips browser CSP header
      const statusRes = await app.request("/api/v1/system/status", {
        headers: makeSignedHeaders(apiSecret, "default", "GET", "/api/v1/system/status", Buffer.alloc(0)),
      });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.headers.get("content-security-policy"), null);
      const statusBody = (await statusRes.json()) as { data: { notifications_enabled: boolean } };
      assert.equal(statusBody.data.notifications_enabled, false);

      // 3. POST /api/v1/orders 422 returns error.fields
      const badOrderBody = Buffer.from(
        JSON.stringify({
          idempotency_key: "bad-order-1",
          merchant_order_no: "bad order no!",
          amount_cents: 0,
          product_name: "",
        }),
        "utf8",
      );
      const badOrderRes = await app.request("/api/v1/orders", {
        method: "POST",
        headers: {
          ...makeSignedHeaders(apiSecret, "default", "POST", "/api/v1/orders", badOrderBody),
          "content-type": "application/json",
        },
        body: badOrderBody,
      });
      assert.equal(badOrderRes.status, 422);
      const badOrderJson = (await badOrderRes.json()) as {
        error: { code: string; fields?: Record<string, string> };
      };
      assert.equal(badOrderJson.error.code, "validation_failed");
      assert.ok(badOrderJson.error.fields && Object.keys(badOrderJson.error.fields).length >= 1);

      // 4. Create order + close with {} JSON body
      const goodOrderBody = Buffer.from(
        JSON.stringify({
          idempotency_key: "close-brace-1",
          merchant_order_no: "CLOSE-BRACE-01",
          amount_cents: 500,
          product_name: "Test Item",
        }),
        "utf8",
      );
      const createdRes = await app.request("/api/v1/orders", {
        method: "POST",
        headers: {
          ...makeSignedHeaders(apiSecret, "default", "POST", "/api/v1/orders", goodOrderBody),
          "content-type": "application/json",
        },
        body: goodOrderBody,
      });
      assert.equal(createdRes.status, 201);
      const created = (await createdRes.json()) as { data: { order_id: string } };
      const closeTarget = `/api/v1/orders/${created.data.order_id}/actions/close`;
      const closeBody = Buffer.from("{}", "utf8");
      const closeRes = await app.request(closeTarget, {
        method: "POST",
        headers: {
          ...makeSignedHeaders(apiSecret, "default", "POST", closeTarget, closeBody),
          "content-type": "application/json",
        },
        body: closeBody,
      });
      assert.equal(closeRes.status, 200);
      const closed = (await closeRes.json()) as { data: { checkout: { status: string } } };
      assert.equal(closed.data.checkout.status, "CLOSED");
      // Also accepts empty body with no Content-Type (idempotent on closed order)
      const closeEmptyRes = await app.request(closeTarget, {
        method: "POST",
        headers: makeSignedHeaders(apiSecret, "default", "POST", closeTarget, Buffer.alloc(0)),
      });
      assert.equal(closeEmptyRes.status, 200);
      // Rejects non-empty body without application/json (415) and rejects non-empty object fields (422)
      const closeBadTypeRes = await app.request(closeTarget, {
        method: "POST",
        headers: {
          ...makeSignedHeaders(apiSecret, "default", "POST", closeTarget, closeBody),
          "content-type": "text/plain",
        },
        body: closeBody,
      });
      assert.equal(closeBadTypeRes.status, 415);
      const closeExtraFieldBody = Buffer.from(JSON.stringify({ unexpected: true }), "utf8");
      const closeExtraFieldRes = await app.request(closeTarget, {
        method: "POST",
        headers: {
          ...makeSignedHeaders(apiSecret, "default", "POST", closeTarget, closeExtraFieldBody),
          "content-type": "application/json",
        },
        body: closeExtraFieldBody,
      });
      assert.equal(closeExtraFieldRes.status, 422);

      // 5. Invalid signature records detailed error_code scoped to siteId
      const wrongSecret = randomBytes(32).toString("base64url");
      const badSigRes = await app.request("/api/v1/system/status", {
        headers: makeSignedHeaders(wrongSecret, "default", "GET", "/api/v1/system/status", Buffer.alloc(0)),
      });
      assert.equal(badSigRes.status, 401);
      const auditRow = services.database.read((db) =>
        db
          .prepare(
            `SELECT e.details_json, c.site_id
               FROM audit_events AS e
               LEFT JOIN audit_event_context AS c ON c.event_id = e.event_id
              WHERE e.action = 'api.authentication'
              ORDER BY e.sequence DESC LIMIT 1`,
          )
          .get() as { details_json: string; site_id: string | null } | undefined,
      );
      assert.ok(auditRow);
      assert.equal(JSON.parse(auditRow.details_json).error_code, "INVALID_SIGNATURE");
      assert.equal(auditRow.site_id, "default");

      // 6. consumeApiNonceWithStatus distinguishes credential_mismatch (401) from replayed (409)
      const cred = services.sites.credential("default")!;
      assert.equal(
        services.identity.consumeApiNonceWithStatus(
          "default",
          randomBytes(32).toString("base64url"),
          Math.floor(Date.now() / 1000),
          cred.keyVersion + 99,
          cred.secretFingerprint,
          Date.now(),
        ),
        "credential_mismatch",
      );

      // 7. Site webhook_key_id exposed on rotate, get, and native integration/export (even with stale epay_revision)
      const defaultSite = services.sites.get("default")!;
      const rotatedWebhook = services.sites.rotateSecret(
        "default",
        "webhook_secret",
        defaultSite.revision,
        { actorId: "admin" },
      );
      assert.ok(rotatedWebhook.keyId);
      assert.equal(rotatedWebhook.site.webhookKeyId, rotatedWebhook.keyId);
      assert.equal(services.sites.get("default")?.webhookKeyId, rotatedWebhook.keyId);
      const epayStore = services.settings.epayStore()!;
      const epayInitial = epayStore.get("default");
      epayStore.update(
        "default",
        { revision: epayInitial.revision, v1_enabled: false, v2_enabled: false },
        { actorId: "admin" },
      );
      // Passing stale epayRevision = 0 must NOT block native export
      const exported = epayStore.exportConfiguration(
        "default",
        { protocol: "native", siteRevision: rotatedWebhook.site.revision, epayRevision: 0 },
        { actorId: "admin" },
      );
      assert.equal(exported.site.webhookKeyId, rotatedWebhook.keyId);
      assert.equal(exported.webhookSecret, rotatedWebhook.secret);

      // 8. Admin HTTP endpoints expose webhook_key_id and key_id on site, rotate, view, and native export
      const adminSession = await services.identity.login(HTTP_TEST_ADMIN_PASSWORD);
      const adminHeaders = {
        cookie: `perpay_session=${adminSession.sessionToken}; perpay_csrf=${adminSession.csrfToken}`,
        "x-csrf-token": adminSession.csrfToken,
        origin: "http://localhost:6190",
        "content-type": "application/json",
      };
      const siteGetRes = await app.request("/api/admin/v1/sites/default", {
        headers: { cookie: adminHeaders.cookie },
      });
      assert.equal(siteGetRes.status, 200);
      const siteGetJson = (await siteGetRes.json()) as { data: { webhook_key_id: string | null; revision: number } };
      assert.equal(siteGetJson.data.webhook_key_id, rotatedWebhook.keyId);

      const viewWebhookRes = await app.request("/api/admin/v1/sites/default/secrets/webhook_secret/actions/view", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(viewWebhookRes.status, 200);
      const viewWebhookJson = (await viewWebhookRes.json()) as { data: { key_id?: string | null; secret: string } };
      assert.equal(viewWebhookJson.data.key_id, rotatedWebhook.keyId);
      assert.equal(viewWebhookJson.data.secret, rotatedWebhook.secret);

      const rotateWebhookHttpRes = await app.request("/api/admin/v1/sites/default/secrets/webhook_secret/actions/rotate", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ revision: siteGetJson.data.revision }),
      });
      assert.equal(rotateWebhookHttpRes.status, 200);
      const rotateWebhookHttpJson = (await rotateWebhookHttpRes.json()) as {
        data: { key_id?: string | null; site: { webhook_key_id: string | null; revision: number } };
      };
      assert.ok(rotateWebhookHttpJson.data.key_id);
      assert.notEqual(rotateWebhookHttpJson.data.key_id, rotatedWebhook.keyId);
      assert.equal(rotateWebhookHttpJson.data.site.webhook_key_id, rotateWebhookHttpJson.data.key_id);

      const updatedDefault = services.sites.update(
        "default",
        {
          revision: rotateWebhookHttpJson.data.site.revision,
          configuration: {
            ...services.sites.get("default")!.configuration,
            notifications_enabled: true,
            notification_origin: "https://hooks.example.test",
          },
        },
        { actorId: "admin" },
      );
      const exportHttpRes = await app.request("/api/admin/v1/sites/default/integration/export", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          protocol: "native",
          site_revision: updatedDefault.revision,
          epay_revision: 0,
          notify_url: "https://hooks.example.test/api/payments/perpay",
        }),
      });
      assert.equal(exportHttpRes.status, 200);
      const exportEnvText = await exportHttpRes.text();
      assert.ok(
        exportEnvText.includes(`PERPAY_WEBHOOK_KEY_ID=${JSON.stringify(rotateWebhookHttpJson.data.key_id)}`),
        exportEnvText,
      );
    } finally {
      services.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("enforces per-IP pre-auth and per-site post-HMAC 429 api_rate_limited without allowing 5 unauthenticated IPs to DoS legitimate merchants, and audits TIMESTAMP_OUT_OF_RANGE", async (t) => {
    const take = PublicCheckoutRateLimiter.prototype.take;
    t.mock.method(
      PublicCheckoutRateLimiter.prototype,
      "take",
      function (this: PublicCheckoutRateLimiter, address: string) {
        return take.call(this, address, 1_000);
      },
    );
    const directory = mkdtempSync(join(tmpdir(), "perpay-native-ratelimit-"));
    const apiSecret = randomBytes(32).toString("base64url");
    const services = await createConfiguredHttpServices({
      directory,
      apiSecret,
      collectionCodePayload: "https://qr.alipay.com/ratelimit-fixture",
      publicUrl: "http://localhost:6190",
      environment: { PERPAY_TRUSTED_PROXY_CIDRS: "127.0.0.1/32" },
    });
    const nowMs = Date.now();
    const health = () => ({
      enabled: true,
      state: "healthy" as const,
      inFlight: false,
      lastAttemptAt: nowMs,
      lastSuccessAt: nowMs,
      lastErrorCode: null,
      consecutiveFailures: 0,
    });
    const app = createApp({
      ...services,
      startedAt: new Date(nowMs),
      ledgerHealth: health,
      reconciliationHealth: () => ({ ...health(), pendingOrders: 0, continuationPending: false }),
    });
    const proxyPeer = {
      incoming: { socket: { remoteAddress: "127.0.0.1", remotePort: 12345, remoteFamily: "IPv4" } },
    };
    try {
      // 1. Fresh app records TIMESTAMP_OUT_OF_RANGE audit event scoped to the real site
      const staleSigned = signApiRequest({
        secret: Buffer.from(apiSecret, "base64url"),
        clientId: "default",
        method: "GET",
        target: "/api/v1/system/status",
        body: Buffer.alloc(0),
        timestamp: String(Math.floor(Date.now() / 1000) - 600),
        nonce: randomBytes(32).toString("base64url"),
      });
      const skewRes = await app.request(
        "/api/v1/system/status",
        {
          headers: {
            "x-forwarded-for": "198.51.100.99",
            "x-perpay-client-id": staleSigned.clientId,
            "x-perpay-timestamp": staleSigned.timestamp,
            "x-perpay-nonce": staleSigned.nonce,
            "x-perpay-signature-version": staleSigned.version,
            "x-perpay-signature": staleSigned.signature,
          },
        },
        proxyPeer,
      );
      assert.equal(skewRes.status, 401);
      const skewAudit = services.database.read((db) =>
        db
          .prepare(
            `SELECT e.details_json, c.site_id
               FROM audit_events AS e
               LEFT JOIN audit_event_context AS c ON c.event_id = e.event_id
              WHERE e.action = 'api.authentication'
              ORDER BY e.sequence DESC LIMIT 1`,
          )
          .get() as { details_json: string; site_id: string | null } | undefined,
      );
      assert.ok(skewAudit);
      assert.equal(skewAudit.site_id, "default");
      assert.equal(JSON.parse(skewAudit.details_json).error_code, "TIMESTAMP_OUT_OF_RANGE");

      // 2. Five unauthenticated IPs exhausting their 120-burst pre-auth limits MUST hit 429 api_rate_limited
      // on their own IP, while a 6th legitimate merchant IP STILL succeeds with 200 (zero cross-IP DoS).
      for (let ipIndex = 1; ipIndex <= 5; ipIndex += 1) {
        const attackerIp = `198.51.100.${ipIndex}`;
        let got429 = false;
        for (let attempt = 0; attempt < 130; attempt += 1) {
          const res = await app.request(
            "/api/v1/system/status",
            { headers: { "x-forwarded-for": attackerIp } },
            proxyPeer,
          );
          if (res.status === 429) {
            const json = (await res.json()) as { error: { code: string } };
            assert.equal(json.error.code, "api_rate_limited");
            assert.equal(res.headers.get("retry-after"), "1");
            got429 = true;
            break;
          }
        }
        assert.equal(got429, true, `attacker IP ${attackerIp} must be rate-limited`);
      }

      // Legitimate 6th IP is completely unaffected
      const legitRes = await app.request(
        "/api/v1/system/status",
        {
          headers: {
            ...makeSignedHeaders(apiSecret, "default", "GET", "/api/v1/system/status", Buffer.alloc(0)),
            "x-forwarded-for": "198.51.100.200",
          },
        },
        proxyPeer,
      );
      assert.equal(legitRes.status, 200);

      // 3. Post-HMAC per-site client budget triggers 429 api_rate_limited even across rotating IPs
      let hitClient429 = false;
      for (let i = 0; i < 140; i += 1) {
        const res = await app.request(
          "/api/v1/system/status",
          {
            headers: {
              ...makeSignedHeaders(apiSecret, "default", "GET", "/api/v1/system/status", Buffer.alloc(0)),
              "x-forwarded-for": `203.0.113.${(i % 200) + 1}`,
            },
          },
          proxyPeer,
        );
        if (res.status === 429) {
          const json = (await res.json()) as { error: { code: string } };
          assert.equal(json.error.code, "api_rate_limited");
          assert.equal(res.headers.get("retry-after"), "1");
          hitClient429 = true;
          break;
        }
      }
      assert.equal(hitClient429, true, "per-site post-HMAC rate limit must return 429 api_rate_limited");
    } finally {
      services.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("swallows throwing cancelOperation on both async timeout and async AbortSignal paths without uncaughtException", async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => {
      uncaught.push(err);
    };
    process.on("uncaughtException", onUncaught);
    try {
      const clock = {
        now: () => Date.now(),
        scheduleTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
        cancelTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
      };

      // 1. Async timeout path
      let timeoutCancelCalls = 0;
      await assert.rejects(
        runWithDeadline(
          new Promise<never>(() => {}),
          Date.now() + 15,
          undefined,
          clock,
          {
            onTimeout: () => new Error("deadline_timeout"),
            onAbort: () => new Error("deadline_abort"),
            cancelOperation: () => {
              timeoutCancelCalls += 1;
              throw new Error("cancel_boom_timeout");
            },
          },
        ),
        /deadline_timeout/,
      );
      assert.equal(timeoutCancelCalls, 1);

      // 2. Async AbortSignal path
      const controller = new AbortController();
      let abortCancelCalls = 0;
      const pending = runWithDeadline(
        new Promise<never>(() => {}),
        Date.now() + 5_000,
        controller.signal,
        clock,
        {
          onTimeout: () => new Error("deadline_timeout"),
          onAbort: () => new Error("deadline_abort"),
          cancelOperation: () => {
            abortCancelCalls += 1;
            throw new Error("cancel_boom_abort");
          },
        },
      );
      setTimeout(() => controller.abort(), 10);
      await assert.rejects(pending, /deadline_abort/);
      assert.equal(abortCancelCalls, 1);

      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(uncaught, []);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });
});
