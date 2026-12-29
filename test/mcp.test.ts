// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { serve } from "@hono/node-server";
import { createApp } from "../src/http/app.ts";
import { AdminTokens } from "../src/identity/admin-tokens.ts";
import { merchantTools } from "../src/mcp/merchant.ts";
import { adminTools } from "../src/mcp/admin.ts";
import { MAX_RPC_BYTES, MODERN_VERSION } from "../src/mcp/protocol.ts";
import { createSitePaymentFixture } from "./site-payment-fixture.ts";

const meta = { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
  "io.modelcontextprotocol/clientInfo": { name: "integration-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {} };
function rpc(method: string, params = {}, id: number | string = 1) {
  return { jsonrpc: "2.0", id, method, params };
}
const init = rpc("initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "test", version: "1" }, capabilities: {} });
const call = (name: string, args = {}) => rpc("tools/call", { name, arguments: args });
const audit = { actorId: "admin" };

async function fixture() {
  const f = await createSitePaymentFixture();
  const healthy = () => ({ enabled: true, state: "healthy" as const, inFlight: false, lastAttemptAt: f.now(),
    lastSuccessAt: f.now(), lastErrorCode: null, consecutiveFailures: 0 });
  const app = createApp({ ...f, startedAt: new Date(), clock: f.now, ledgerHealth: healthy,
    reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }) });
  const tokens = new AdminTokens(f.database, f.now);
  const read = tokens.create({ name: "MCP read", scopes: ["read"], expires_at: f.now() + 60_000 }, audit)!;
  const full = tokens.create({ name: "MCP full", scopes: ["read", "operate", "secrets"], expires_at: f.now() + 60_000 }, audit)!;
  const site = f.createSite("MCP demo");
  const post = (input: unknown, token = read.token, extra: Record<string, string> = {}) => app.request("/mcp", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json",
      accept: "application/json, text/event-stream", ...extra }, body: typeof input === "string" ? input : JSON.stringify(input),
  });
  const invoke = async (...params: Parameters<typeof post>) => {
    const response = await post(...params);
    const envelope = JSON.parse(await response.text());
    assert.equal(envelope.jsonrpc, "2.0");
    return envelope;
  };
  return { ...f, app, tokens, read, full, site, post, invoke };
}

