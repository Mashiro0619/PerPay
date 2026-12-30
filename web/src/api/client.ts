import { isReadOnlyDemo } from "../demo-mode";
import { setSystemName } from "../branding";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import { isSameOriginUrl } from "@/lib/origin";
import { client } from "./generated/client.gen";
import type { ErrorEnvelope } from "./generated/types.gen";
import { apiErrorMessage } from "../lib/api-errors";
import { userIsAttending } from "../lib/user-activity";

export * as api from "./generated/sdk.gen";
export type * from "./generated/types.gen";

export const sessionKey = ["session"] as const;
let sessionGeneration = 0;
let sessionController = startRequestSession();
let loggingOut = false;
const requests = new WeakMap<Request, { generation: number; path: string; followsSession: boolean }>();
const mutationGenerations = new WeakMap<object, number>();
let restoreSessionHold: string | null = null;
const restoreSessionListeners = new Set<() => void>();

export function getRestoreSessionHold(): string | null {
  return restoreSessionHold;
}

export function subscribeRestoreSessionHold(listener: () => void): () => void {
  restoreSessionListeners.add(listener);
  return () => { restoreSessionListeners.delete(listener); };
}

export function setRestoreSessionHold(operationId: string | null): void {
  if (restoreSessionHold === operationId) return;
  restoreSessionHold = operationId;
  if (operationId !== null) {
    // Ignore the pre-restore identity until the session observer is enabled again.
    const filter = { queryKey: sessionKey, exact: true };
    void queryClient.cancelQueries(filter);
    void queryClient.invalidateQueries({ ...filter, refetchType: "none" });
  }
  for (const listener of restoreSessionListeners) listener();
}

export function getSessionRequestGeneration(): number {
  return sessionGeneration;
}

export function setLoggingOut(active: boolean): void {
  loggingOut = active;
}

export function invalidateSessionRequests(): void {
  setRestoreSessionHold(null);
  sessionGeneration += 1;
  const previous = sessionController;
  sessionController = startRequestSession();
  previous.abort();
}

function requireCurrentGeneration(generation: number | undefined): void {
  if (generation !== sessionGeneration) throw new DOMException("管理员会话已变化，已忽略旧请求结果。", "AbortError");
}

