import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, queryClient } from "../src/api/client";
import { indexSiteStatus } from "../src/lib/site-collection";
import { SitesPage } from "../src/pages/sites-page";
import { renderInRouter } from "./admin-render";

vi.mock("../src/context/auth", () => ({ useAuth: () => ({ session: {}, demoReadOnly: false }) }));
vi.mock("../src/context/workspace", () => ({ useWorkspace: () => ({ accounts: [], siteStatus: indexSiteStatus([]) }) }));

afterEach(() => { vi.restoreAllMocks(); });

it("cancels unsent website searches on reset and keeps catalog shares separate from page totals", async () => {
  const list = vi.spyOn(api, "listSiteOverview").mockResolvedValue({
    data: {
      data: [{
        client_id: "test_site",
        api_client_id: "public-id",
        name: "分站",
        accepting_orders: false,
        notifications_enabled: true,
        confirmed_amount_cents: 25_000,
        confirmed_count: 2,
        pending_orders: 1,
        work_items: 0,
      }],
      total_sites: 3,
      total_accepting_sites: 1,
      total_confirmed_amount_cents: 100_000,
      page: { next_cursor: "next" },
    },
    error: undefined,
    response: Response.json({}),
  });
  renderInRouter(<SitesPage />, { initialEntries: ["/sites?range=7&view=list&status=paused"] });
  expect(await screen.findByText(/本页合计/)).toHaveTextContent("¥250.00");
  expect(screen.getByText("25%")).toBeVisible();
  expect(screen.getByTitle("public-id")).toBeVisible();

  vi.useFakeTimers();
  const search = screen.getByLabelText("搜索业务网站");
  fireEvent.change(search, { target: { value: "待提交" } });
  fireEvent.click(screen.getByRole("button", { name: "重置" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(search).toHaveValue("");
  expect(list.mock.calls.map(([options]) => options?.query)).toEqual([
    { range: 7, sort_by: "amount", limit: 50, accepting_orders: false },
    { range: 7, sort_by: "amount", limit: 50 },
  ]);
  expect(screen.getByText(/本页合计/)).toHaveTextContent("¥250.00");
});

it("keeps an open settings menu with the same site through sorting and removes it with its owner", async () => {
  const row = (client_id: string) => ({
    client_id, name: "同名网站", accepting_orders: true, notifications_enabled: true,
    confirmed_amount_cents: 100, confirmed_count: 1, pending_orders: 0, work_items: 0,
  });
  const list = vi.spyOn(api, "listSiteOverview");
  let ids = ["first", "second"];
  list.mockImplementation(async () => ({
    data: { data: ids.map(row), page: { next_cursor: null } },
    error: undefined,
    response: Response.json({}),
  }));
  renderInRouter(<SitesPage />, { initialEntries: ["/sites"] });
  const [first] = await screen.findAllByRole("button", { name: "同名网站 配置菜单" });
  fireEvent.keyDown(first!, { key: "ArrowDown" });
  expect(await screen.findByRole("menuitem", { name: "接口接入" })).toBeVisible();

  async function refresh(next: string[]) {
    ids = next;
    await act(async () => queryClient.refetchQueries({ queryKey: ["sites-overview-page"] }));
  }
  await refresh(["second", "first"]);
  await waitFor(() => expect(screen.getAllByRole("button", { name: "同名网站 配置菜单" })[1]).toBe(first));
  expect(first).toHaveAttribute("aria-expanded", "true");
  await refresh(["second", "new"]);
  expect(await screen.findByTitle("new")).toBeVisible();
  expect(screen.queryByRole("menu")).toBeNull();
});
