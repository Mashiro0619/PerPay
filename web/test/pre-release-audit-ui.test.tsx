import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  queryClient as appQueryClient,
  type AdminLedgerDetail,
  type AdminOrderDetail,
  type AlipayAccount,
  type OrderWebhookDeliveryDetail,
  type Site,
  type WebhookDeliveryDetail,
} from "../src/api/client";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import { createCheckoutController } from "../src/checkout/controller";
import { TestPaymentForm } from "../src/components/test-payment-dialog";
import { LedgerDetailView } from "../src/features/ledger/ledger-detail-view";
import { NotificationDetailView } from "../src/features/notifications/notification-detail-view";
import { OrderDetailView } from "../src/features/orders/order-detail-view";
import { SiteIntegrationPanel } from "../src/features/sites/site-integration-panel";
import { AccountDetailPage } from "../src/pages/account-detail-page";
import { NotificationsPage } from "../src/pages/notifications-page";
import { OrdersPage } from "../src/pages/orders-page";
import { SettingsPage } from "../src/pages/settings-page";
import { SiteSettingsPage } from "../src/pages/site-settings-page";
import * as epayApi from "../src/api/integration";
import * as siteApi from "../src/lib/site-api";
import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";
import { alipayAccount, order as baseOrder, settings as baseSettings } from "./fixtures";

function makeSite(id: string, name: string, revision = 3, accepting = true): Site {
  return {
    client_id: id,
    api_client_id: id,
    revision,
    configuration: {
      name,
      accepting_orders: accepting,
      notifications_enabled: false,
      notification_origin: null,
      return_origin: null,
      collection: {
        mode: "FIXED",
        accounts: [{ account_id: "acc_1", weight: 1 }],
      },
      policy: {
        orders: {
          order_ttl_seconds: 300,
          amount_offset_maximum_cents: 99,
          amount_reuse_cooldown_seconds: 600,
          pending_order_limit: null,
        },
        display: {
          checkout_name: name,
          checkout_help_url: null,
          checkout_show_product_name: true,
        },
        notification_delivery: {
          timeout_milliseconds: 5000,
          maximum_attempts: 12,
          retry_base_seconds: 5,
          retry_maximum_seconds: 3600,
        },
      },
    },
    api_secret_configured: true,
    webhook_secret_configured: false,
    api_secret_fingerprint: null,
    webhook_secret_fingerprint: null,
    deletable: false,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
  } as unknown as Site;
}

const mockWorkspaceState = {
  siteId: null as string | null,
  sites: [makeSite("site_1", "站点一"), makeSite("site_2", "站点二")],
  accounts: [] as AlipayAccount[],
  sitesLoading: false,
  settings: baseSettings,
  status: {
    ledger: {
      in_flight: false,
      manual_scan: null,
    },
    webhook: {
      pending_deliveries: 5,
      queued_deliveries: 2,
      leased_deliveries: 1,
      retry_wait_deliveries: 2,
      dead_letters: 1,
    },
    reconciliation: {
      pending_orders: 0,
      unpaid_orders: 4,
    },
  },
  siteName: (id: string | null | undefined) => id ?? "—",
  openTestPayment: vi.fn(),
};

vi.mock("../src/context/auth", () => ({
  useAuth: () => ({ demoReadOnly: false }),
}));

vi.mock("../src/context/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/context/workspace")>();
  return {
    ...actual,
    useWorkspace: () => mockWorkspaceState,
  };
});

vi.mock("../src/context/drafts", () => ({
  useDraftNavigation: () => ({ allowNextNavigation: vi.fn() }),
  useRegisterDraft: () => undefined,
}));

function makeCheckoutInitial(epoch: number, expiresOffsetMs = 60_000): CheckoutInitial {
  return {
    serverTime: epoch,
    apiUrl: "/api/public/v1/checkouts/pct1_reg",
    qrUrl: "/api/public/v1/checkouts/pct1_reg/qr.svg",
    qrAvailable: true,
    initialError: null,
    checkout: {
      merchant_order_no: "reg-order-1",
      product_name: "回归商品",
      requested_amount_cents: 1000,
      currency: "CNY",
      return_url: "https://shop.example.com/return",
      payment_instructions: { payable_amount_cents: 1001, currency: "CNY" },
      checkout: {
        status: "OPEN",
        expires_at: new Date(epoch + expiresOffsetMs).toISOString(),
        closed_at: null,
      },
      payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
      refund: { status: "NONE" },
    },
  };
}

function makeOrderDetail(id: string, merchantOrderNo: string): AdminOrderDetail {
  return {
    ...baseOrder,
    order_id: id,
    merchant_order_no: merchantOrderNo,
    checkout: { status: "OPEN", expires_at: "2027-09-06T01:00:00.000Z", closed_at: null },
    payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
  };
}

