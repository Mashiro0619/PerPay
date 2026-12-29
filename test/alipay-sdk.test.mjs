// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { SdkTransportDispatcher } from "../src/infrastructure/alipay/sdk-dispatcher.ts";
import { ACCOUNT_LOG_QUERY_PATH } from "../src/infrastructure/alipay/types.ts";

// Keep the real-SDK contract harness in the normal backend test suite.
import "../scripts/validation/alipay-sdk/provider.test.mjs";

test("cancellation between SDK headers and data keeps evidence without forwarding bytes", async () => {
  for (const pause of [false, true]) {
    const controller = new AbortController();
    const reply = {
      status: 200,
      headers: { "alipay-timestamp": "1", "alipay-nonce": "n", "alipay-signature": "s" },
      body: Buffer.from("{}"),
    };
    const dispatcher = new SdkTransportDispatcher({
      transport: { request: async () => reply },
      signal: controller.signal,
      requestId: "cancel",
      timeoutMilliseconds: 1000,
    });
    const events = [];
    dispatcher.dispatch({
      method: "GET",
      origin: "https://openapi.alipay.com",
      path: ACCOUNT_LOG_QUERY_PATH,
      headers: { "alipay-request-id": "cancel" },
    }, {
      onConnect() {},
      onHeaders(_status, _headers, resume) {
        events.push("headers");
        queueMicrotask(() => {
          if (pause) resume();
          controller.abort();
        });
        return !pause;
      },
      onData() { events.push("data"); },
      onComplete() { events.push("complete"); },
      onError(error) { events.push(error.cause.code); },
    });
    await dispatcher.close();
    assert.deepEqual(events, ["headers", "transport_cancelled"]);
    assert.deepEqual(Buffer.from(dispatcher.response.body), reply.body);
  }
});
