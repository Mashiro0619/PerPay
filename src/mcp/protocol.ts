// SPDX-License-Identifier: MIT
import { z } from "zod";
import { parseStrictJson } from "../http/strict-json.ts";
import { APP_VERSION } from "../version.ts";

export const MODERN_VERSION = "2026-07-28";
const legacyVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const serverInfo = { name: "perpay", version: APP_VERSION };
const capabilities = { tools: {} };
export const MAX_RPC_BYTES = 256 * 1024;

type JsonObject = Record<string, unknown>;
export type RpcId = number | string;
export type RpcReply = { status: number; message: JsonObject | null };
export type ToolResult = { data: unknown; isError?: boolean };
export interface McpTool<Context = void> {
  name: string;
  description: string;
  inputSchema: JsonObject;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  call: (input: unknown, signal: AbortSignal, context: Context) => Promise<ToolResult>;
}

export function tool<T extends z.ZodObject, Context = void>(
  name: string, description: string, schema: T, readOnly: boolean,
  run: (input: z.output<T>, signal: AbortSignal, context: Context) => ToolResult | Promise<ToolResult>,
): McpTool<Context> {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  return {
    name, description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly },
    async call(input, signal, context) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        const fields = parsed.error.issues.slice(0, 10).map(issue => issue.path.join(".") || "arguments");
        return { isError: true, data: { code: "invalid_arguments", fields } };
      }
      return run(parsed.data, signal, context);
    },
  };
}

const object = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
function failure(id: RpcId | null, code: number, message: string, status = 400, data?: JsonObject): RpcReply {
  return { status, message: { jsonrpc: "2.0", id, error: { code, message, ...(data && { data }) } } };
}

export function decodeRpc(bytes: Buffer) {
  try {
    const raw = parseStrictJson(bytes);
    if (!object(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string" ||
        ("params" in raw && !object(raw.params)) || "result" in raw || "error" in raw ||
        ("id" in raw && typeof raw.id !== "string" && !Number.isSafeInteger(raw.id))) return null;
    return { method: raw.method, id: raw.id as RpcId | undefined, params: (raw.params ?? {}) as JsonObject };
  } catch { return undefined; }
}

export function parseFailure(invalidJson: boolean): RpcReply {
  return invalidJson ? failure(null, -32700, "Parse error") : failure(null, -32600, "Invalid Request");
}

type Message = NonNullable<ReturnType<typeof decodeRpc>>;

export async function dispatchRpc(message: Message, tools: readonly McpTool[], signal: AbortSignal, headers?: Headers): Promise<RpcReply> {
  const { id, method, params } = message;
  const meta = object(params._meta) ? params._meta : {};
  const version = meta["io.modelcontextprotocol/protocolVersion"];
  const header = headers?.get("mcp-protocol-version");
  const modern = version !== undefined || header === MODERN_VERSION || method === "server/discover";
  const missing = () => failure(id ?? null, -32602, "Invalid params", modern ? 400 : 200);
  if (modern) {
    if (version !== MODERN_VERSION) {
      return failure(id ?? null, -32022, "Unsupported protocol version", 400, { supported: [MODERN_VERSION, ...legacyVersions] });
    }
    if (!object(meta["io.modelcontextprotocol/clientInfo"]) || !object(meta["io.modelcontextprotocol/clientCapabilities"])) return missing();
    if (headers && (header !== version || headers.get("mcp-method") !== method ||
        (method === "tools/call" && headers.get("mcp-name") !== params.name))) {
      return failure(id ?? null, -32020, "Header mismatch");
    }
  } else if (header && !legacyVersions.includes(header)) {
    return failure(id ?? null, -32022, "Unsupported protocol version", 400, { supported: [MODERN_VERSION, ...legacyVersions] });
  }
  if (id === undefined) {
    // Never execute a tool carried in a notification.
    return method.startsWith("notifications/") ? { status: 202, message: null } : parseFailure(false);
  }
  const reply = (value: JsonObject): RpcReply => ({ status: 200,
    message: { jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...value } : value } });
  if (method === "server/discover") {
    return reply({ supportedVersions: [MODERN_VERSION, ...legacyVersions], capabilities,
      _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
  }
  if (!modern && method === "initialize") {
    if (typeof params.protocolVersion !== "string" || !object(params.clientInfo) || !object(params.capabilities)) return missing();
    return reply({ protocolVersion: legacyVersions.includes(params.protocolVersion) ? params.protocolVersion : legacyVersions[0],
      capabilities, serverInfo });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") {
    if (params.cursor != null) return missing();
    return reply({ tools: tools.map(({ call: _, ...definition }) => definition) });
  }
  if (method !== "tools/call") return failure(id, -32601, "Method not found", modern ? 404 : 200);
  const selected = tools.find(t => t.name === params.name);
  if (!selected || (params.arguments !== undefined && !object(params.arguments))) return missing();
  try {
    const outcome = await selected.call(params.arguments ?? {}, signal);
    return reply({ content: [{ type: "text", text: JSON.stringify(outcome.data) }],
      ...(object(outcome.data) ? { structuredContent: outcome.data } : {}), isError: outcome.isError === true });
  } catch {
    return reply({ isError: true, content: [{ type: "text", text: signal.aborted ? "操作已取消" : "调用失败。写入结果不明时请先查询当前状态。" }] });
  }
}

export function withQuery(path: string, values: Record<string, string | number | boolean | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) params.set(key, String(value));
  return path + (params.size ? "?" + params.toString() : "");
}
