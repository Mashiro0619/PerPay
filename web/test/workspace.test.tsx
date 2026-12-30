import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router";
import { expect, it, vi } from "vitest";
import { ApiError, queryClient, sessionKey } from "../src/api/client";
import { AuthProvider } from "../src/context/auth";
import { sitesKey, statusKey, settingsKey, WorkspaceProvider, useWorkspace, useWorkspaceDialogs } from "../src/context/workspace";
import { alipayAccount, apiError, settings } from "./fixtures";

function workspace(clientId = "site_101") {
  const site = { client_id: clientId, configuration: { name: "第 101 个网站" } };
  queryClient.setQueryData(sessionKey, { username: "admin" });
  queryClient.setQueryData(sitesKey, { data: [], page: { next_cursor: "more" } });
  queryClient.setQueryData(["site", site.client_id], { data: site });
  queryClient.setQueryData(settingsKey, { data: settings });
  queryClient.setQueryData(statusKey, { data: { alipay_accounts: [alipayAccount], work_items: { total: 8 } } });
  queryClient.setQueryData(["work-items-summary", site.client_id], { data: { total: 2 } });
  return renderHook(() => {
    const data = useWorkspace();
    return { data, ...data, ...useWorkspaceDialogs(), navigate: useNavigate() };
  }, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/sites/${clientId}/orders`]}>
          <AuthProvider><WorkspaceProvider>{children}</WorkspaceProvider></AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  }).result;
}

it("keeps the workspace snapshot stable when opening and closing dialogs", () => {
  const result = workspace();
  const { data } = result.current;
  act(() => data.setCommandOpen(true));
  expect(result.current.commandOpen).toBe(true);
  expect(result.current.data).toBe(data);
  act(() => {
    data.setCommandOpen(false);
    data.openTestPayment();
  });
  expect(result.current.testPayment).toMatchObject({ open: true, siteId: "site_101" });
  expect(result.current.data).toBe(data);
  act(() => data.closeTestPayment());
  expect(result.current.testPayment.open).toBe(false);
  expect(result.current.data).toBe(data);
});

it.each([
  "/sites/site_101/settings/checkout",
  "/sites/site_101/settings/display",
  "/settings/site-defaults/checkout",
])("drops hidden workspace dialogs while editing %s", (path) => {
  const result = workspace();
  const shortcut = () => fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  act(() => result.current.openTestPayment());
  expect(result.current.testPayment.open).toBe(true);

  act(() => { void result.current.navigate(path); });
  expect(result.current.testPayment.open).toBe(false);
  shortcut();
  expect(result.current.commandOpen).toBe(false);

  act(() => { void result.current.navigate(-1); });
  expect(result.current.testPayment.open).toBe(false);
  shortcut();
  expect(result.current.commandOpen).toBe(true);
  act(() => { void result.current.navigate(1); });
  expect(result.current.commandOpen).toBe(false);
});

it("uses the site workspace for a site named settings", () => {
  const result = workspace("settings");
  expect(result.current.siteId).toBe("settings");
  expect(result.current.activeSite?.client_id).toBe("settings");
  expect(result.current.workItemCount).toBe(2);
});

it("keeps transiently unavailable workspace data but hides it when access is refused", async () => {
  let status = 503;
  vi.stubGlobal("fetch", async () => apiError("unavailable", "读取失败", status));
  const result = workspace();
  expect(result.current.accounts).toHaveLength(1);
  expect(result.current.siteStatus("site_101", true).label).toBe("账号待核对");
  act(() => {
    const sites = [{ client_id: "site_101" }];
    queryClient.setQueryData(statusKey, {
      data: {
        alipay_accounts: [
          { ...alipayAccount, sites },
          { ...alipayAccount, sites, id: "disabled", enabled: false },
        ],
        work_items: { total: 8 },
      },
    });
  });
  await waitFor(() => expect(result.current.siteStatus("site_101", true).label).toBe("查账未就绪"));
  const refresh = () => act(async () => {
    await queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] !== sessionKey[0] });
  });
  await refresh();
  await waitFor(() => expect(result.current.statusError).toMatchObject({ status: 503 }));
  expect(result.current.activeSite?.client_id).toBe("site_101");
  expect(result.current.accounts).toHaveLength(2);
  expect(result.current.siteStatus("site_101", false).label).toBe("已暂停");
  expect(result.current.siteStatus("site_101", true).label).toBe("查账未就绪");
  expect(result.current.settings).toEqual(settings);

  status = 403;
  await refresh();
  await waitFor(() => expect(result.current.statusError).toMatchObject({ status: 403 }));
  expect(result.current.activeSite).toBeNull();
  expect(result.current.accounts).toHaveLength(0);
  expect(result.current.siteStatus("site_101", true).label).toBe("账号待核对");
  expect(result.current.settings).toBeNull();
  expect(result.current.status).toBeNull();
  expect(result.current.workItemCount).toBeUndefined();
});

it("drops the cached site and its count once a complete catalog excludes it", async () => {
  const result = workspace();
  expect(result.current.activeSite?.client_id).toBe("site_101");
  expect(result.current.workItemCount).toBe(2);
  act(() => {
    queryClient.setQueryData(sitesKey, { data: [], page: { next_cursor: null } });
  });
  await waitFor(() => expect(result.current.sitesHasMore).toBe(false));
  expect(result.current.activeSite).toBeNull();
  expect(result.current.workItemCount).toBeUndefined();
});

it.each([401, 403])("evicts only the denied query on %i and permits a fresh retry", async (status) => {
  const queryKey = ["orders", "site_1"];
  const other = ["orders", "site_2"];
  queryClient.setQueryData(queryKey, ["old"]);
  queryClient.setQueryData(other, ["separate"]);
  const error = new ApiError(apiError("forbidden", "拒绝访问", status), {});
  await expect(queryClient.fetchQuery({
    queryKey,
    staleTime: 0,
    queryFn: () => Promise.reject(error),
  })).rejects.toBe(error);
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  expect(queryClient.getQueryState(queryKey)).toMatchObject({ status: "error", error, dataUpdatedAt: 0 });
  expect(queryClient.getQueryData(other)).toEqual(["separate"]);
  await queryClient.fetchQuery({ queryKey, queryFn: async () => ["fresh"] });
  expect(queryClient.getQueryData(queryKey)).toEqual(["fresh"]);
});
