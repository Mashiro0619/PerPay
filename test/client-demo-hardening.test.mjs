import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import {
  DemoError,
  PerPayClient,
  signRequest,
  validateSnapshot,
} from "../examples/node-client/perpay.mjs";
import { createDemoServer } from "../examples/node-client/server.mjs";
import { DemoStore } from "../examples/node-client/store.mjs";
import { webhookSignature } from "../src/notifications/model.ts";

describe("Native v2 examples/node-client hardening", () => {
  it("supports closeOrder/getEvent end-to-end, surfaces upstream DemoError metadata including non-JSON proxy errors, and validates native CONFIRMED", async () => {
    const key = { clientId: "default", siteId: "default", keyId: randomUUID(), secret: "pp_api_" + randomBytes(32).toString("base64url") };
    const orderId = randomUUID();
    const eventId = randomUUID();
    const closeHeaders = signRequest(key, "POST", `/api/v2/orders/${orderId}/actions/close`, Buffer.alloc(0));
    assert.equal("content-type" in closeHeaders, false);
    const eventHeaders = signRequest(key, "GET", `/api/v2/events/${eventId}`, Buffer.alloc(0));
    assert.equal("content-type" in eventHeaders, false);
    const postHeaders = signRequest(key, "POST", "/api/v2/orders", Buffer.from("{}", "utf8"));
    assert.equal(postHeaders["content-type"], "application/json");

    assert.throws(
      () =>
        validateSnapshot({
          order_id: randomUUID(),
          merchant_order_no: "ORD-1",
          currency: "CNY",
          requested_amount_cents: 100,
          payable_amount_cents: 100,
          received_amount_cents: 0,
          payment_status: "CONFIRMED",
          refund_status: "NONE",
          version: 2,
        }),
      (error) => error instanceof DemoError && error.status === 422,
    );

    const calls = [];
    const client = new PerPayClient({
      url: "http://127.0.0.1:6190",
      ...key,
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method, headers: init.headers, body: init.body });
        if (url.endsWith("/actions/close")) {
          return Response.json({ data: { site_id: "default", order_id: orderId, checkout: { status: "CLOSED" } } });
        }
        if (url.includes("/api/v2/events/")) {
          return Response.json({ data: { site_id: "default", event_id: eventId, event_type: "PAYMENT_CONFIRMED" } });
        }
        if (url.endsWith("/api/v2/orders")) {
          return new Response("<html>429 Too Many Requests</html>", {
            status: 429,
            headers: {
              "content-type": "text/html",
              "retry-after": "15",
              "x-request-id": "proxy-req-429",
            },
          });
        }
        return Response.json(
          { error: { code: "api_rate_limited", hint: "限流", retryable: true }, request_id: "req-429" },
          { status: 429, headers: { "retry-after": "3", "x-request-id": "req-429" } },
        );
      },
    });

    const closed = await client.closeOrder(orderId);
    assert.equal(closed.order_id, orderId);
    assert.equal(calls[0].method, "POST");
    assert.equal("content-type" in calls[0].headers, false);
    assert.equal(calls[0].body, undefined);

    const fetchedEvent = await client.getEvent(eventId);
    assert.equal(fetchedEvent.event_id, eventId);
    assert.equal(calls[1].method, "GET");
    assert.equal("content-type" in calls[1].headers, false);

    assert.throws(
      () => client.closeOrder("not-a-uuid"),
      (error) => error instanceof DemoError && error.status === 400,
    );
    assert.throws(
      () => client.getEvent("not-a-uuid"),
      (error) => error instanceof DemoError && error.status === 400,
    );
    // Non-JSON proxy 429 preserves upstreamStatus, retryAfter, requestId
    await assert.rejects(
      () => client.createOrder({ merchant_order_no: "A", idempotency_key: "A", amount_cents: 100, product_name: "A" }),
      (error) =>
        error instanceof DemoError &&
        error.upstreamStatus === 429 &&
        error.retryAfter === "15" &&
        error.requestId === "proxy-req-429",
    );
    // JSON 429 preserves upstreamStatus, errorCode, retryAfter, requestId
    await assert.rejects(
      () => client.getOrder(orderId),
      (error) =>
        error instanceof DemoError &&
        error.upstreamStatus === 429 &&
        error.errorCode === "api_rate_limited" && error.retryable === true &&
        error.retryAfter === "3" &&
        error.requestId === "req-429",
    );
  });

  it("persists unknown orders and event types for review without fulfillment before acknowledging", async () => {
    const key = "pp_wh_" + randomBytes(32).toString("base64url");
    const store = new DemoStore(":memory:", "http://127.0.0.1:6190", "default");
    const { server } = createDemoServer({
      config: {
        protocol: "native", siteId: "default",
        url: "http://127.0.0.1:6190",
        notifyUrl: "https://shop.example.test/webhooks/perpay",
        webhookSecret: key,
      },
      client: {},
      store,
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const ts = Math.floor(Date.now() / 1000);
      const sendCallback = async (bodyObj) => {
        const deliveryId = randomUUID();
        const body = Buffer.from(JSON.stringify({ site_id: "default", occurred_at_ms: Date.now(), ...bodyObj }), "utf8");
        const sig = webhookSignature({
          secret: key, siteId: "default",
          timestamp: ts,
          deliveryId,
          eventId: bodyObj.event_id,
          attemptNumber: 1,
          body,
        });
        const res = await fetch(`http://127.0.0.1:${port}/webhooks/perpay`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-perpay-webhook-site-id": "default",
            "x-perpay-webhook-timestamp": String(ts),
            "x-perpay-webhook-delivery-id": deliveryId,
            "x-perpay-webhook-event-id": bodyObj.event_id,
            "x-perpay-webhook-attempt": "1",
            "x-perpay-webhook-signature": sig,
          },
          body,
        });
        return { res, deliveryId, json: await res.json() };
      };

      const operationId = randomUUID();
      const unknownEventId = randomUUID();
      const unknownResult = await sendCallback({
        schema: "perpay:event:v2",
        event_id: unknownEventId,
        event_type: "PAYMENT_CONFIRMED", payment_channel: "alipay",
        financial_operation_id: operationId, confirmed_by_operation_id: operationId, order_id: randomUUID(),
        merchant_order_no: "UNKNOWN-ORDER-99",
        currency: "CNY",
        requested_amount_cents: 100,
        payable_amount_cents: 100,
        received_amount_cents: 100,
        payment_status: "CONFIRMED",
        refund_status: "NONE",
        order_version: 2,
      });
      assert.equal(unknownResult.res.status, 200);
      assert.equal(store.events().length, 1);
      assert.equal(store.events()[0].disposition, "ignored_unknown_order");

      // A future event must not be interpreted as a confirmation.
      const futureEventId = randomUUID();
      const futureResult = await sendCallback({
        schema: "perpay:event:v2",
        event_id: futureEventId,
        event_type: "FUTURE_EVENT_V99",
        order_id: randomUUID(),
        merchant_order_no: "FUTURE-ORDER-1",
        order_version: 3,
      });
      assert.equal(futureResult.res.status, 200);
      assert.deepEqual(futureResult.json, { ack: true });
      assert.equal(store.events().length, 2);
      assert.equal(store.events().find(e => e.event_id === futureEventId).disposition, "ignored_future_event");
      assert.equal(store.db.prepare("SELECT count(*) AS n FROM fulfillment_jobs").get().n, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      store.close();
    }
  });
});
