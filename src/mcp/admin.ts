// SPDX-License-Identifier: MIT
import { z } from "zod";
import { adminScopeFor, epayTokenSecrets, nativeTokenSecrets, type AdminScope } from "../identity/admin-tokens.ts";
import { siteClientIdSchema } from "../sites/model.ts";
import { tool, withQuery, type McpTool } from "./protocol.ts";

export type AdminRequest = (path: string, init: RequestInit) => Promise<Response>;
const bySite = { site_id: siteClientIdSchema };
const revision = z.int().nonnegative();
const limit = z.int().min(1).max(100).optional();
const lookup = { q: z.string().max(128).optional(), limit };
const filters = { ...lookup, cursor: z.string().max(4096).optional(), api_client_id: siteClientIdSchema.optional() };
const nativePurpose = z.enum(nativeTokenSecrets);
const purpose = z.enum([...nativeTokenSecrets, ...epayTokenSecrets]);
const configuration = z.record(z.string(), z.unknown()).describe("完整的网站配置。须保留收款账号和未改动的策略。");
const pathFor = (site: string) => "/sites/" + site;

// Never accept an arbitrary URL, method or headers from the model. Every operation
// passes through the same authenticated HTTP handlers used by direct token clients.
function adminTool<T extends z.ZodObject>(
  scope: AdminScope, name: string, description: string, schema: T,
  command: (values: z.output<T>) => [method: "GET" | "POST" | "PUT", path: string, body?: unknown],
) {
  const definition = tool(name, description, schema, scope === "read", async (input, signal, request: AdminRequest) => {
    const [method, route, body] = command(input);
    const path = "/api/admin/v1" + route;
    if (adminScopeFor(method, path.split("?")[0]!) !== scope) throw new Error("invalid admin tool route");
    const response = await request(path, { method, signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("invalid API response");
    return { data: await response.json(), isError: !response.ok };
  });
  return { scope, definition };
}

const definitions = [
  adminTool("read", "system_status", "查看实例、查账和通知运行状态。", z.strictObject({}), () => ["GET", "/system/status"]),
  adminTool("read", "work_summary", "查看待处理数量。", z.strictObject({ site_id: siteClientIdSchema.optional() }),
    args => ["GET", (args.site_id ? pathFor(args.site_id) : "") + "/work-items/summary"]),
  adminTool("read", "list_sites", "搜索业务网站。", z.strictObject({ ...lookup, after: siteClientIdSchema.optional() }),
    query => ["GET", withQuery("/sites", query)]),
  adminTool("read", "get_site", "获取网站配置和修订号，不返回明文密钥。", z.strictObject(bySite),
    args => ["GET", pathFor(args.site_id)]),
  adminTool("read", "site_defaults", "获取新网站的默认策略。", z.strictObject({}), () => ["GET", "/settings/site-defaults"]),
  adminTool("read", "list_accounts", "获取收款账号清单和配置状态。", z.strictObject({}), () => ["GET", "/alipay-accounts"]),
  adminTool("read", "list_orders", "搜索订单，api_client_id 使用固定网站 ID。", z.strictObject({
    ...filters, payment_status: z.enum(["CONFIRMED", "UNPAID", "DISPUTED"]).optional(),
  }), query => ["GET", withQuery("/orders", query)]),
  adminTool("read", "get_order", "查看一笔订单的收款和对账详情。", z.strictObject({ order_id: z.uuidv4() }),
    args => ["GET", "/orders/" + args.order_id]),
  adminTool("read", "list_deliveries", "查看通知投递批次。", z.strictObject({
    ...filters, status: z.enum(["DEAD_LETTER", "RETRY_WAIT", "PENDING", "LEASED", "ACKNOWLEDGED"]).optional(),
  }), query => ["GET", withQuery("/webhooks/deliveries", query)]),
  adminTool("read", "get_delivery", "查看通知结果及失败原因。", z.strictObject({ delivery_id: z.uuidv4() }),
    args => ["GET", "/webhooks/deliveries/" + args.delivery_id]),

  adminTool("operate", "create_site", "创建网站时将 notifications_enabled 设为 false，备好通知密钥后再开启。重试沿用原 operation_id。", z.strictObject({
    operation_id: z.uuid(), client_id: siteClientIdSchema.optional(), configuration,
  }), args => ["POST", "/sites", args]),
  adminTool("operate", "update_site", "按当前修订号保存完整网站配置。", z.strictObject({ ...bySite, revision, configuration }),
    ({ site_id, ...body }) => ["PUT", pathFor(site_id), body]),
  adminTool("operate", "test_webhook", "向本站允许的 HTTPS 地址发测试事件，不创建订单。", z.strictObject({
    ...bySite, revision, notify_url: z.string().min(1).max(4096),
  }), ({ site_id, ...body }) => ["POST", pathFor(site_id) + "/webhooks/actions/test", body]),
  adminTool("operate", "retry_webhook", "立即重试一批等待重试的通知。", z.strictObject({ delivery_id: z.uuidv4() }),
    args => ["POST", "/webhooks/deliveries/" + args.delivery_id + "/actions/retry", {}]),

  adminTool("secrets", "view_site_secret", "敏感操作。读取指定网站的明文密钥。", z.strictObject({ ...bySite, purpose }),
    args => ["POST", pathFor(args.site_id) + "/secrets/" + args.purpose + "/actions/view", {}]),
  adminTool("secrets", "rotate_site_secret", "首次生成或轮换原生密钥，返回明文和新修订号。轮换时旧密钥默认保留 24 小时。", z.strictObject({
    ...bySite, revision, purpose: nativePurpose, grace_seconds: z.int().min(0).max(2592000).optional(),
  }), ({ site_id, purpose, ...body }) => ["POST", pathFor(site_id) + "/secrets/" + purpose + "/actions/rotate", body]),
  adminTool("secrets", "revoke_previous_key", "立即停用上一把原生密钥。", z.strictObject({ ...bySite, revision, purpose: nativePurpose }),
    args => ["POST", pathFor(args.site_id) + "/secrets/" + args.purpose + "/actions/revoke-previous", { revision: args.revision }]),
];

// Share only definitions. Authorization, request headers and cancellation are per call.
export function adminTools(scopes: readonly AdminScope[], request: AdminRequest): McpTool[] {
  return definitions.filter(entry => scopes.includes(entry.scope)).map(({ definition }) => ({
    ...definition,
    call: (input, signal) => definition.call(input, signal, request),
  }));
}
