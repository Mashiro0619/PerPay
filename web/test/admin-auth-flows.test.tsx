import { StrictMode } from "react";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, getSessionRequestGeneration, invalidateSessionRequests, queryClient, sessionKey, setRestoreSessionHold } from "../src/api/client";
import { AuthProvider, useAuth } from "../src/context/auth";
import { App } from "../src/App";
import { exportOrdersCsv } from "../src/lib/site-api";

function setMeta(name: string, content: string) {
  let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = name;
    document.head.append(meta);
  }
  meta.content = content;
}

function renderAuth() {
  return renderHook(useAuth, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    ),
  });
}

afterEach(() => {
  delete document.documentElement.dataset.perpayDemo;
  document.querySelector('meta[name="perpay-system-name"]')?.remove();
  window.history.replaceState({}, "", "/");
});

describe("admin auth & first-run setup flows", () => {
  it("discards a login that finishes reading after a session change", async () => {
    setMeta("perpay-initialized", "false");
    const body = Promise.withResolvers<string>();
    const response = new Response(null, { headers: { "content-type": "application/json" } });
    const read = vi.spyOn(response, "text").mockReturnValue(body.promise);
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const { result } = renderAuth();

    const login = result.current.login("test-password", false);
    const rejected = expect(login).rejects.toMatchObject({ name: "AbortError" });
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    invalidateSessionRequests();
    queryClient.setQueryData(["new-session"], "current");
    body.resolve(JSON.stringify({
      data: {
        username: "admin",
        csrf_token: "old",
        idle_expires_at: "2026-12-06T12:00:00Z",
        absolute_expires_at: "2026-12-07T00:00:00Z",
      },
    }));
    await rejected;
    expect(queryClient.getQueryData(sessionKey)).toBeUndefined();
    expect(queryClient.getQueryData(["new-session"])).toBe("current");
  });

  it("keeps the login form reachable after a late session response", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", fetch);
    const { result } = renderAuth();
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    act(() => { window.dispatchEvent(new Event("perpay:session-expired")); });
    await act(async () => {
      pending.resolve(new Response(null, { status: 401 }));
      await pending.promise;
    });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: sessionKey })).toBe(0));
    expect(result.current.expiredNotice).toContain("请重新登录");
    expect(result.current.session).toBeNull();
    expect(result.current.sessionError).toBeNull();
  });

  it.each([401, 403])("drops the previous workspace when session revalidation returns %i", async (status) => {
    queryClient.setQueryData(sessionKey, { username: "admin" });
    queryClient.setQueryData(["orders", "site_a"], ["old"]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
    const generation = getSessionRequestGeneration();
    const { result } = renderAuth();
    expect(result.current.session?.username).toBe("admin");
    act(() => result.current.retrySession());
    await waitFor(() => expect(result.current.session).toBeNull());
    expect(queryClient.getQueryData(["orders", "site_a"])).toBeUndefined();
    expect(getSessionRequestGeneration()).toBeGreaterThan(generation);
    if (status === 403) expect(result.current.sessionError).toMatchObject({ status });
    else expect(result.current.sessionError).toBeNull();
  });

  it("suspends a session check during restore and requires a fresh identity on release", async () => {
    queryClient.setQueryData(sessionKey, { username: "admin" });
    const pending = Promise.withResolvers<Response>();
    const read = vi.fn(async () => new Response(null, { status: 401 })).mockReturnValueOnce(pending.promise);
    vi.stubGlobal("fetch", read);
    const { result } = renderAuth();
    act(() => result.current.retrySession());
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    try {
      act(() => { setRestoreSessionHold("operation-a"); });
      await act(async () => {
        pending.resolve(new Response(null, { status: 401 }));
        await pending.promise;
      });
      expect(result.current.session?.username).toBe("admin");
      expect(result.current.restoreHold).toBe("operation-a");
    } finally {
      act(() => { setRestoreSessionHold(null); });
    }
    await waitFor(() => expect(result.current.session).toBeNull());
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("releases all router listeners after StrictMode replay and basename changes", async () => {
    setMeta("perpay-initialized", "false");
    window.history.replaceState({}, "", "/admin/login");
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const root = (basename: string) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <App basename={basename} />
        </QueryClientProvider>
      </StrictMode>
    );
    const view = render(root("/admin"));
    expect(await screen.findByRole("heading", { name: "初始化管理员" })).toBeInTheDocument();
    view.rerender(root("/"));
    view.unmount();

    const listeners = added.mock.calls.filter(([type]) => type === "popstate");
    expect(listeners.length).toBeGreaterThan(0);
    for (const [, listener] of listeners) {
      expect(removed.mock.calls.some(([type, fn]) => type === "popstate" && fn === listener)).toBe(true);
    }
  });

  it("shows the configured system name on the private login surface", async () => {
    setMeta("perpay-system-name", "小满商店");
    setMeta("perpay-initialized", "true");
    vi.spyOn(api, "getAdministratorSession").mockResolvedValue({
      data: undefined,
      error: { error: { code: "session_invalid", message: "unauthorized", request_id: "r1" } },
      response: new Response(null, { status: 401 }),
    } as never);

    window.history.replaceState({}, "", "/admin/orders");
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "登录控制台" })).toBeInTheDocument();
    expect(screen.getByText("小满商店").closest("[data-admin-auth]")).not.toBeNull();
  });

  it("validates empty login password without calling API", async () => {
    setMeta("perpay-initialized", "true");
    vi.spyOn(api, "getAdministratorSession").mockResolvedValue({
      data: undefined,
      error: undefined,
      response: new Response(null, { status: 401 }),
    } as never);
    const loginSpy = vi.spyOn(api, "loginAdministrator");

    window.history.replaceState({}, "", "/admin/login");
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    await screen.findByRole("heading", { name: "登录控制台" });
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请输入管理员密码");
    expect(screen.getByLabelText("管理员密码")).toHaveAccessibleDescription("请输入管理员密码。");
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("renders first-run setup form including setup token when required", async () => {
    setMeta("perpay-initialized", "false");
    setMeta("perpay-setup-token-required", "true");

    const setupSpy = vi.spyOn(api, "setupAdministrator").mockResolvedValue({
      data: undefined,
      error: undefined,
      response: new Response(null, { status: 204 }),
    } as never);
    const loginSpy = vi.spyOn(api, "loginAdministrator").mockResolvedValue({
      data: {
        data: {
          username: "admin",
          csrf_token: "tok",
          idle_expires_at: "2026-12-06T12:00:00Z",
          absolute_expires_at: "2026-12-07T00:00:00Z",
        },
      },
      error: undefined,
      response: new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    } as never);

    vi.spyOn(api, "listSites").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "getAdministratorSystemStatus").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "getRuntimeSettings").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "getAdministratorWorkItemSummary").mockResolvedValue({
      data: { data: { total: 0 } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "getAdministratorSystemAnalytics").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "listAdministratorWorkItems").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "listAdministratorOrders").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);

    window.history.replaceState({}, "", "/admin/");
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "初始化管理员" })).toBeInTheDocument();
    expect(screen.queryByText("两次输入一致")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("初始化口令"), "setup-secret-1");
    await userEvent.type(screen.getByLabelText("设置密码"), "strong-pass-123");
    await userEvent.type(screen.getByLabelText("确认密码"), "mismatch");
    await userEvent.click(screen.getByRole("button", { name: "完成初始化并进入" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("两次输入的密码不一致");
    expect(screen.queryByText("两次输入一致")).not.toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText("确认密码"));
    await userEvent.type(screen.getByLabelText("确认密码"), "strong-pass-123");
    expect(screen.getByText("两次输入一致")).toBeInTheDocument();
    expect(screen.getByLabelText("确认密码")).not.toHaveAttribute("aria-invalid");
    await userEvent.click(screen.getByRole("button", { name: "完成初始化并进入" }));

    await waitFor(() => {
      expect(setupSpy).toHaveBeenCalledWith({
        body: { password: "strong-pass-123", setup_token: "setup-secret-1" },
      });
      expect(loginSpy).toHaveBeenCalledWith({
        body: { password: "strong-pass-123", remember_me: false },
      });
    });
  });

  it("clears the revealed setup password when automatic login fails", async () => {
    setMeta("perpay-initialized", "false");
    setMeta("perpay-setup-token-required", "false");
    vi.spyOn(api, "setupAdministrator").mockResolvedValue({
      response: new Response(null, { status: 204 }),
    } as never);
    vi.spyOn(api, "loginAdministrator").mockRejectedValue(new Error("login failed"));
    window.history.replaceState({}, "", "/admin/setup");
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    await userEvent.type(await screen.findByLabelText("设置密码"), "strong-pass-123");
    await userEvent.type(screen.getByLabelText("确认密码"), "strong-pass-123");
    await userEvent.click(screen.getByRole("button", { name: "显示密码" }));
    expect(screen.getByLabelText("设置密码")).toHaveAttribute("type", "text");
    await userEvent.click(screen.getByRole("button", { name: "完成初始化并进入" }));

    const password = await screen.findByLabelText("管理员密码");
    expect(password).toHaveValue("");
    expect(password).toHaveAttribute("type", "password");
    expect(screen.getByText("初始化完成，请使用刚才设置的密码登录。")).toBeInTheDocument();
  });

  it.each([
    ["/admin/login", "/admin"],
    ["/admin/login?next=%2Forders%3Fq%3Dlocal", "/admin/orders?q=local"],
    ["/admin/login?next=%2F%2Fexample.invalid", "/admin"],
  ])("transitions immediately to the authenticated shell from %s without reload", async (start, target) => {
    setMeta("perpay-initialized", "true");
    // Prime unrelated cache entry to prove clearNonSessionCache drops stale data without detaching sessionKey observer.
    queryClient.setQueryData(["stale-probe"], { leaked: true });

    vi.spyOn(api, "getAdministratorSession").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 401 }),
    } as never);
    vi.spyOn(api, "loginAdministrator").mockResolvedValue({
      data: {
        data: {
          username: "admin",
          csrf_token: "tok-fresh",
          idle_expires_at: "2026-12-06T12:00:00Z",
          absolute_expires_at: "2026-12-07T00:00:00Z",
        },
      },
      error: undefined,
      response: new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    } as never);
    vi.spyOn(api, "listSites").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "getAdministratorSystemStatus").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "getRuntimeSettings").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "getAdministratorWorkItemSummary").mockResolvedValue({
      data: { data: { total: 0 } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "getAdministratorSystemAnalytics").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 503 }),
    } as never);
    vi.spyOn(api, "listAdministratorWorkItems").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);
    vi.spyOn(api, "listAdministratorOrders").mockResolvedValue({
      data: { data: [], page: { next_cursor: null } },
      response: new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    } as never);

    window.history.replaceState({}, "", start);
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    await screen.findByRole("heading", { name: "登录控制台" });
    await userEvent.type(screen.getByLabelText("管理员密码"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(document.querySelector("[data-admin-auth]")).toBeNull();
      expect(window.location.pathname + window.location.search).toBe(target);
    });
    expect(queryClient.getQueryData(["stale-probe"])).toBeUndefined();
  });

  it("shows read-only demo alert on login screen when demo marker is set", async () => {
    document.documentElement.dataset.perpayDemo = "readonly";
    setMeta("perpay-initialized", "true");
    vi.spyOn(api, "getAdministratorSession").mockResolvedValue({
      data: undefined,
      response: new Response(null, { status: 401 }),
    } as never);

    window.history.replaceState({}, "", "/admin/login");
    render(
      <QueryClientProvider client={queryClient}>
        <App basename="/admin" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/只读演示，可查看数据，不能修改/)).toBeInTheDocument();
  });

  it("routes site-scoped CSV order exports through the site-scoped endpoint", async () => {
    const spy = vi.spyOn(api, "siteExportAdministratorOrders").mockResolvedValue({
      data: "order_id\n1\n",
      response: new Response("order_id\n1\n", {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8" },
      }),
    } as never);

    const blob = await exportOrdersCsv("store", {
      created_from: "2026-10-01",
      created_to: "2026-10-15",
    });
    expect(blob.type).toContain("text/csv");
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { clientId: "store" },
        body: {
          created_from: "2026-10-01",
          created_to: "2026-10-15",
        },
      }),
    );
  });
});
