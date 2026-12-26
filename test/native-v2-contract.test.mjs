// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { createOrderRequestSchema, digestIdempotencyKey, fingerprintCreateOrderRequest, fingerprintOrderReturnUrl } from "../src/orders/model.ts";
import { serializeWebhookBodyV2 } from "../src/orders/native.ts";

const directory = new URL("../docs/development/native-v2/", import.meta.url);
const read = (name) => readFileSync(new URL(name, directory), "utf8");
const spec = parse(read("../../../openapi.yaml"));
const { site, vectors } = JSON.parse(read("signature-vectors.json"));
const hook = spec.webhooks.perpayPayment.post;
const json = (content) => content["application/json"];
const vector = (label) => vectors.find((item) => item.label === label);

test("preserves the request identity of v2 orders created before a server upgrade", () => {
  // Baseline 9db08295. A client can resend the original request after the
  // server has been upgraded but before it has received a create response.
  const order = createOrderRequestSchema.parse(JSON.parse(vector("create").body));
  assert.equal(digestIdempotencyKey("default", order.idempotency_key),
    "3ba347386b15b470fb7aee4d141fabb75fbcedf37d269775d72202306e15d973");
  assert.equal(fingerprintCreateOrderRequest(order, 2),
    "d8ff1170b7e48cac8aa0ad84aba9939d0dfd7f80fb6450607e4793770ab7db3b");
  assert.equal(fingerprintOrderReturnUrl(order.return_url),
    "8caed75d1a75195555e1dd1f0864c109be1a6d1521facbfa682812459e5ed00c");
});

test("reconstructs the original webhook v2 bytes for historical attempt digests", () => {
  // The public signing vectors allow arbitrary JSON order. These digests pin
  // the actual server's serialization of the same facts at 1aa1da78.
  const digests = {
    paid: "af89c6c1d1e606e979f690d1db6be57f49eec4264585ca7c6f3cd8c30e61fa4d",
    disputed: "92bd266e2e8399f7b9eaccbc50fb7a58847793628b6d2ca9d01929e00f2f8108",
    reconfirmed: "ec6a6f28e80c13c7877b07fd0bdc3a074d4bc666fd2f32615fd1ee713ba5fd64",
  };
  for (const [label, digest] of Object.entries(digests)) {
    const event = JSON.parse(vector(label).body);
    const row = {
      event_id: event.event_id, event_type: event.event_type, order_id: event.order_id, client_id: event.site_id,
      created_at: event.occurred_at_ms, aggregate_version: event.order_version, financial_operation_id: event.financial_operation_id,
      reverses_operation_id: event.reverses_operation_id ?? null, occurred_at: event.paid_at_ms,
      occurred_at_precision_ms: event.paid_at_precision_ms, alipay_order_no: event.alipay_order_no,
      metadata_json: JSON.stringify(event.metadata), payload_json: JSON.stringify(event),
    };
    assert.equal(createHash("sha256").update(serializeWebhookBodyV2(row)).digest("hex"), digest, label);
  }
});

function resolve(value) {
  if (!value.$ref) return value;
  assert.ok(value.$ref.startsWith("#/"), value.$ref);
  const result = value.$ref.slice(2).split("/").reduce((obj, name) => obj[name], spec);
  assert.ok(result, value.$ref);
  return result;
}

// Verify the original UTF-8 bytes and the headers a generated client will see.
function verify(sample, fields, keys, scheme, parameters) {
  const required = parameters.map(resolve).filter((p) => p.in === "header" && p.required);
  const actual = Object.keys(sample.headers).filter((name) => name.startsWith("x-perpay-"));
  const declared = [...required.map((p) => p.name), scheme.name].map((name) => name.toLowerCase());
  assert.deepEqual(actual.sort(), declared.sort(), sample.label);
  for (const p of required) {
    assert.match(sample.headers[p.name.toLowerCase()], new RegExp(resolve(p.schema).pattern), p.name);
  }
  const digest = createHash("sha256").update(sample.body, "utf8").digest("hex");
  assert.equal(digest, sample.sha256, sample.label);
  const material = [...fields, digest].join("\n");
  assert.equal(material, sample.material, sample.label);
  const expected = keys.map((key) => "v2=" + createHmac("sha256", key).update(material, "utf8").digest("hex"));
  const header = sample.headers[scheme.name.toLowerCase()];
  assert.match(header, new RegExp(scheme["x-pattern"]));
  assert.deepEqual(header.split(/, */).sort(), expected.sort(), sample.label);
}