export function readCsrfToken(cookie = document.cookie): string | null {
  const cookies = new Map(cookie.split(";").map((part) => {
    const separator = part.indexOf("=");
    return [part.slice(0, separator).trim(), part.slice(separator + 1)];
  }));
  const value = cookies.get("__Host-perpay_csrf") ?? cookies.get("perpay_csrf");
  if (!value) return null;
  try { return decodeURIComponent(value); } catch { return null; }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryAfter: number | null;
  readonly fields: Readonly<Record<string, string>>;

  constructor(response: Response | undefined, payload: unknown) {
    const envelope = payload as Partial<ErrorEnvelope> | null | undefined;
    const detail = envelope && typeof envelope === "object" ? envelope.error : undefined;
    const message = apiErrorMessage(detail?.code, detail?.message, response?.status);
    super(message);
    this.name = "ApiError";
    this.fields = detail?.fields && typeof detail.fields === "object"
      ? Object.fromEntries(Object.entries(detail.fields).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
    this.status = response?.status ?? 0;
    this.code = typeof detail?.code === "string" ? detail.code : "request_failed";
    this.requestId = typeof detail?.request_id === "string" ? detail.request_id : response?.headers.get("x-request-id") ?? null;
    const retryAfter = response?.headers.get("retry-after");
    this.retryAfter = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
  }
}

export function isAccessLostError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function clientError(code: string, message: string, response?: Response) {
  return new ApiError(response, { error: { code, message } });
}

type PriorityRequestInit = RequestInit & { priority?: "high" | "low" | "auto" };

client.setConfig({
  baseUrl: window.location.origin,
  credentials: "same-origin",
  cache: "no-store",
  redirect: "error",
});

// The SDK snapshots its transport before awaiting request preparation. A caller's
// signal can replace the default, so bind the session to that same snapshot.
function startRequestSession() {
  const controller = new AbortController();
  const { signal } = controller;
  client.setConfig({
    signal,
    fetch(input, init) {
      signal.throwIfAborted();
      const request = input instanceof Request ? input : null;
      const transport = init?.signal;
      const caller = request?.signal ?? transport;
      caller?.throwIfAborted();
      if (transport && transport !== caller) transport.throwIfAborted();
      const info = request && requests.get(request);
      const logout = request && (info?.path ?? new URL(request.url).pathname).endsWith("/session/logout");
      const unattended = request?.headers.get("X-PerPay-Unattended") === "1";
      // A transport wrapper can replace the Request's signal, even with null.
      const inheritsSession = info?.followsSession && transport === undefined;
      const combine = !inheritsSession && !logout && caller && caller !== signal &&
        typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function";
      if (!unattended && !combine) return globalThis.fetch(input, init);

      const options: PriorityRequestInit = { ...init };
      if (unattended) options.priority = "low";
      if (combine) {
        const sources = [signal, caller];
        if (transport && transport !== caller && transport !== signal) sources.push(transport);
        options.signal = AbortSignal.any(sources);
      }
      return globalThis.fetch(input, options);
    },
  });
  return controller;
}

client.interceptors.request.use((request, options) => {
  request.signal.throwIfAborted();
  const url = new URL(request.url);
  const path = url.pathname;
  if (loggingOut && !path.endsWith("/session/logout")) {
    throw new DOMException("正在退出登录，已取消并发后台请求。", "AbortError");
  }
  requests.set(request, {
    generation: sessionGeneration,
    path,
    followsSession: options.signal === sessionController.signal,
  });
  if (!isSameOriginUrl(url, window.location.href)) {
    throw new Error("管理请求不能发送到其他业务网站。");
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    if (restoreSessionHold !== null) {
      throw clientError("maintenance_in_progress", "恢复任务已提交，请在系统运维中查看结果，完成后重新登录。");
    }
    if (
      isReadOnlyDemo()
      && !["/api/admin/v1/session/login", "/api/admin/v1/session/logout", "/api/admin/v1/orders/export", "/api/admin/v1/audit-events/export"].includes(path)
      && !/^\/api\/admin\/v1\/sites\/[^/]+\/orders\/export$/.test(path)
    ) {
      throw clientError("demo_read_only", "当前操作不可用。");
    }
    const token = readCsrfToken();
    if (token) request.headers.set("X-CSRF-Token", token);
  } else if (!userIsAttending()) {
    // Polling on a page nobody is using must not keep the session alive.
    request.headers.set("X-PerPay-Unattended", "1");
  }
  return request;
});

function mediaType(response: Response) {
  return response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
}

client.interceptors.response.use((response, request, options) => {
  const info = requests.get(request);
  requireCurrentGeneration(info?.generation);
  request.signal.throwIfAborted();
  // The generated auto parser otherwise treats application/JSON as binary.
  if (options.parseAs === "auto" && mediaType(response) === "application/json") options.parseAs = "json";
  if (
    response.status === 401 &&
    !loggingOut &&
    restoreSessionHold === null &&
    !/\/session(?:\/(?:login|logout))?$|\/setup$/.test(info!.path)
  ) {
    window.dispatchEvent(new Event("perpay:session-expired"));
  }
  return response;
});

export interface SdkReply<Data> {
  data?: Data;
  error?: unknown;
  response?: Response;
}

// Interceptors see headers before the SDK reads the body. Check the session
// again synchronously with the caller's use of the decoded result.
function checkedResponse({ response, error }: SdkReply<unknown>, generation: number) {
  requireCurrentGeneration(generation);
  if ((error instanceof Error || error instanceof DOMException) && error.name === "AbortError") throw error;
  if (!response?.ok) throw new ApiError(response, error);
  return response;
}

export function checkedJson<Data>(reply: SdkReply<Data>, generation: number) {
  if (reply.error instanceof ApiError) {
    requireCurrentGeneration(generation);
    throw reply.error;
  }
  const response = checkedResponse(reply, generation);
  const noContent = response.status === 204;
  if (reply.error !== undefined || (!noContent && reply.data === undefined)) {
    throw clientError(
      "invalid_response",
      "服务响应未完整读取或无法解析，暂时无法确认结果。请刷新核查，或重试上一次操作。",
      response,
    );
  }
  if (!noContent && mediaType(response) !== "application/json") {
    throw clientError("invalid_response", "服务未返回有效的 JSON，请检查反向代理配置。", response);
  }
  return { response, data: reply.data as Data };
}

export async function result<Data>(request: Promise<SdkReply<Data>>): Promise<Data> {
  const generation = sessionGeneration;
  return checkedJson(await request, generation).data;
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      // A failed refetch normally keeps the last result. A denial must not leave it
      // available to the current view or as placeholder data on the next page.
      if (isAccessLostError(error) && query.state.data !== undefined) {
        query.setState({ data: undefined, dataUpdatedAt: 0 });
      }
    },
  }),
  mutationCache: new MutationCache({
    onMutate: (_variables, mutation) => { mutationGenerations.set(mutation, sessionGeneration); },
    onSuccess: (_data, _variables, _context, mutation) => { requireCurrentGeneration(mutationGenerations.get(mutation)); },
  }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: (attempt, error) => attempt < 1 && error.name !== "AbortError" && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500),
      refetchOnWindowFocus: true,
    },
    mutations: { retry: false, gcTime: 0 },
  },
});

