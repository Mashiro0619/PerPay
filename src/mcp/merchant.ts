// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseStrictJson } from "../http/strict-json.ts";
import { readLimitedBody } from "../infrastructure/network/limited-body.ts";
import { verifyWebhookSignature, webhookHeaders } from "../notifications/model.ts";
import { ALIPAY_CHANNEL } from "../orders/model.ts";
import { createApiRequestNonce, signApiRequest } from "../security/api-signature.ts";
import { MAX_RPC_BYTES, tool, withQuery, type McpTool } from "./protocol.ts";

export function instanceOrigin(input: string | undefined): string {
  const url = URL.parse(input ?? "");
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error("PERPAY_URL 必须是 HTTPS 来源。本机回环地址可使用 HTTP。");
  }
  return url.origin;
}

export async function responseJson(response: Response, signal: AbortSignal, limit = MAX_RPC_BYTES): Promise<unknown> {
  if (!response.body || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error("无效的服务端响应。");
  }
  const bytes = await readLimitedBody(response.body, limit, { signal, copyChunks: true });
  if (!bytes) throw new Error("服务端响应过大。");
  return parseStrictJson(bytes);
}

const merchantNumber = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const orderId = z.strictObject({ order_id: z.uuidv4() });
const orderNo = z.strictObject({ merchant_order_no: merchantNumber });
const pagination = { limit: z.int().min(1).max(100).optional(), cursor: z.string().max(512).optional() };
const eventHeaders = z.strictObject({
  site_id: z.string(), timestamp: z.int().positive(), delivery_id: z.uuidv4(), event_id: z.uuidv4(),
  attempt: z.int().positive(), signature: z.string(), body: z.string().describe("原始 UTF-8 正文，保留空白和顺序。"),
});