test("Native v2 allows loopback HTTP checkout links only for local instances, never for merchant callbacks", () => {
  const checkout = new RegExp(spec.components.schemas.NativeCheckout.properties.checkout_url.pattern);
  const merchant = new RegExp(spec.components.schemas.NativeMerchantUrl.pattern);
  const path = "/checkout/pct1_" + "x".repeat(43);
  assert.match("https://pay.example.test" + path, checkout);
  for (const host of ["localhost", "127.0.0.1", "127.10.0.2", "[::1]"]) {
    assert.match("http://" + host + ":6190" + path, checkout);
    assert.doesNotMatch("http://" + host + ":6190/callback", merchant);
  }
  for (const host of ["pay.example.test", "localhost.example.test", "127.0.0.1.example.test", "127.260.0.1"]) {
    assert.doesNotMatch("http://" + host + path, checkout);
  }
});

test("Native v2 vectors cover every operation and sign the transmitted target and body", () => {
  const { nativeHmac } = spec.components.securitySchemes;
  const covered = new Set();
  const routes = Object.entries(spec.paths).filter(([path]) => path.startsWith("/api/v2/")).flatMap(([path, item]) =>
    Object.keys(item).filter((method) => ["post", "get"].includes(method)).map((method) => ({
      path, item, method: method.toUpperCase(), operation: item[method],
    })),
  );
  for (const v of vectors.filter((x) => x.kind === "api")) {
    const [target, query] = v.target.split("?");
    const matches = routes.filter(({ method, path }) =>
      method === v.method && new RegExp("^" + path.replace(/\{[^}]+\}/g, "[^/]+") + "$").test(target),
    );
    assert.equal(matches.length, 1, v.label);
    const { item, operation } = matches[0];
    covered.add(operation.operationId);
    assert.deepEqual(operation.security ?? spec.security, [{ nativeHmac: [] }]);
    const parameters = [...(item.parameters ?? []), ...(operation.parameters ?? [])];
    for (const name of new URLSearchParams(query).keys()) {
      assert.ok(parameters.map(resolve).some((p) => p.in === "query" && p.name === name), name);
    }
    assert.equal(Boolean(v.body), Boolean(operation.requestBody), v.label);
    const h = v.headers;
    assert.equal(h["x-perpay-client-id"], site.client_id);
    assert.equal(h["x-perpay-key-id"], site.key_id);
    verify(v, ["perpay:api:v2", site.client_id, site.key_id, h["x-perpay-timestamp"],
      h["x-perpay-nonce"], v.method, v.target], [site.api], nativeHmac, parameters);
  }
  assert.equal(covered.size, routes.length);
  assert.equal(covered.size, 9);
  assert.ok(!Object.keys(spec.paths).some((path) => path.startsWith("/api/v1/")));
  const closed = json(resolve(spec.components.responses.NativeClosedOrder).content).example.data;
  const current = json(resolve(spec.components.responses.NativeCurrentOrder).content).example.data;
  assert.notEqual(closed.order_id, current.order_id);
  assert.notEqual(closed.merchant_order_no, current.merchant_order_no);
  assert.equal(vector("closeById").target, `/api/v2/orders/${closed.order_id}/actions/close`);
  assert.equal(vector("closeByNo").target, `/api/v2/orders/by-merchant-no/${closed.merchant_order_no}/actions/close`);
  assert.match(vector("encodedQuery").target, /%43ONFIRMED/);
  assert.deepEqual(JSON.parse(vector("create").body), JSON.parse(vector("sameJson").body));
  assert.notEqual(vector("create").sha256, vector("sameJson").sha256);
});