function makeDeliveryDetail(id: string, orderId: string): WebhookDeliveryDetail {
  return {
    delivery: {
      delivery_id: id,
      outbox_event_id: `ev_${id}`,
      target_id: `tgt_${id}`,
      generation: 1,
      status: "RETRY_WAIT",
      attempt_count: 1,
      next_attempt_at: "2027-09-06T01:00:00.000Z",
      created_at: "2026-09-06T00:00:00.000Z",
      updated_at: "2026-09-06T00:00:00.000Z",
      acknowledged_at: null,
      dead_lettered_at: null,
      last_http_status: 500,
      last_error_code: "http_5xx",
      predecessor_delivery_id: null,
    },
    event: {
      outbox_event_id: `ev_${id}`,
      order_id: orderId,
      event_type: "PAYMENT_CONFIRMED",
      payload: { merchant_order_no: `M_${id}` },
      created_at: "2026-09-06T00:00:00.000Z",
    },
    target: {
      target_id: `tgt_${id}`,
      api_client_id: "site_1",
      site_name: "站点一",
      format: "NATIVE_JSON_V2",
      target_url: "https://shop.example.com/webhooks/perpay",
    },
    is_latest: true,
    latest_delivery_id: id,
    redelivery_blocked_reason: null,
    reminder_ignored: false,
  } as unknown as WebhookDeliveryDetail;
}