export function merchantTools(env: NodeJS.ProcessEnv, send: typeof fetch = fetch): McpTool[] {
  const url = instanceOrigin(env.PERPAY_URL);
  const site = env.PERPAY_SITE_ID ?? "";
  const clientId = env.PERPAY_CLIENT_ID ?? "";
  const keyId = env.PERPAY_API_KEY_ID ?? "";
  const secret = env.PERPAY_API_SECRET ?? "";
  const webhook = env.PERPAY_WEBHOOK_SECRET;
  const validId = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
  if (!validId.test(site) || !validId.test(clientId) || !z.uuidv4().safeParse(keyId).success ||
      !/^pp_api_[A-Za-z0-9_-]{43}$/.test(secret) || (webhook && !/^pp_wh_[A-Za-z0-9_-]{43}$/.test(webhook))) {
    throw new Error("请检查网站 ID、客户端 ID、API 密钥编号和完整的商户密钥。");
  }
  const sign = (method: string, target: string, body: string) => {
    const raw = Buffer.from(body);
    if (raw.length > 65_536 || (raw.length && (method !== "POST" || target !== "/api/v2/orders"))) {
      throw new Error("无效的请求正文。");
    }
    const signed = signApiRequest({ method, target, body: raw, clientId, keyId, secret,
      timestamp: String(Math.floor(Date.now() / 1000)), nonce: createApiRequestNonce() });
    return {
      "x-perpay-client-id": clientId, "x-perpay-key-id": keyId, "x-perpay-timestamp": signed.timestamp,
      "x-perpay-nonce": signed.nonce, "x-perpay-signature": signed.signature,
      ...(raw.length && { "content-type": "application/json" }),
    };
  };
  const call = async (method: string, target: string, signal: AbortSignal, payload?: unknown) => {
    signal.throwIfAborted();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const response = await send(url + target, { method, headers: sign(method, target, body),
      ...(body && { body }), redirect: "error", signal: deadline });
    const value = await responseJson(response, deadline) as { data?: { site_id?: string } | { site_id?: string }[] };
    if (response.ok) {
      const items = Array.isArray(value.data) ? value.data : [value.data];
      if (items.some(item => item?.site_id !== site)) throw new Error("网站身份不匹配。");
    }
    return { data: value, isError: !response.ok };
  };
  const tools = [
    tool("merchant_status", "核对站点身份、接单与通知状态。", z.strictObject({}), true,
      (_, signal) => call("GET", "/api/v2/system/status", signal)),
    tool("create_order", "创建真实收款订单。按原价整分填写，重试沿用业务单号和幂等键。", z.strictObject({
      merchant_order_no: merchantNumber, idempotency_key: z.string().min(1).max(256),
      product_name: z.string().min(1), amount_cents: z.int().positive(), note: z.string().nullable().optional(),
      channel: z.literal(ALIPAY_CHANNEL).optional(), expires_in_seconds: z.int().min(60).max(1800).optional(),
      notify_url: z.string().optional(), return_url: z.string().optional(),
      metadata: z.record(merchantNumber, z.string()).optional(),
    }), false, (args, signal) => call("POST", "/api/v2/orders", signal, args)),
    tool("get_order", "按 PerPay 订单 ID 查单。", orderId, true,
      (args, signal) => call("GET", "/api/v2/orders/" + args.order_id, signal)),
    tool("get_by_merchant_no", "按商户单号查单。", orderNo, true,
      (args, signal) => call("GET", "/api/v2/orders/by-merchant-no/" + args.merchant_order_no, signal)),
    tool("close_order", "按 PerPay 订单 ID 关闭未付款收银台。", orderId, false,
      (args, signal) => call("POST", "/api/v2/orders/" + args.order_id + "/actions/close", signal)),
    tool("close_by_merchant_no", "按商户单号关闭未付款收银台。", orderNo, false,
      (args, signal) => call("POST", "/api/v2/orders/by-merchant-no/" + args.merchant_order_no + "/actions/close", signal)),
    tool("list_orders", "按创建时间查询订单。", z.strictObject({ ...pagination,
      payment_status: z.enum(["UNPAID", "CONFIRMED", "DISPUTED"]).optional(),
      created_from_ms: z.int().nonnegative().optional(), created_before_ms: z.int().nonnegative().optional(),
    }), true, (args, signal) => call("GET", withQuery("/api/v2/orders", args), signal)),
    tool("list_events", "按写入顺序核对事件。首次使用 start=now 获取当前起点。", z.strictObject({ ...pagination,
      order_id: z.uuidv4().optional(), start: z.literal("now").optional(),
    }), true, (args, signal) => call("GET", withQuery("/api/v2/events", args), signal)),
    tool("get_event", "读取一份不可变的业务事件。", z.strictObject({ event_id: z.uuidv4() }), true,
      (args, signal) => call("GET", "/api/v2/events/" + args.event_id, signal)),
    tool("sign_request", "离线为即将发送的本站原生请求生成签名头。签名短期内有效，请勿公开。", z.strictObject({
      method: z.enum(["GET", "POST"]), target: z.string().startsWith("/api/v2/").max(8192),
      body: z.string().default(""),
    }), false, input => ({ data: sign(input.method, input.target, input.body) })),
  ];
  if (!webhook) return tools;
  tools.push(
    tool("verify_webhook", "离线核对签名、时钟、站点及事件编号。仍须独立核对业务订单和金额。", eventHeaders, true, input => {
      const body = Buffer.from(input.body);
      const valid = input.site_id === site && verifyWebhookSignature({
        siteId: site, timestamp: input.timestamp, deliveryId: input.delivery_id, eventId: input.event_id,
        attemptNumber: input.attempt, signature: input.signature, body, secrets: [webhook],
      });
      if (!valid) return { data: { valid: false } };
      try {
        const event = parseStrictJson(body) as Record<string, unknown>;
        return { data: { valid: event.site_id === site && event.event_id === input.event_id && event.schema === "perpay:event:v2" } };
      } catch { return { data: { valid: false } }; }
    }),
    tool("build_test_webhook", "离线生成签名测试通知，不发送请求，不包含订单。", z.strictObject({}), true, () => {
      const now = Date.now(), eventId = randomUUID();
      const body = JSON.stringify({ schema: "perpay:event:v2", event_type: "WEBHOOK_TEST",
        site_id: site, event_id: eventId, occurred_at_ms: now });
      const headers = webhookHeaders({ siteId: site, eventId, deliveryId: randomUUID(),
        timestamp: Math.floor(now / 1000), attemptNumber: 1, body: Buffer.from(body) }, webhook);
      return { data: { headers, body } };
    }),
  );
  return tools;
}