test("Webhook v2 signs the source, attempt and immutable event with one or both keys", () => {
  const { webhookHmac } = spec.components.securitySchemes;
  const { examples } = json(hook.requestBody.content);
  assert.deepEqual(hook.security, [{ webhookHmac: [] }]);
  for (const v of vectors.filter((x) => x.kind === "webhook")) {
    const event = JSON.parse(v.body);
    const header = (name) => v.headers["x-perpay-webhook-" + name];
    assert.equal(event.schema, "perpay:event:v2");
    assert.equal(event.site_id, site.site_id);
    assert.equal(header("site-id"), event.site_id);
    assert.equal(header("event-id"), event.event_id);
    const dual = v.label === "manual" || v.label === "disputed";
    verify(v, ["perpay:webhook:v2", site.site_id, header("timestamp"), header("delivery-id"),
      event.event_id, header("attempt")], dual ? [site.wh, site.previous] : [site.wh], webhookHmac, hook.parameters);
  }
  for (const [label, name] of [["paid", "confirmed"], ["disputed", "disputed"], ["test", "diagnostic"]]) {
    assert.deepEqual(JSON.parse(vector(label).body), examples[name].value);
  }
  const delivery = (label) => vector(label).headers["x-perpay-webhook-delivery-id"];
  assert.equal(vector("paid").body, vector("retry").body);
  assert.equal(vector("paid").body, vector("manual").body);
  assert.equal(delivery("paid"), delivery("retry"));
  assert.notEqual(delivery("paid"), delivery("manual"));
  assert.equal(vector("retry").headers["x-perpay-webhook-attempt"], "2");
  assert.equal(vector("manual").headers["x-perpay-webhook-attempt"], "1");
  assert.deepEqual(json(hook.responses["200"].content).example, { ack: true });
});

test("the discounted order, lookup and event examples agree on money and reversal identity", () => {
  const post = spec.paths["/api/v2/orders"].post;
  const request = json(post.requestBody.content).example;
  const created = json(resolve(post.responses["201"]).content).example.data;
  const current = json(resolve(post.responses["200"]).content).example.data;
  const summary = json(spec.paths["/api/v2/orders"].get.responses["200"].content).example.data[0];
  assert.ok(spec.components.schemas.NativeOrderFacts.required.includes("payment_channel"));
  assert.equal(summary.payment_channel, "alipay");
  assert.equal(summary.order_id, created.order_id);
  const [paid, disputed, reconfirmed] = ["paid", "disputed", "reconfirmed"].map((label) =>
    JSON.parse(vector(label).body),
  );
  const guide = read("README.md").match(/^```json\r?\n([\s\S]*?)\r?\n```/m);
  assert.ok(guide, "missing example order in the merchant guide");
  assert.deepEqual(request, JSON.parse(guide[1]));
  assert.deepEqual(request, JSON.parse(vector("create").body));
  for (const snapshot of [created, current, paid, disputed, reconfirmed]) {
    assert.equal(snapshot.payment_channel, summary.payment_channel);
    assert.equal(snapshot.site_id, site.site_id);
    assert.equal(snapshot.order_id, created.order_id);
    assert.equal(snapshot.merchant_order_no, request.merchant_order_no);
    assert.equal(snapshot.requested_amount_cents, request.amount_cents);
    assert.equal(snapshot.payable_amount_cents, request.amount_cents - 1);
    assert.deepEqual(snapshot.metadata, request.metadata);
  }
  assert.equal(created.received_amount_cents, null);
  assert.equal(current.checkout.checkout_url, null);
  assert.equal(current.received_amount_cents, paid.payable_amount_cents);
  assert.equal(current.order_version, paid.order_version);
  assert.equal(current.confirmed_by_operation_id, paid.financial_operation_id);
  assert.equal(disputed.reverses_operation_id, paid.financial_operation_id);
  assert.equal(disputed.confirmed_by_operation_id, null);
  assert.notEqual(reconfirmed.financial_operation_id, paid.financial_operation_id);
  assert.equal(reconfirmed.confirmed_by_operation_id, reconfirmed.financial_operation_id);
  assert.ok(paid.order_version < disputed.order_version && disputed.order_version < reconfirmed.order_version);
  assert.equal(new Set([paid.event_id, disputed.event_id, reconfirmed.event_id]).size, 3);
});