type Versioned = { revision: number };
type RevisionEntry = Versioned | { data: Versioned };

function revisionOf(entry: RevisionEntry) {
  return "data" in entry ? entry.data.revision : entry.revision;
}

/** A write may finish after another read, a permission loss, or a session change. */
export function confirmRevision<T extends RevisionEntry>(queryKey: readonly string[], saved: T): T | undefined {
  const entry = queryClient.getQueryState<T>(queryKey);
  if (!entry?.data || revisionOf(entry.data) > revisionOf(saved)) return entry?.data;
  if (entry.fetchStatus !== "idle") void queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, saved);
  return saved;
}

export async function refreshOperationalData({ includeStatus = true }: { includeStatus?: boolean } = {}): Promise<void> {
  const preserved = new Set([
    "session",
    "settings",
    "official-update",
    "audit-events",
    "audit-event",
    ...(!includeStatus ? ["status"] : []),
  ]);
  await queryClient.invalidateQueries({ predicate: (query) => !preserved.has(String(query.queryKey[0])) });
}

// Retain public branding across logout while reacting to saved/refreshed settings.
queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.query.queryKey[0] !== "settings" || event.query.state.status !== "success") return;
  const data = event.query.state.data as { data?: { display?: { system_name?: string } } } | undefined;
  if (data?.data?.display?.system_name) setSystemName(data.data.display.system_name);
});

export function checkedDownload<Data>(reply: SdkReply<Data>, generation: number) {
  const response = checkedResponse(reply, generation);
  // Downloads require a complete file. A 204 or a partial range is not one.
  const data = response.status === 200 && reply.error === undefined ? reply.data : undefined;
  return { response, data, type: mediaType(response) };
}

export async function csvResult(request: Promise<SdkReply<string>>): Promise<Blob> {
  const generation = sessionGeneration;
  const { response, data, type } = checkedDownload(await request, generation);
  if (type !== "text/csv" || typeof data !== "string" || !data.length) {
    throw clientError("invalid_response", "未收到完整的 CSV 文件，请重试导出。", response);
  }
  // Fetch's UTF-8 decoder removes a BOM; restore it for spreadsheet applications.
  return new Blob(["\uFEFF", data.replace(/^\uFEFF/, "")], {type:"text/csv;charset=utf-8"});
}