describe("PerPay MCP", () => {
  it("keeps each request and cancellation signal local to its scoped tool calls", async () => {
    const requests = ["first", "second"].map(actor => {
      const controller = new AbortController();
      const tools = adminTools(["read"], async (_path, init) => {
        assert.equal(init.signal, controller.signal);
        return Response.json({ actor });
      });
      return { controller, tool: tools.find(tool => tool.name === "list_sites")! };
    });
    const results = await Promise.all(requests.map(({ tool, controller }) => tool.call({}, controller.signal)));
    assert.deepEqual(results.map(result => result.data), [{ actor: "first" }, { actor: "second" }]);
  });

  it("stops reading discarded merchant responses even when the transport ignores cancellation", async () => {
    const controller = new AbortController();
    let calls = 0;
    let cancellations = 0;
    const tools = merchantTools({
      PERPAY_URL: "http://127.0.0.1", PERPAY_CLIENT_ID: "sample", PERPAY_SITE_ID: "sample",
      PERPAY_API_KEY_ID: randomUUID(), PERPAY_API_SECRET: "pp_api_" + "A".repeat(43),
    }, async () => {
      calls++;
      const body = new ReadableStream<Uint8Array>({
        pull(stream) {
          controller.abort();
          stream.enqueue(Buffer.from('{"data":{"site_id":"sample"}}'));
        },
        cancel() { cancellations++; },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { "content-type": calls === 1 ? "text/plain" : "application/json" } });
    });
    const status = tools.find(tool => tool.name === "merchant_status")!;
    await assert.rejects(status.call({}, controller.signal), /无效的服务端响应/);
    await assert.rejects(status.call({}, controller.signal), { name: "AbortError" });
    await assert.rejects(status.call({}, controller.signal), { name: "AbortError" });
    assert.equal(calls, 2);
    assert.equal(cancellations, 2);
  });

  it("exposes no instance data in integration documents and requires a valid administrative token on HTTP", async () => {
    const f = await fixture();
    try {
      for (const path of ["/llms.txt", "/llms-full.txt"]) {
        const response = await f.app.request(path);
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type")!, /text\/plain/);
        const text = await response.text();
        assert.ok(text.includes("PerPay") && !text.includes(f.site.clientId) && !text.includes(f.read.token));
      }
      assert.equal((await f.post(init, "")).status, 401);
      assert.equal((await f.post(init, f.read.token, { origin: "https://untrusted.example" })).status, 403);
      assert.equal((await f.app.request("/mcp", { headers: { authorization: "Bearer " + f.read.token } })).status, 405);
      assert.equal((await f.post("{")).status, 400);
      assert.equal((await f.post([init])).status, 400);
      assert.equal((await f.post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
      const legacy = await f.invoke(init);
      assert.equal(legacy.result.protocolVersion, "2025-11-25");
      const discovery = rpc("server/discover", { _meta: meta });
      const headers = { "mcp-protocol-version": MODERN_VERSION, "mcp-method": "server/discover" };
      const modern = await f.invoke(discovery, f.read.token, headers);
      assert.ok(modern.result.supportedVersions.includes(MODERN_VERSION));
      const q = rpc("tools/call", { _meta: meta, name: "list_sites", arguments: {} });
      assert.equal((await f.post(q, f.read.token, headers)).status, 400);
      const modernResult = await f.invoke(q, f.read.token, { ...headers, "mcp-method": "tools/call", "mcp-name": "list_sites" });
      assert.equal(modernResult.result.resultType, "complete");
      assert.ok(modernResult.result.structuredContent.data.some((row: { client_id: string }) => row.client_id === f.site.clientId));
      f.tokens.revoke(f.read.record.token_id, audit);
      assert.equal((await f.post(init)).status, 401);
    } finally { f.close(); }
  });

  it("limits tool discovery and execution by scope and never grants a raw HTTP proxy", async () => {
    const f = await fixture();
    try {
      const names = async (token: string) => {
        const envelope = await f.invoke(rpc("tools/list"), token);
        return envelope.result.tools.map((t: { name: string }) => t.name) as string[];
      };
      const readTools = await names(f.read.token), all = await names(f.full.token);
      assert.ok(readTools.includes("get_site") && !readTools.includes("view_site_secret") && !readTools.includes("create_site"));
      assert.ok(all.includes("view_site_secret") && all.includes("create_site"));
      const args = { site_id: f.site.clientId, purpose: "api_secret", revision: 0 };
      for (const name of ["restore", "confirm_order", "reverse_payment", "delete_site", "create_token", "http_request"]) {
        assert.ok(!all.includes(name));
        assert.equal((await f.invoke(call(name), f.full.token)).error.code, -32602);
      }
      assert.equal((await f.invoke(call("rotate_site_secret", args))).error.code, -32602);
      assert.equal((await f.post({ jsonrpc: "2.0", method: "tools/call", params: { name: "rotate_site_secret", arguments: args } }, f.full.token)).status, 400);
      assert.equal(f.sites.get(f.site.clientId)?.revision, 0);
      const rotation = await f.invoke(call("rotate_site_secret", args), f.full.token);
      assert.equal(rotation.result.isError, false);
      assert.match(rotation.result.structuredContent.data.secret, /^pp_api_/);
      assert.equal(f.sites.get(f.site.clientId)?.revision, 1);
      const invalid = await f.invoke(call("get_site", { site_id: "default/../../tokens" }));
      assert.equal(invalid.result.isError, true);
      assert.equal(invalid.result.structuredContent.code, "invalid_arguments");
    } finally { f.close(); }
  });

  it("runs the admin and merchant stdio clients against a loopback server and checks offline signatures", async () => {
    const f = await fixture();
    const ready = Promise.withResolvers<string>();
    const server = serve({ fetch: f.app.fetch, hostname: "127.0.0.1", port: 0 }, info => ready.resolve("http://127.0.0.1:" + info.port));
    const url = await ready.promise;
    const api = f.sites.rotateSecret(f.site.clientId, "api_secret", 0, audit);
    const hook = f.sites.rotateSecret(f.site.clientId, "webhook_secret", 1, audit);
    const env = { PERPAY_URL: url, PERPAY_ADMIN_TOKEN: f.read.token, PERPAY_SITE_ID: f.site.clientId,
      PERPAY_CLIENT_ID: f.site.clientId, PERPAY_API_KEY_ID: api.keyId!, PERPAY_API_SECRET: api.secret, PERPAY_WEBHOOK_SECRET: hook.secret };
    try {
      for (const mode of ["admin", "merchant"]) {
        const child = spawn(process.execPath, ["src/mcp.ts", "--mode", mode], {
          env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: 30_000,
        });
        const closed = once(child, "close");
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        const read = async () => {
          const line = await lines.next();
          assert.equal(line.done, false);
          assert.ok(!line.value.includes(api.secret) && !line.value.includes(hook.secret) && !line.value.includes(f.read.token));
          return JSON.parse(line.value);
        };
        const invoke = (body: object) => {
          child.stdin.write(JSON.stringify(body) + "\n");
          return read();
        };
        try {
          assert.equal((await invoke(init)).result.serverInfo.name, "perpay");
          const names = (await invoke(rpc("tools/list"))).result.tools.map((t: {name: string}) => t.name) as string[];
          if (mode === "admin") {
            assert.ok(names.includes("list_sites") && !names.includes("create_order"));
            const sites = (await invoke(call("list_sites"))).result.structuredContent.data;
            assert.ok(sites.some((s: {client_id: string}) => s.client_id === f.site.clientId));
            continue;
          }
          assert.ok(names.includes("list_events") && !names.includes("list_sites"));
          const ping = JSON.stringify(rpc("ping", {}, "跨块"));
          const exact = ping + " ".repeat(MAX_RPC_BYTES - Buffer.byteLength(ping));
          child.stdin.write(exact + "\n");
          assert.equal((await read()).id, "跨块");
          child.stdin.write(exact + " \n\n" + ping + "\r\n");
          assert.equal((await read()).error.code, -32600);
          assert.equal((await read()).id, "跨块");
          const status = (await invoke(call("merchant_status"))).result;
          assert.equal(status.structuredContent.data.site_id, f.site.clientId);
          const no = randomUUID();
          const created = (await invoke(call("create_order", { merchant_order_no: no, idempotency_key: no, amount_cents: 8000, product_name: "本机联调" }))).result;
          assert.equal(created.structuredContent.data.requested_amount_cents, 8000);
          const signed = (await invoke(call("sign_request", { method: "GET", target: "/api/v2/orders" }))).result;
          const response = await fetch(url + "/api/v2/orders", { headers: signed.structuredContent });
          assert.equal(response.status, 200);
          const built = (await invoke(call("build_test_webhook"))).result.structuredContent;
          const h = (key: string) => built.headers["x-perpay-webhook-" + key];
          const args = { site_id: h("site-id"), delivery_id: h("delivery-id"), event_id: h("event-id"),
            signature: h("signature"), timestamp: Number(h("timestamp")), attempt: 1, body: built.body };
          assert.equal((await invoke(call("verify_webhook", args))).result.structuredContent.valid, true);
          assert.equal((await invoke(call("verify_webhook", { ...args, body: args.body + " " }))).result.structuredContent.valid, false);
          child.stdin.end(ping);
          assert.equal((await read()).id, "跨块");
        } finally {
          if (!child.stdin.writableEnded) child.stdin.end();
          assert.equal((await closed)[0], 0);
        }
      }
    } finally {
      if ("closeAllConnections" in server) server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      f.close();
    }
  });
});
