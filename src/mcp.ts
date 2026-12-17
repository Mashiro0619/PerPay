// SPDX-License-Identifier: MIT
import { once } from "node:events";
import { instanceOrigin, merchantTools, responseJson } from "./mcp/merchant.ts";
import {
  decodeRpc, dispatchRpc, MAX_RPC_BYTES, parseFailure, type RpcId,
} from "./mcp/protocol.ts";

type Message = NonNullable<ReturnType<typeof decodeRpc>>;

function adminProxy(env: NodeJS.ProcessEnv) {
  const endpoint = instanceOrigin(env.PERPAY_URL) + "/mcp";
  const token = env.PERPAY_ADMIN_TOKEN;
  if (!token || !/^pp_adm_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("请配置 PERPAY_ADMIN_TOKEN。");
  return async (message: Message, bytes: Buffer, signal: AbortSignal) => {
    const meta = message.params._meta as Record<string, unknown> | undefined;
    const version = meta?.["io.modelcontextprotocol/protocolVersion"];
    const headers = new Headers({
      "content-type": "application/json", accept: "application/json, text/event-stream",
      authorization: "Bearer " + token,
    });
    if (typeof version === "string") {
      headers.set("mcp-protocol-version", version);
      headers.set("mcp-method", message.method);
      if (message.method === "tools/call") headers.set("mcp-name", String(message.params.name));
    }
    const response = await fetch(endpoint, { method: "POST", headers, body: new Uint8Array(bytes),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), redirect: "error" });
    if (response.status === 202 || message.id === undefined) {
      await response.body?.cancel();
      return null;
    }
    const data = await responseJson(response, 4 * 1024 * 1024) as { jsonrpc?: string; id?: RpcId };
    if (data.jsonrpc === "2.0" && data.id === message.id) return data;
    return { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "管理接口返回 HTTP " + response.status } };
  };
}

async function main() {
  const [option, mode, ...extra] = process.argv.slice(2);
  if (option !== "--mode" || !["admin", "merchant"].includes(mode ?? "") || extra.length) {
    throw new Error("用法 node dist/mcp.js --mode admin 或 --mode merchant");
  }
  const proxy = mode === "admin" ? adminProxy(process.env) : null;
  const tools = proxy ? [] : merchantTools(process.env);
  const active = new Map<RpcId, AbortController>();
  const pending = new Set<Promise<void>>();
  const send = async (value: unknown) => {
    if (value && !process.stdout.write(JSON.stringify(value) + "\n")) await once(process.stdout, "drain");
  };
  async function handle(bytes: Buffer) {
    const message = decodeRpc(bytes);
    if (!message) return send(parseFailure(message === undefined).message);
    const { method, id, params } = message;
    if (id === undefined && method === "notifications/cancelled") {
      active.get(params.requestId as RpcId)?.abort();
      return;
    }
    if (id !== undefined && active.has(id)) return send(parseFailure(false).message);
    const controller = new AbortController();
    if (id !== undefined) active.set(id, controller);
    try {
      const response = proxy ? await proxy(message, bytes, controller.signal)
        : (await dispatchRpc(message, tools, controller.signal)).message;
      if (!controller.signal.aborted) await send(response);
    } catch {
      if (id !== undefined && !controller.signal.aborted) {
        await send({ jsonrpc: "2.0", id, error: { code: -32603, message: "无法完成请求，请检查服务连接和凭据。" } });
      }
    } finally {
      if (id !== undefined) active.delete(id);
    }
  }

  // Frame on bytes. Bound even an unterminated line and keep stdout protocol-only.
  let line: Buffer[] = [], length = 0;
  for await (const raw of process.stdin) {
    const chunk = Buffer.from(raw);
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? undefined : end);
      length += part.length;
      if (length <= MAX_RPC_BYTES) line.push(part);
      if (end < 0) break;
      if (length > MAX_RPC_BYTES) await send(parseFailure(false).message);
      else if (length > 0) {
        const task = handle(Buffer.concat(line)).finally(() => pending.delete(task));
        pending.add(task);
        if (pending.size >= 8) await Promise.race(pending);
      }
      line = [];
      length = 0;
      start = end + 1;
    }
  }
  if (length > MAX_RPC_BYTES) await send(parseFailure(false).message);
  else if (length) await handle(Buffer.concat(line));
  await Promise.all(pending);
}

if (import.meta.main) {
  main().catch(error => {
    const reason = error instanceof Error && /^(请检查|请配置|用法|PERPAY_URL)/.test(error.message) ? error.message : "MCP 服务无法运行。";
    process.stderr.write(reason + "\n");
    process.exitCode = 1;
  });
}
