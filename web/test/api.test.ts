import { describe, expect, it, vi } from "vitest";

import { waitFor } from "@testing-library/react";
import { api, ApiError, confirmRevision, csvResult, invalidateSessionRequests, queryClient, readCsrfToken, result } from "../src/api/client";
import { client } from "../src/api/generated/client.gen";
import { apiError, json } from "./fixtures";
import { deleteCheckoutAsset, uploadCheckoutAsset } from "../src/lib/checkout-asset-upload";

describe("administrator API boundary", () => {
  it.each([false, true])("cancels old requests without affecting the next session (wrapped fetch: %s)", async (wrapped) => {
    let finish: (response: Response) => void = () => {};
    const fetchMock = vi.fn((request: Request, _init?: RequestInit) => request.method === "PUT"
      ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(json({ data: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const send = client.getConfig().fetch!;
    const extra = new AbortController();
    const pending = result(api.updateBackupSettings({
      body: { revision: 1, interval_seconds: 3600, keep_count: 7 },
      ...(wrapped ? { fetch: (input) => send(input, { signal: extra.signal }) } : {}),
    }));
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const [request, init] = fetchMock.mock.calls[0]!;
    const sent = new Request(request, init);
    invalidateSessionRequests();
    expect(request.signal.aborted).toBe(true);
    expect(sent.signal.aborted).toBe(true);
    expect(extra.signal.aborted).toBe(false);
    finish(json({ data: { revision: 2 } }));
    await rejected;
    await expect(result(api.listAdministratorOrders())).resolves.toEqual({ data: [] });
    expect(fetchMock.mock.calls[1]![0].signal.aborted).toBe(false);
  });

  it.each(["before", "during"])("honors a wrapper abort %s a write", async timing => {
    const extra = new AbortController();
    const send = client.getConfig().fetch!;
    const transport = vi.fn(async (input: Request, init?: RequestInit) => {
      const sent = new Request(input, init);
      extra.abort();
      sent.signal.throwIfAborted();
      return json({ data: { revision: 2 } });
    });
    vi.stubGlobal("fetch", transport);
    if (timing === "before") extra.abort();
    const write = api.updateBackupSettings({
      body: { revision: 1, interval_seconds: 3600, keep_count: 7 },
      fetch: input => send(input, { signal: extra.signal }),
    });
    await expect(result(write)).rejects.toMatchObject({ name: "AbortError" });
    expect(transport).toHaveBeenCalledTimes(timing === "before" ? 0 : 1);
  });

  it("marks reads as unattended once the administrator has stopped using the page, and never marks writes", async () => {
    const fetchMock = vi.fn(async (_request: Request) => json({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["Date"] });
    const unattended = () => fetchMock.mock.calls.at(-1)![0].headers.get("X-PerPay-Unattended");
    window.dispatchEvent(new Event("keydown"));
    vi.setSystemTime(Date.now() + 59_000);
    await result(api.listAdministratorOrders());
    expect(unattended()).toBeNull();
    vi.setSystemTime(Date.now() + 2_000);
    await result(api.listAdministratorOrders());
    expect(unattended()).toBe("1");
    await result(api.updateBackupSettings({ body: { revision: 1, interval_seconds: 3600, keep_count: 7 } }));
    expect(unattended()).toBeNull();
    window.dispatchEvent(new Event("pointermove"));
    await result(api.listAdministratorOrders());
    expect(unattended()).toBeNull();
  });

  it("never sends a queued write after its session was invalidated", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const pending = result(api.updateBackupSettings({ body: { revision: 1, interval_seconds: 3600, keep_count: 7 } }));
    invalidateSessionRequests();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discards queued reads and writes even when the caller supplied a separate signal", async () => {
    const fetchMock = vi.fn(async () => json({ data: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const { signal } = new AbortController();
    const read = result(api.listAdministratorOrders({ signal }));
    const write = result(api.updateBackupSettings({
      body: { revision: 1, interval_seconds: 3600, keep_count: 7 },
      signal,
    }));
    invalidateSessionRequests();
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    await expect(write).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
    await expect(result(api.listAdministratorOrders({ signal }))).resolves.toEqual({ data: [] });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not expire the next session because an old request returns 401", async () => {
    let finish: (response: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const expired = vi.fn(); window.addEventListener("perpay:session-expired", expired);
    try {
      const pending = result(api.listAdministratorOrders());
      const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      invalidateSessionRequests();
      finish(apiError("session_invalid", "old session", 401));
      await rejected;
      expect(expired).not.toHaveBeenCalled();
    } finally { window.removeEventListener("perpay:session-expired", expired); }
  });

  it("ignores a response body that finishes parsing after session invalidation", async () => {
    let finish: () => void = () => {};
    let reading = false;
    const response = json({ data: [] });
    vi.spyOn(response, "text").mockImplementation(() => new Promise<string>((resolve) => {
      reading = true; finish = () => resolve('{"data":[]}');
    }));
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const pending = result(api.listAdministratorOrders());
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await waitFor(() => expect(reading).toBe(true));
    invalidateSessionRequests(); finish();
    await rejected;
  });

  it("blocks mutation success callbacks belonging to a discarded session", async () => {
    let finish: (value: string) => void = () => {};
    const mutate = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const onSuccess = vi.fn();
    const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: mutate, onSuccess });
    const pending = mutation.execute(undefined);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
    invalidateSessionRequests(); finish("old result");
    await rejected;
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("protects acknowledged revisions from delayed reads and never recreates cleared data", async () => {
    const key = ["site", "delayed"];
    const old = { data: { revision: 3 } };
    const saved = { data: { revision: 4 } };
    const get = Promise.withResolvers<typeof old>();
    queryClient.setQueryData(key, old);
    try {
      const abort = vi.fn();
      const delayed = queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({ signal }) => {
          signal.addEventListener("abort", abort);
          return get.promise;
        },
        staleTime: 0,
      });
      confirmRevision(key, saved);
      expect(abort).toHaveBeenCalledOnce();
      get.resolve(old);
      await expect(delayed).resolves.toEqual(saved);
      expect(queryClient.getQueryData(key)).toEqual(saved);
      confirmRevision(key, old);
      expect(queryClient.getQueryData(key)).toEqual(saved);
      queryClient.removeQueries({ queryKey: key });
      confirmRevision(key, saved);
      expect(queryClient.getQueryState(key)).toBeUndefined();
    } finally {
      queryClient.removeQueries({ queryKey: key });
    }
  });

  it("localizes server errors without dropping diagnostics", () => {
    const error = new ApiError(new Response(null, { status: 409 }), { error: { code: "candidate_set_changed", message: "candidate set changed", request_id: "evidence-123" } });
    expect(error.message).toContain("可能匹配的记录已变化");
    expect(error.requestId).toBe("evidence-123");
    expect(error.code).toBe("candidate_set_changed");
  });

  it("uses the HTTP or server message for unknown codes that name inherited properties", () => {
    const response = new Response(null, { status: 503 });
    for (const code of ["constructor", "toString", "__proto__"]) {
      const error = new ApiError(response, { error: { code, message: "maintenance" } });
      expect(error.code).toBe(code);
      expect(error.message).toBe("服务暂时不可用，请稍后重试并检查运行状态。");
      expect(new ApiError(response, { error: { code, message: "维护中" } }).message).toBe("维护中");
    }
  });

  it("prefers the host-prefixed CSRF cookie and tolerates malformed encoding", () => {
    expect(readCsrfToken("perpay_csrf=old; __Host-perpay_csrf=current")).toBe("current");
    expect(readCsrfToken("perpay_csrf=%ZZ")).toBeNull();
    expect(readCsrfToken("unrelated=value")).toBeNull();
  });

  it("reads the current CSRF cookie for each write without persisting session secrets", async () => {
    const fetchMock = vi.fn(async () => json({ data: {} }));
    vi.stubGlobal("fetch", fetchMock);
    document.cookie = "perpay_csrf=first-token; Path=/";
    await result(api.updateBackupSettings({ body: { revision: 1, interval_seconds: 3600, keep_count: 7 } }));
    document.cookie = "perpay_csrf=rotated-token; Path=/";
    await result(api.updateBackupSettings({ body: { revision: 2, interval_seconds: 3600, keep_count: 7 } }));
    const requests = fetchMock.mock.calls as unknown as Array<[Request]>;
    expect(requests[0]![0].headers.get("x-csrf-token")).toBe("first-token");
    expect(requests[1]![0].headers.get("x-csrf-token")).toBe("rotated-token");
    expect(requests[0]![0].credentials).toBe("same-origin");
    expect(requests[0]![0].cache).toBe("no-store");
    expect(requests[0]![0].headers.get("origin")).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("preserves rate limit and request ID details", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: { code: "auth_rate_limited", message: "请稍后重试", request_id: "request-123" } }, 429, { "retry-after": "60" })));
    await expect(result(api.loginAdministrator({ body: { password: "not-a-real-password" } }))).rejects.toMatchObject({ status: 429, retryAfter: 60, requestId: "request-123", message: "请稍后重试" });
  });

  it("reports network failures and rejects HTML masquerading as API data", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network failed"); }));
    await expect(result(api.getAdministratorSession())).rejects.toMatchObject({ status: 0, name: "ApiError" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>proxy error</html>", { headers: { "content-type": "text/html" } })));
    await expect(result(api.getAdministratorSession())).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("does not turn a truncated JSON success response into a successful command", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"data":', {
      status: 200,
      headers: { "content-type": "application/json", "x-request-id": "truncated-response" },
    })));
    await expect(result(api.reversePaymentSettlement({
      path: { paymentMatchId: "match-for-response-recovery" },
      body: { financial_operation_id: "original-operation", reason: "核查原操作结果" },
    }))).rejects.toMatchObject({
      name: "ApiError", code: "invalid_response", status: 200, requestId: "truncated-response",
    });
  });

  it("rejects a response body read failure after successful headers without reporting mutation success", async () => {
    const response = json({ data: {} }, 201);
    vi.spyOn(response, "text").mockRejectedValue(new TypeError("connection lost while reading response"));
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchMock);
    const onSuccess = vi.fn();
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => result(api.resolveLedgerConflict({
        path: { conflictId: "conflict-for-response-recovery" },
        body: { conflict_operation_id: "original-operation", action: "ACKNOWLEDGE_ISOLATED", reason: "核查原操作结果" },
      })), onSuccess,
    });
    await expect(mutation.execute(undefined)).rejects.toMatchObject({ code: "invalid_response", status: 201 });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps an intentional no-content response valid and preserves an explicit body-read abort", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    await result(api.logoutAdministratorSession({ body: {} }));
    const response = json({ data: {} });
    const aborted = new DOMException("query was canceled", "AbortError");
    vi.spyOn(response, "text").mockRejectedValue(aborted);
    vi.stubGlobal("fetch", vi.fn(async () => response));
    await expect(result(api.listAdministratorOrders())).rejects.toBe(aborted);
  });

  it("does not accept missing decoded data merely because the response status is successful", async () => {
    await expect(result(Promise.resolve({
      response: new Response(null, { status: 200, headers: { "content-type": "application/json" } }),
    }))).rejects.toMatchObject({ code: "invalid_response", status: 200 });
  });

  it("matches the media type exactly, independently of case and parameters", async () => {
    const response = (type: string) => new Response('{"data":[]}', { headers: { "content-type": type } });
    vi.stubGlobal("fetch", vi.fn(async () => response("application/JSON; charset=UTF-8")));
    await expect(result(api.listAdministratorOrders())).resolves.toEqual({ data: [] });
    for (const type of ["application/json-extra", "application/octet-stream; note=application/json"]) {
      vi.stubGlobal("fetch", vi.fn(async () => response(type)));
      await expect(result(api.listAdministratorOrders())).rejects.toMatchObject({ code: "invalid_response" });
    }
  });

  it.each([
    [204, "", "text/csv"],
    [206, "partial", "text/csv"],
    [200, "", "text/csv"],
    [200, "wrong type", "text/csv-extra"],
  ] as const)("does not present a %s %s %s as a complete CSV", async (status, data, type) => {
    const response = new Response(data || null, { status, headers: { "content-type": type } });
    await expect(csvResult(Promise.resolve({ data, response }))).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("applies the session write barrier to binary asset changes", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const asset = { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp", width: 400, height: 160 } as const;
    const upload = uploadCheckoutAsset("site", "store", "banner", asset, null);
    const remove = deleteCheckoutAsset("site", "store", "banner", "0123456789ab");
    invalidateSessionRequests();

    await Promise.all([upload, remove].map((pending) =>
      expect(pending).rejects.toMatchObject({ name: "AbortError" }),
    ));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prevents configured cross-origin requests before fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    client.setConfig({ baseUrl: "https://untrusted.example.test" });
    try { await expect(result(api.getAdministratorSession())).rejects.toBeInstanceOf(ApiError); expect(fetchMock).not.toHaveBeenCalled(); }
    finally { client.setConfig({ baseUrl: window.location.origin }); }
  });

  it("applies request guards to a transport supplied for an individual operation", async () => {
    const send = vi.fn(async () => json({ data: [] }));
    await expect(result(api.getAdministratorSession({
      baseUrl: "https://untrusted.example.test",
      fetch: send,
    }))).rejects.toBeInstanceOf(ApiError);
    expect(send).not.toHaveBeenCalled();

    const before = document.documentElement.dataset.perpayDemo;
    document.documentElement.dataset.perpayDemo = "readonly";
    try {
      await expect(result(api.updateBackupSettings({
        body: { revision: 1, interval_seconds: 3600, keep_count: 7 },
        fetch: send,
      }))).rejects.toMatchObject({ code: "demo_read_only" });
      expect(send).not.toHaveBeenCalled();
      await expect(result(api.listAdministratorOrders({ fetch: send }))).resolves.toEqual({ data: [] });
      expect(send).toHaveBeenCalledOnce();
    } finally {
      if (before === undefined) delete document.documentElement.dataset.perpayDemo;
      else document.documentElement.dataset.perpayDemo = before;
    }
  });

  it("signals expired sessions without treating incorrect login as an expired session", async () => {
    const expired = vi.fn();
    window.addEventListener("perpay:session-expired", expired);
    vi.stubGlobal("fetch", vi.fn(async () => apiError("session_invalid", "登录已失效", 401)));
    try {
      await expect(result(api.listAdministratorOrders())).rejects.toBeInstanceOf(ApiError);
      expect(expired).toHaveBeenCalledTimes(1);
      await expect(result(api.loginAdministrator({ body: { password: "incorrect-password" } }))).rejects.toBeInstanceOf(ApiError);
      expect(expired).toHaveBeenCalledTimes(1);
    } finally { window.removeEventListener("perpay:session-expired", expired); }
  });
});