describe("pre-release audit UI regressions", () => {
  beforeEach(() => {
    mockWorkspaceState.siteId = null;
    mockWorkspaceState.accounts = [];
    mockWorkspaceState.sites = [makeSite("site_1", "站点一"), makeSite("site_2", "站点二")];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    appQueryClient.clear();
  });

  it("hides stale QR during BFCache pageshow revalidation until fresh state confirms UNPAID", async () => {
    const epoch = Date.UTC(2026, 8, 16, 6);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
    });
    vi.setSystemTime(epoch);
    let resolveFetch!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const initial = makeCheckoutInitial(epoch, 60_000);
    const { container } = render(<CheckoutApp initial={initial} />);
    expect(container.querySelector("[data-qr-image]")).not.toBeNull();

    // Enter BFCache and restore via pageshow(persisted=true): stale QR MUST be hidden while revalidating!
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      const show = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(show, "persisted", { value: true });
      window.dispatchEvent(show);
    });
    expect(container.querySelector("[data-qr-image]")).toBeNull();

    // Server responds that the order was CLOSED while cached -> QR stays gone and CLOSED renders!
    const closedOrder: CheckoutViewOrder = {
      ...initial.checkout!,
      checkout: { status: "CLOSED", expires_at: initial.checkout!.checkout.expires_at, closed_at: new Date(epoch + 1000).toISOString() },
    };
    await act(async () => {
      resolveFetch(
        new Response(JSON.stringify({ data: closedOrder }), {
          headers: { "content-type": "application/json", date: new Date(epoch + 1000).toUTCString() },
        }),
      );
      await Promise.resolve();
    });
    expect(container.querySelector("[data-qr-image]")).toBeNull();
  });

  it("does not prematurely expire a valid checkout after a slow 9-second poll response", async () => {
    const epoch = Date.UTC(2026, 8, 16, 6);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
    });
    vi.setSystemTime(epoch);

    let finish!: (res: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );

    // Expires 15 seconds after epoch.
    const initial = makeCheckoutInitial(epoch, 15_000);
    const ctrl = createCheckoutController(initial);
    const stop = ctrl.start();
    try {
      const req = ctrl.refresh();
      // Simulate a slow 9-second round trip where server stamps Date at epoch + 9000 (6s left!).
      await vi.advanceTimersByTimeAsync(9_000);
      finish(
        new Response(JSON.stringify({ data: initial.checkout }), {
          headers: {
            "content-type": "application/json",
            date: new Date(epoch + 9_000).toUTCString(),
          },
        }),
      );
      await req;
      // Order still has ~5s remaining; must NOT be suspended!
      expect(ctrl.getSnapshot().suspended).toBe(false);
    } finally {
      stop();
    }
  });

  it.each([
    ["OPEN", "已停止收款"], ["CLOSED", "已关闭"], ["EXPIRED", "已过期"],
  ] as const)("keeps a confirmed historical order distinct from its %s checkout", async (status, label) => {
    const order: AdminOrderDetail = {
      ...makeOrderDetail(baseOrder.order_id, "legacy-" + "7".repeat(57)),
      order_origin: "UNATTRIBUTED",
      checkout: { ...baseOrder.checkout, status },
      payment: { status: "CONFIRMED", basis: "INFERRED", received_amount_cents: 100 },
    };
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({ data: order });
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: [], page: { next_cursor: null } });
    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <OrderDetailView orderId={order.order_id} mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("历史订单，仅后台可查")).toBeVisible();
    expect(screen.getByText(order.merchant_order_no)).toBeVisible();
    await userEvent.setup().click(screen.getByText("更多时间与编号"));
    expect((await screen.findByText("收银台状态")).parentElement).toHaveTextContent(label);
    expect(screen.getByText(order.order_id)).toBeVisible();
    expect(screen.getAllByText("订单来源")).toHaveLength(1);
  });

  it("shows the dispute timestamp and its pending notification before a delivery exists", async () => {
    const order: AdminOrderDetail = {
      ...makeOrderDetail("ord_disputed", "ORD-DISPUTED"),
      payment: { status: "DISPUTED", basis: "NONE", received_amount_cents: null },
      events: [
        { event_id: "a", sequence: 2, event_type: "PAYMENT_CONFIRMED", occurred_at: "2026-09-06T00:00:12Z", details: {} },
        { event_id: "b", sequence: 3, event_type: "PAYMENT_DISPUTED", occurred_at: "2026-09-06T00:00:25Z", details: {} },
      ],
      notification: { notify_url: "https://shop.example.com/webhooks/perpay" },
      latest_notification: { event_type: "PAYMENT_DISPUTED", status: "UNMATERIALIZED", completed_at: null },
    };
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({ data: order });
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: [], page: { next_cursor: null } });
    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <OrderDetailView orderId={order.order_id} mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const progress = await screen.findByRole("list", { name: "订单生命周期进度" });
    expect(progress).toHaveTextContent(/有争议.*08:00:25.*争议通知无投递记录/);
    expect(progress).not.toHaveTextContent("08:00:12");
    await userEvent.setup().click(screen.getByText("更多时间与编号"));
    expect((await screen.findByText("收银台状态")).parentElement).toHaveTextContent("已停止收款");
    expect(screen.getByText("原生 API")).toBeVisible();
  });

  it("prevents OrderDetailView from closing order B while displaying placeholder data for order A", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveB!: (v: { data: AdminOrderDetail }) => void;
    vi.spyOn(siteApi, "fetchOrderDetail").mockImplementation((_siteId, id) => {
      if (id === "ord_A") return Promise.resolve({ data: makeOrderDetail("ord_A", "ORD-AAA") });
      return new Promise((resolve) => {
        resolveB = resolve;
      });
    });
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: [], page: { next_cursor: null } });
    const closeSpy = vi.spyOn(siteApi, "closeOrder").mockResolvedValue({ data: makeOrderDetail("ord_A", "ORD-AAA") } as never);

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <OrderDetailView orderId="ord_A" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("ORD-AAA");

    // Switch drawer to ord_B while ord_B is still in flight (placeholderData still holds ord_A!).
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <OrderDetailView orderId="ord_B" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Open the actions dropdown: Close action MUST NOT be offered while stale placeholder data is shown!
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.queryByText("关闭收银台")).not.toBeInTheDocument();
    expect(closeSpy).not.toHaveBeenCalled();

    // Cleanly settle pending promise.
    resolveB({ data: makeOrderDetail("ord_B", "ORD-BBB") });
    await screen.findByText("ORD-BBB");
  });

  it("links a superseded failure to the latest delivery without allowing redelivery", async () => {
    const detail = makeDeliveryDetail("del_A", "ord_A");
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: {
      ...detail, is_latest: false, latest_delivery_id: "del_B",
      delivery: { ...detail.delivery, status: "DEAD_LETTER" },
    } });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <NotificationDetailView deliveryId="del_A" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("查看最新投递")).toBeVisible();
    expect(screen.queryByRole("button", { name: "补发通知" })).not.toBeInTheDocument();
  });

  it("prevents NotificationDetailView from retrying delivery B while displaying placeholder data for delivery A", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveB!: (v: { data: WebhookDeliveryDetail }) => void;
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockImplementation((_siteId, id) => {
      if (id === "del_A") return Promise.resolve({ data: makeDeliveryDetail("del_A", "ord_A") });
      return new Promise((resolve) => {
        resolveB = resolve;
      });
    });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });
    const retrySpy = vi.spyOn(siteApi, "retryWebhook").mockResolvedValue({} as never);

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NotificationDetailView deliveryId="del_A" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: /立即重试/ });

    // Switch to del_B while del_B is pending (placeholderData holds del_A).
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NotificationDetailView deliveryId="del_B" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Retry button must NOT be active for placeholder data.
    expect(screen.queryByRole("button", { name: /立即重试/ })).not.toBeInTheDocument();
    expect(retrySpy).not.toHaveBeenCalled();

    resolveB({ data: makeDeliveryDetail("del_B", "ord_B") });
    await screen.findByRole("button", { name: /立即重试/ });
  });

  it("returns to the invalid domain when saving from a different settings tab", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "getSite").mockResolvedValue({
      data: { data: makeSite("site_1", "站点") }, response: Response.json({}),
    } as never);
    vi.spyOn(api, "listAlipayAccounts").mockResolvedValue({
      data: { data: [] }, response: Response.json({}),
    } as never);
    const save = vi.spyOn(api, "updateSite");
    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/sites/site_1/settings"]}>
          <Routes>
            <Route path="/sites/:clientId/settings/:section?" element={<SiteSettingsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(await screen.findByLabelText("付款回跳域名"), "https://192.0.2.1");
    await user.click(screen.getByRole("tab", { name: "收款与策略" }));
    expect(screen.queryByLabelText("付款回跳域名")).toBeNull();
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    const field = await screen.findByLabelText("付款回跳域名");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(save).not.toHaveBeenCalled();
  });

  it("submits captured baseRevision instead of background-refetched revision when saving SiteSettingsPage", async () => {
    const user = userEvent.setup();
    const initialSite = makeSite("site_1", "原始站点", 3, true);
    const updatedByOtherAdmin = makeSite("site_1", "原始站点", 4, false);

    vi.spyOn(api, "getSite").mockResolvedValue({
      data: { data: initialSite },
      error: undefined,
      response: Response.json({}),
    } as never);
    const updateSpy = vi.spyOn(api, "updateSite").mockResolvedValue({
      data: { data: makeSite("site_1", "修改后的站点", 5, true) },
      error: undefined,
      response: Response.json({}),
    } as never);

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/sites/site_1/settings"]}>
          <Routes>
            <Route path="/sites/:clientId/settings" element={<SiteSettingsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const nameInput = (await screen.findByDisplayValue("原始站点")) as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "修改后的站点");

    // Simulate another admin pausing the site in the background (revision 3 -> 4).
    act(() => {
      appQueryClient.setQueryData(["site", "site_1"], { data: updatedByOtherAdmin });
    });

    // Click Save -> MUST submit captured baseRevision (3), NOT refetched live revision (4)!
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledOnce());
    expect((updateSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(3);
  });

  it("disables selection and batch retry on NotificationsPage while new site filter data is loading", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rowSite1 = {
      delivery_id: "del_site1_1",
      status: "RETRY_WAIT",
      is_latest: true,
      redelivery_blocked_reason: null,
      attempt_count: 1,
      next_attempt_at: "2027-09-06T01:00:00.000Z",
      created_at: "2026-09-06T00:00:00.000Z",
      last_http_status: 500,
      last_error_code: "http_5xx",
      event: { order_id: "ord_1", event_type: "PAYMENT_CONFIRMED" },
      target: { format: "NATIVE_JSON_V2", target_url: "https://s1.example.com/webhooks/perpay" },
      order_summary: { merchant_order_no: "S1-ORD-1", api_client_id: "site_1", site_name: "站点一" },
    };
    let resolveSite2!: (v: unknown) => void;
    vi.spyOn(siteApi, "fetchWebhookDeliveries").mockImplementation((_siteId, params) => {
      if (params.api_client_id === "site_1,site_2") {
        return new Promise((resolve) => {
          resolveSite2 = resolve;
        }) as never;
      }
      return Promise.resolve({
        data: [rowSite1],
        page: { next_cursor: null },
      }) as never;
    });

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/notifications?site=site_1"]}>
          <Routes>
            <Route path="/notifications" element={<NotificationsPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect((await screen.findAllByText("S1-ORD-1")).length).toBeGreaterThan(0);
    // While loaded for site_1, selection checkboxes exist.
    expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0);

    // Expand site filter to site_1 + site_2 while the multi-site query stays pending (placeholderData active).
    await user.click(screen.getAllByRole("button", { name: /网站/ })[0]!);
    await user.click(await screen.findByText("站点二"));
    await user.keyboard("{Escape}");

    // During placeholderData, selection checkboxes remain mounted (no table shift) but are disabled so stale site_1 rows cannot be batch-retried!
    await waitFor(() => {
      const boxes = screen.getAllByRole("checkbox");
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box).toHaveAttribute("aria-disabled", "true");
      }
    });

    resolveSite2({ data: [], page: { next_cursor: null } });
  });

  it("keeps test orders blocked while paused or unconfigured and accepts an alternate configured route", () => {
    const site = makeSite("site_1", "站点一", 1, false);
    mockWorkspaceState.sites = [site];
    mockWorkspaceState.accounts = [
      { ...alipayAccount, id: "acc_1", configured: false },
      { ...alipayAccount, id: "acc_2" },
    ];
    const create = vi.spyOn(siteApi, "createTestPayment");
    const form = () => (
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter><TestPaymentForm defaultSiteId="site_1" /></MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(form());
    const submit = screen.getByRole("button", { name: "创建测试订单" });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/恢复接单/)).toBeVisible();
    site.configuration.accepting_orders = true;
    view.rerender(form());
    expect(submit).toBeDisabled();
    expect(screen.getByRole("link", { name: "配置并启用收款账号" })).toHaveAttribute("href", "/accounts/acc_1");
    site.configuration.collection = { mode: "RANDOM", accounts: [{ account_id: "acc_1" }, { account_id: "acc_2" }] };
    view.rerender(form());
    expect(submit).toBeEnabled();
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves explicit target site #101+ via api.getSite instead of falling back to sites[0] in TestPaymentForm", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const site101 = makeSite("site_101", "第101个网站", 1, true);

    vi.spyOn(api, "getSite").mockResolvedValue({
      data: { data: site101 },
      error: undefined,
      response: Response.json({}),
    } as never);
    const createSpy = vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        order_id: "ord_test_101",
        api_client_id: "site_101",
      },
    } as never);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TestPaymentForm defaultSiteId="site_101" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Wait for site_101 to resolve and appear as the selected option.
    await screen.findByText("第101个网站");

    await user.click(screen.getByRole("button", { name: "创建测试订单" }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledOnce());
    // Target site MUST be site_101, NEVER sites[0] ("site_1")!
    expect(createSpy.mock.calls[0]![1]).toBe("site_101");
  });

  it("rejects another order's confirmation while refreshing a test payment", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        return_url: null,
        checkout: { ...baseOrder.checkout, token: "test", state_url: "/test", checkout_url: "/checkout/test" },
        alipay_account_id: "acc_1",
        alipay_account_name: "测试账号",
      },
    });
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({
      data: {
        ...baseOrder,
        order_id: "other",
        merchant_order_no: "another-order",
        payment: { status: "CONFIRMED", basis: "INFERRED", received_amount_cents: 101 },
        received_amount_cents: 101,
      },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><TestPaymentForm defaultSiteId="site_1" /></MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "创建测试订单" }));
    expect(await screen.findByText("暂时无法获取最新状态")).toBeVisible();
    expect(screen.queryByText("收款已自动确认")).not.toBeInTheDocument();
    expect(screen.queryByText("another-order")).not.toBeInTheDocument();
    expect(screen.queryByText("打开收银台")).not.toBeInTheDocument();
  });

  it.each([
    ["MANUAL", "已人工确认收款"],
    ["INFERRED", "收款已自动确认"],
  ] as const)("reports the actual confirmation basis for a %s test payment", async (basis, title) => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        return_url: null,
        checkout: { ...baseOrder.checkout, token: "test", state_url: "/test", checkout_url: "/checkout/test" },
        alipay_account_id: "acc_1",
        alipay_account_name: "测试账号",
      },
    });
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({
      data: {
        ...baseOrder,
        payment: { status: "CONFIRMED", basis, received_amount_cents: 101 },
        received_amount_cents: 101,
      },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><TestPaymentForm defaultSiteId="site_1" /></MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "创建测试订单" }));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText("打开收银台")).not.toBeInTheDocument();
    expect(screen.queryByText(/统计与订单列表已同步刷新/)).not.toBeInTheDocument();
  });

  it("uses read-only GET (not POST /check) when manually refreshing during BFCache revalidation and shows offline notice when restoring offline", async () => {
    const requests: Array<{ url: string; method: string }> = [];
    let resolveRestore!: (res: Response) => void;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ url, method });
      return new Promise<Response>((resolve) => {
        resolveRestore = resolve;
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const nowMs = Date.UTC(2026, 8, 6, 0, 0, 0);
    const initial = makeCheckoutInitial(nowMs, 300_000);
    const order = initial.checkout!;

    const controller = createCheckoutController(initial);
    const stop = controller.start();
    try {
      const showEvent = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(showEvent, "persisted", { value: true });
      window.dispatchEvent(showEvent);
      expect(controller.getSnapshot().revalidatingAfterRestore).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe("GET");

      // Clicking manual refresh while revalidating MUST stay read-only GET, NEVER POST /check!
      void controller.refresh(true);
      expect(requests).toHaveLength(2);
      expect(requests[1]!.method).toBe("GET");
      expect(requests[1]!.url.endsWith("/check")).toBe(false);

      resolveRestore(
        Response.json(
          { data: order },
          { status: 200, headers: { date: new Date(nowMs + 500).toUTCString() } },
        ),
      );
      await waitFor(() => expect(controller.getSnapshot().revalidatingAfterRestore).toBe(false));

      // Restoring from BFCache while offline MUST populate the offline message immediately.
      const onlineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      try {
        const offlineShow = new Event("pageshow") as PageTransitionEvent;
        Object.defineProperty(offlineShow, "persisted", { value: true });
        window.dispatchEvent(offlineShow);
        expect(controller.getSnapshot().revalidatingAfterRestore).toBe(true);
        expect(controller.getSnapshot().message).toBeTruthy();
      } finally {
        onlineSpy.mockRestore();
      }
    } finally {
      stop();
    }
  });

  it("blocks OrderDetailView delivery actions while deliveriesQuery still holds placeholder rows from order A", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const deliveryA: OrderWebhookDeliveryDetail = {
      delivery: {
        delivery_id: "del_order_A",
        status: "RETRY_WAIT",
        attempt_count: 1,
        created_at: "2026-09-06T00:00:00.000Z",
        acknowledged_at: null,
        last_error_code: "http_5xx",
        next_attempt_at: "2026-09-06T00:05:00.000Z",
      },
      event: {
        event_id: "evt_A",
        order_id: "ord_A",
        event_type: "PAYMENT_CONFIRMED",
        created_at: "2026-09-06T00:00:00.000Z",
      },
      target: { format: "NATIVE_JSON_V2", target_url: "https://shop.example.com/webhooks/perpay" },
      attempts: [],
      is_latest: true,
      redelivery_blocked_reason: null,
    } as unknown as OrderWebhookDeliveryDetail;

    let resolveDeliveriesB!: (v: { data: OrderWebhookDeliveryDetail[]; page: { next_cursor: null } }) => void;
    vi.spyOn(siteApi, "fetchOrderDetail").mockImplementation((_siteId, id) =>
      Promise.resolve({ data: makeOrderDetail(id, id === "ord_A" ? "ORD-AAA" : "ORD-BBB") }),
    );
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockImplementation((_siteId, id) => {
      if (id === "ord_A") return Promise.resolve({ data: [deliveryA], page: { next_cursor: null } });
      return new Promise((resolve) => {
        resolveDeliveriesB = resolve;
      });
    });
    const retrySpy = vi.spyOn(siteApi, "retryWebhook").mockResolvedValue({ data: {} } as never);

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <OrderDetailView orderId="ord_A" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: /重试/ });

    // Switch to ord_B: detailQuery resolves immediately, but deliveriesQuery still holds ord_A's delivery!
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <OrderDetailView orderId="ord_B" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("ORD-BBB");
    expect(screen.queryByRole("button", { name: /重试/ })).not.toBeInTheDocument();
    expect(retrySpy).not.toHaveBeenCalled();

    resolveDeliveriesB({ data: [], page: { next_cursor: null } });
  });

  it("hides manual settlement action in LedgerDetailView while displaying placeholder data for entry A", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const makeLedger = (id: string, ext: string): AdminLedgerDetail =>
      ({
        ledger_entry_id: id,
        external_event_id: ext,
        direction: "CREDIT",
        amount_cents: 1000,
        currency: "CNY",
        occurred_at: "2026-09-06T00:00:00.000Z",
        states: ["UNALLOCATED"],
        content_consistent: true,
        active_match_count: 0,
        has_conflicts: false,
        provider_order_no: null,
        merchant_order_no: null,
        other_account: null,
        memo: null,
        manual_settlement_allowed: true,
        sources: [{
          ledger_entry_id: id,
          external_event_id: ext,
          direction: "CREDIT",
          amount_cents: 1000,
          currency: "CNY",
          occurred_at: "2026-09-06T00:00:00.000Z",
          state: "UNALLOCATED",
          provider_order_no: null,
          merchant_order_no: null,
          other_account: null,
          memo: null,
        }],
        matches: [],
        conflicts: [],
      }) as unknown as AdminLedgerDetail;

    let resolveB!: (v: unknown) => void;
    vi.spyOn(api, "getAdministratorLedgerEntry").mockImplementation((opts) => {
      const id = (opts as { path: { ledgerEntryId: string } }).path.ledgerEntryId;
      if (id === "led_A") {
        return Promise.resolve({
          data: { data: makeLedger("led_A", "EXT-AAA") },
          error: undefined,
          response: Response.json({}),
        }) as never;
      }
      return new Promise((resolve) => {
        resolveB = resolve;
      }) as never;
    });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <LedgerDetailView ledgerEntryId="led_A" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: /人工关联订单/ });

    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <LedgerDetailView ledgerEntryId="led_B" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // While led_B loads, placeholder led_A must NOT expose manual settlement button!
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /人工关联订单/ })).not.toBeInTheDocument();
    });

    resolveB({
      data: { data: makeLedger("led_B", "EXT-BBB") },
      error: undefined,
      response: Response.json({}),
    });
    await screen.findByRole("button", { name: /人工关联订单/ });
  });

  it("syncs untouched DisplaySection on background refetch and resets baseRevision on onReset so second Save uses the latest revision", async () => {
    const user = userEvent.setup();
    const originalSettings = mockWorkspaceState.settings;
    mockWorkspaceState.settings = {
      ...baseSettings,
      revision: 1,
      display: { ...baseSettings.display, system_name: "品牌一" },
    };
    const updateSpy = vi.spyOn(api, "updateDisplaySettings").mockResolvedValue({
      data: {
        data: {
          ...baseSettings,
          revision: 3,
          display: { ...baseSettings.display, system_name: "品牌三" },
        },
      },
      error: undefined,
      response: Response.json({}),
    } as never);

    try {
      const { rerender } = render(
        <QueryClientProvider client={appQueryClient}>
          <MemoryRouter initialEntries={["/settings/general"]}>
            <Routes>
              <Route path="/settings/:section" element={<SettingsPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const input = (await screen.findByDisplayValue("品牌一")) as HTMLInputElement;

      // 1. Untouched form receives background refetch (rev 1 -> 2): MUST sync cleanly with NO DirtyBar!
      mockWorkspaceState.settings = {
        ...baseSettings,
        revision: 2,
        display: { ...baseSettings.display, system_name: "品牌二" },
      };
      rerender(
        <QueryClientProvider client={appQueryClient}>
          <MemoryRouter initialEntries={["/settings/general"]}>
            <Routes>
              <Route path="/settings/:section" element={<SettingsPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByDisplayValue("品牌二");
      expect(screen.queryByRole("button", { name: /保存更改/ })).not.toBeInTheDocument();

      // 2. Edit field (dirty at baseRevision=2), background refetch brings rev 3, then click 放弃修改 (onReset)
      await user.clear(input);
      await user.type(input, "草稿修改");
      mockWorkspaceState.settings = {
        ...baseSettings,
        revision: 3,
        display: { ...baseSettings.display, system_name: "后台新版" },
      };
      rerender(
        <QueryClientProvider client={appQueryClient}>
          <MemoryRouter initialEntries={["/settings/general"]}>
            <Routes>
              <Route path="/settings/:section" element={<SettingsPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await user.click(screen.getByRole("button", { name: /^放弃$/ }));
      await screen.findByDisplayValue("后台新版");

      // 3. Edit again and Save -> MUST send revision: 3 (NOT stuck at 2)!
      await user.clear(input);
      await user.type(input, "品牌三");
      await user.click(screen.getByRole("button", { name: /保存更改/ }));
      await waitFor(() => expect(updateSpy).toHaveBeenCalledOnce());
      expect((updateSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(3);
    } finally {
      mockWorkspaceState.settings = originalSettings;
    }
  });

  it("syncs untouched AccountDetailPage on background refetch without showing a spurious DirtyBar", async () => {
    const makeAccount = (revision: number, name: string): AlipayAccount =>
      ({
        id: "acc_sync_1",
        revision,
        name,
        enabled: true,
        environment: "PRODUCTION",
        app_id: "20260001",
        code_payload: "https://qr.alipay.com/acc-sync-1",
        platform_public_key: null,
        application_public_key: null,
        pending_application_key: null,
        configured: false,
        deletable: true,
        sites: [],
        last_check: null,
        created_at: "2026-09-01T00:00:00.000Z",
        updated_at: "2026-09-01T00:00:00.000Z",
      }) as unknown as AlipayAccount;

    vi.spyOn(api, "getAlipayAccount").mockResolvedValue({
      data: { data: makeAccount(1, "旧账号名") },
      error: undefined,
      response: Response.json({}),
    } as never);

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/accounts/acc_sync_1"]}>
          <Routes>
            <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByDisplayValue("旧账号名");

    // Background refetch updates account revision 1 -> 2 while untouched -> MUST sync cleanly with no DirtyBar!
    act(() => {
      appQueryClient.setQueryData(["alipay-account", "acc_sync_1"], {
        data: makeAccount(2, "新账号名"),
      });
    });

    await screen.findByDisplayValue("新账号名");
    expect(screen.queryByRole("button", { name: /保存更改/ })).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByDisplayValue("新账号名"), "-draft");
    const keyLabel = "导入应用私钥（可选）";
    await user.type(screen.getByLabelText(keyLabel), "test-only");
    act(() => {
      appQueryClient.setQueryData(["alipay-account", "acc_sync_1"], {
        data: { ...makeAccount(3, "他人修改"), application_public_key: "server-key" },
      });
    });
    await waitFor(() => expect(screen.queryByLabelText(keyLabel)).not.toBeInTheDocument());
    act(() => {
      appQueryClient.setQueryData(["alipay-account", "acc_sync_1"], {
        data: makeAccount(4, "又一次修改"),
      });
    });
    expect(await screen.findByLabelText(keyLabel)).toHaveValue("");
    const update = vi.spyOn(api, "updateAlipayAccount").mockRejectedValue(new Error("conflict"));
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    const body = update.mock.calls[0]![0].body;
    expect(body).toMatchObject({ name: "新账号名-draft", revision: 2 });
    expect(body).not.toHaveProperty("private_key");
  });

  it("updates selected target site in TestPaymentForm when defaultSiteId prop changes while mounted", async () => {
    const user = userEvent.setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const createSpy = vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        order_id: "ord_test_switch",
        api_client_id: "site_2",
      },
    } as never);

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TestPaymentForm defaultSiteId="site_1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("站点一");

    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TestPaymentForm defaultSiteId="site_2" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("站点二");
    await user.click(screen.getByRole("button", { name: "创建测试订单" }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledOnce());
    expect(createSpy.mock.calls[0]![1]).toBe("site_2");
  });

  it("keeps the refund draft and prevents submission if a background refresh changes the mark", async () => {
    const user = userEvent.setup();
    const makeRefundableOrder = (refundVersion: number): AdminOrderDetail =>
      ({
        ...baseOrder,
        order_id: "ord_refund_lock",
        payment: {
          ...baseOrder.payment,
          status: "CONFIRMED",
          received_amount_cents: baseOrder.payable_amount_cents,
          confirmed_at: "2026-09-01T00:05:00.000Z",
        },
        checkout: { ...baseOrder.checkout, status: "CLOSED" },
        refund_mark: {
          marked: false,
          note: null,
          version: refundVersion,
          updated_at: null,
          updated_by: null,
        },
        reconciliation: {
          matches: [{
            payment_match_id: "receipt-1", ledger_entry_id: "entry-1", status: "SETTLED", evidence_type: "MANUAL",
            ledger_entry: {
              external_event_id: "provider-1", amount_cents: baseOrder.payable_amount_cents,
              occurred_at: "2026-09-01T00:05:00.000Z",
            },
          }],
          candidates: [], exceptions: [],
        },
        events: [{
          event_id: "confirmed-1", event_type: "PAYMENT_CONFIRMED", sequence: 2, occurred_at: "2026-09-01T00:05:00.000Z",
          details: { payment_match_id: "receipt-1" },
        }],
      }) as unknown as AdminOrderDetail;

    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({ data: makeRefundableOrder(1) });
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({
      data: [],
      page: { next_cursor: null },
    });
    const saveRefundSpy = vi
      .spyOn(siteApi, "setOrderRefundMark")
      .mockResolvedValue({ data: makeRefundableOrder(2) } as never);

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <OrderDetailView orderId="ord_refund_lock" mode="sheet" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /标记.*退款|人工退款标记/ }));

    const note = await screen.findByPlaceholderText(/支付宝退款单号/);
    await user.type(note, "测试退款");
    // Background refetch bumps refund_mark.version from 1 -> 2 while modal is open.
    act(() => {
      appQueryClient.setQueryData(["order-detail", "all", "ord_refund_lock"], {
        data: makeRefundableOrder(2),
      });
    });

    await screen.findByText(/订单、收款关联或退款标记已变化/);
    expect((note as HTMLTextAreaElement).value).toBe("测试退款");
    const save = screen.getByRole("button", { name: "保存标记" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.click(save);
    expect(saveRefundSpy).not.toHaveBeenCalled();
  });

  it("snapshots site.revision in SiteIntegrationPanel secret rotate and Client ID rename dialogs", async () => {
    const user = userEvent.setup();
    vi.spyOn(epayApi, "getSiteEpay").mockResolvedValue({
      revision: 1,
      pid: "10001",
      v1_enabled: false,
      v2_enabled: false,
      merchant_key_version: 1,
      platform_key_version: 1,
      public_origin: "https://pay.example.com",
    } as never);
    const rotateSpy = vi.spyOn(api, "rotateSiteApiSecret").mockResolvedValue({
      data: { data: { site: makeSite("site_int_1", "集成站", 4), secret: "new-sec" } },
      error: undefined,
      response: Response.json({}),
    } as never);
    const renameSpy = vi.spyOn(api, "changeSiteClientId").mockResolvedValue({
      data: { data: makeSite("site_int_1", "集成站", 5) },
      error: undefined,
      response: Response.json({}),
    } as never);

    const siteRev3 = {
      ...makeSite("site_int_1", "集成站", 3),
      secrets: { api_secret: true, webhook_secret: true },
    } as unknown as Site;
    const siteRev4 = {
      ...makeSite("site_int_1", "集成站", 4),
      secrets: { api_secret: true, webhook_secret: true },
    } as unknown as Site;

    const { rerender } = render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={siteRev3} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 1. Open rotate dialog at rev 3, bump prop to rev 4, confirm -> MUST submit rev 3.
    const rotateButtons = await screen.findAllByRole("button", { name: "轮换" });
    await user.click(rotateButtons[0]!);
    rerender(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={siteRev4} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "确认轮换" }));
    await waitFor(() => expect(rotateSpy).toHaveBeenCalledOnce());
    expect((rotateSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(3);

    // Close the generated secret modal if shown.
    const closeBtns = screen.queryAllByRole("button", { name: /关闭|知道了/ });
    if (closeBtns.length > 0) await user.click(closeBtns[0]!);

    // 2. Open rename dialog at rev 4, bump prop to rev 5, submit -> MUST submit rev 4.
    const siteRev5 = { ...siteRev4, revision: 5 } as unknown as Site;
    await user.click(screen.getByRole("button", { name: "修改 Client ID" }));
    rerender(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={siteRev5} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const input = await screen.findByLabelText(/新的公开 Client ID/i);
    await user.clear(input);
    await user.type(input, "shop-renamed-id");
    await user.click(screen.getByRole("button", { name: /保存|确认修改/ }));
    await waitFor(() => expect(renameSpy).toHaveBeenCalledOnce());
    expect((renameSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(4);
  });

  it("snapshots revision on clean-form site deletion dialog despite background refetch", async () => {
    const user = userEvent.setup();
    const deletableRev3 = { ...makeSite("site_del_1", "待删站", 3), deletable: true } as unknown as Site;
    const deletableRev4 = { ...makeSite("site_del_1", "待删站", 4), deletable: true } as unknown as Site;

    vi.spyOn(api, "getSite").mockResolvedValue({
      data: { data: deletableRev3 },
      error: undefined,
      response: Response.json({}),
    } as never);
    const deleteSpy = vi.spyOn(api, "deleteSite").mockResolvedValue({
      data: undefined,
      error: undefined,
      response: new Response(null, { status: 204 }),
    } as never);

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/sites/site_del_1/settings"]}>
          <Routes>
            <Route path="/sites/:clientId/settings" element={<SiteSettingsPage />} />
            <Route path="/sites" element={<div>Sites List</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByDisplayValue("待删站");
    await user.click(screen.getByRole("button", { name: "删除此网站" }));

    // Background refetch updates clean form revision 3 -> 4 while confirm dialog is open.
    act(() => {
      appQueryClient.setQueryData(["site", "site_del_1"], { data: deletableRev4 });
    });

    await user.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledOnce());
    expect((deleteSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(3);
  });

  it("hides stale amounts and blocks export and detail actions while a new order filter loads", async () => {
    const user = userEvent.setup();
    let resolveSiteB!: (val: { data: typeof baseOrder[]; page: { next_cursor: string | null } }) => void;
    const siteBPending = new Promise<{ data: typeof baseOrder[]; page: { next_cursor: string | null } }>(
      (resolve) => {
        resolveSiteB = resolve;
      },
    );

    const fetchOrdersSpy = vi.spyOn(siteApi, "fetchOrders").mockImplementation((_siteId, query) => {
      if (query?.api_client_id === "site_1,site_2") return siteBPending as never;
      return Promise.resolve({
        data: [
          {
            ...baseOrder,
            order_id: "ord_site_a_only",
            api_client_id: "site_1",
            site_name: "站点一",
            product_name: "站点一专属商品",
            payable_amount_cents: 5401,
            received_amount_cents: 5276,
            payment: { status: "CONFIRMED", basis: "MANUAL", received_amount_cents: 5276 },
          },
        ],
        page: { next_cursor: null },
      }) as never;
    });
    const detailSpy = vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({
      data: baseOrder as unknown as AdminOrderDetail,
    });

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/orders?site=site_1"]}>
          <Routes>
            <Route path="/orders" element={<OrdersPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const [siteARow] = await screen.findAllByText("站点一专属商品");
    expect(screen.getAllByText((_, element) => element?.textContent === "实收 ¥52.76")).toHaveLength(2);
    expect(screen.getAllByText("少收 ¥1.25 · 人工确认")).toHaveLength(2);
    expect(screen.getByText(/本页应付 ¥54.01 · 已确认实收 ¥52.76/)).toBeInTheDocument();

    // Add site_2 to the multi-site filter (site_1,site_2 stays pending, so site_1 row is now placeholder data).
    await user.click(screen.getByRole("button", { name: /筛选.*网站/ }));
    await user.click(await screen.findByText("站点二"));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(fetchOrdersSpy).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ api_client_id: "site_1,site_2" }),
        expect.anything(),
      ),
    );

    expect(screen.getByText("正在筛选订单…")).toBeInTheDocument();
    expect(siteARow).not.toBeInTheDocument();
    expect(screen.queryByText(/本页应付/)).not.toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "导出 CSV" })) {
      expect(button).toBeDisabled();
    }
    expect(detailSpy).not.toHaveBeenCalled();

    resolveSiteB({ data: [], page: { next_cursor: null } });
  });
});
