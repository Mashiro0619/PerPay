import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { Link, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiError,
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
import { ConfirmDialog } from "../src/components/confirm-dialog";
import { TestPaymentDialog, TestPaymentForm } from "../src/components/test-payment-dialog";
import { LedgerDetailView } from "../src/features/ledger/ledger-detail-view";
import { NotificationDetailView } from "../src/features/notifications/notification-detail-view";
import { OrderDetailView } from "../src/features/orders/order-detail-view";
import { MatchDetailView } from "../src/features/reconciliation/reconciliation-views";
import { SiteIntegrationPanel } from "../src/features/sites/site-integration-panel";
import { AccountDetailPage } from "../src/pages/account-detail-page";
import { AccountsPage } from "../src/pages/accounts-page";
import { NotificationsPage } from "../src/pages/notifications-page";
import { OrdersPage } from "../src/pages/orders-page";
import { SettingsPage } from "../src/pages/settings-page";
import { SiteCreatePage } from "../src/pages/site-create-page";
import { SiteSettingsPage } from "../src/pages/site-settings-page";
import * as epayApi from "../src/api/integration";
import * as siteApi from "../src/lib/site-api";
import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";
import { renderInRouter } from "./admin-render";
import { mobileMedia } from "./mobile-media";
import { checkoutFixture } from "./checkout-fixture";
import { alipayAccount, apiOk, json, order as baseOrder, settings as baseSettings, siteFields } from "./fixtures";

function makeSite(id: string, name: string, revision = 3, accepting = true): Site {
  return {
    ...siteFields(id, name, revision, {
      accepting_orders: accepting,
      notifications_enabled: false,
      notification_origin: null,
      return_origin: null,
    }),
    api_secret_configured: true,
    webhook_secret_configured: false,
    api_secret_fingerprint: null,
    webhook_secret_fingerprint: null,
    deletable: false,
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
  testPayment: { open: false, siteId: "site_1", key: 0 },
  closeTestPayment: vi.fn(),
};

vi.mock("../src/context/auth", () => ({
  useAuth: () => ({ demoReadOnly: false }),
}));

vi.mock("../src/context/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/context/workspace")>();
  return {
    ...actual,
    useWorkspace: () => mockWorkspaceState,
    useWorkspaceDialogs: () => mockWorkspaceState,
  };
});

vi.mock("../src/context/drafts", () => ({
  useDraftNavigation: () => ({ allowNextNavigation: vi.fn() }),
  useRegisterDraft: () => undefined,
}));

function createIsolatedQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function delayedRead<T>() {
  let finish: (value: T) => void;
  return {
    read: () => new Promise<T>((resolve) => { finish = resolve; }),
    resolve: (value: T) => finish(value),
  };
}

function renderRoute(
  path: string,
  element: ReactElement,
  options: { entry: string; client?: QueryClient },
) {
  return renderInRouter(
    <Routes>
      <Route path={path} element={element} />
    </Routes>,
    {
      client: options.client,
      initialEntries: [options.entry],
    },
  );
}

function makeCheckoutInitial(epoch: number, expiresInMs: number): CheckoutInitial {
  return checkoutFixture(epoch, "pct1_reg", {
    merchant_order_no: "reg-order-1",
    product_name: "回归商品",
    requested_amount_cents: 1000,
    payable_amount_cents: 1001,
    return_url: "https://shop.example.com/return",
    expiresInMs,
  });
}

function setCheckoutClock(epoch: number) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"],
  });
  vi.setSystemTime(epoch);
}

function stubPendingFetch() {
  const requests: Array<{ url: string; method: string }> = [];
  const pending = delayedRead<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({ url, method });
      return pending.read();
    }),
  );
  return { requests, resolveLatest: pending.resolve };
}

function checkoutJsonResponse(checkout: CheckoutViewOrder | null, serverTimeMs: number): Response {
  return json({ data: checkout }, 200, { date: new Date(serverTimeMs).toUTCString() });
}

function dispatchPersistedPageShow() {
  const show = new Event("pageshow") as PageTransitionEvent;
  Object.defineProperty(show, "persisted", { value: true });
  window.dispatchEvent(show);
}

function makeOrderDetail(id: string, merchantOrderNo: string, overrides?: Partial<AdminOrderDetail>): AdminOrderDetail {
  return {
    ...baseOrder,
    order_id: id,
    merchant_order_no: merchantOrderNo,
    checkout: { status: "OPEN", expires_at: "2027-09-06T01:00:00.000Z", closed_at: null },
    payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
    ...overrides,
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

function stubOrderDetailReads(detail: AdminOrderDetail) {
  vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({ data: detail });
  vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: [], page: { next_cursor: null } });
}

function makeLedger(id: string, ext: string): AdminLedgerDetail {
  return {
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
  } as unknown as AdminLedgerDetail;
}

function makeCreatedTestPayment() {
  return {
    ...baseOrder,
    return_url: null,
    checkout: { ...baseOrder.checkout, token: "test", state_url: "/test", checkout_url: "/checkout/test" },
    alipay_account_id: "acc_1",
    alipay_account_name: "测试账号",
  };
}

describe("pre-release audit UI regressions", () => {
  beforeEach(() => {
    mockWorkspaceState.siteId = null;
    mockWorkspaceState.accounts = [];
    mockWorkspaceState.testPayment = { open: false, siteId: "site_1", key: 0 };
    mockWorkspaceState.closeTestPayment.mockClear();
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
    setCheckoutClock(epoch);
    const pendingFetch = stubPendingFetch();

    const initial = makeCheckoutInitial(epoch, 60_000);
    const { container } = render(<CheckoutApp initial={initial} />);
    expect(container.querySelector("[data-qr-image]")).not.toBeNull();

    // Enter BFCache and restore via pageshow(persisted=true): stale QR MUST be hidden while revalidating!
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      dispatchPersistedPageShow();
    });
    expect(container.querySelector("[data-qr-image]")).toBeNull();

    // Server responds that the order was CLOSED while cached -> QR stays gone and CLOSED renders!
    const closedOrder: CheckoutViewOrder = {
      ...initial.checkout!,
      checkout: { status: "CLOSED", expires_at: initial.checkout!.checkout.expires_at, closed_at: new Date(epoch + 1000).toISOString() },
    };
    await act(async () => {
      pendingFetch.resolveLatest(checkoutJsonResponse(closedOrder, epoch + 1000));
      await Promise.resolve();
    });
    expect(container.querySelector("[data-qr-image]")).toBeNull();
  });

  it("does not prematurely expire a valid checkout after a slow 9-second poll response", async () => {
    const epoch = Date.UTC(2026, 8, 16, 6);
    setCheckoutClock(epoch);
    const pendingFetch = stubPendingFetch();

    // Expires 15 seconds after epoch.
    const initial = makeCheckoutInitial(epoch, 15_000);
    const ctrl = createCheckoutController(initial);
    const stop = ctrl.start();
    try {
      const req = ctrl.refresh();
      // Simulate a slow 9-second round trip where server stamps Date at epoch + 9000 (6s left!).
      await vi.advanceTimersByTimeAsync(9_000);
      pendingFetch.resolveLatest(checkoutJsonResponse(initial.checkout, epoch + 9_000));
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
    const order = makeOrderDetail(baseOrder.order_id, "legacy-" + "7".repeat(57), {
      order_origin: "UNATTRIBUTED",
      checkout: { ...baseOrder.checkout, status },
      payment: { status: "CONFIRMED", basis: "INFERRED", received_amount_cents: 100 },
    });
    stubOrderDetailReads(order);
    renderInRouter(<OrderDetailView orderId={order.order_id} mode="sheet" />);
    expect(await screen.findByText("历史订单，仅后台可查")).toBeVisible();
    expect(screen.getByText(order.merchant_order_no)).toBeVisible();
    await userEvent.setup().click(screen.getByText("更多时间与编号"));
    expect((await screen.findByText("收银台状态")).parentElement).toHaveTextContent(label);
    expect(screen.getByText(order.order_id)).toBeVisible();
    expect(screen.getAllByText("订单来源")).toHaveLength(1);
  });

  it("keeps a long order note expanded across a failed refresh and retry", async () => {
    const client = createIsolatedQueryClient();
    const order = makeOrderDetail("ord_note", "ORD-NOTE", { note: "下单\n支付\n核对\n完成" });
    stubOrderDetailReads(order);
    renderInRouter(<OrderDetailView orderId={order.order_id} mode="sheet" />, { client });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开全部" }));
    vi.mocked(siteApi.fetchOrderDetail).mockRejectedValueOnce(new Error("订单详情读取失败"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["order-detail"] });
    });
    await user.click(await screen.findByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "收起" })).toBeVisible();
  });

  it("shows the dispute timestamp and its pending notification before a delivery exists", async () => {
    const order = makeOrderDetail("ord_disputed", "ORD-DISPUTED", {
      payment: { status: "DISPUTED", basis: "NONE", received_amount_cents: null },
      events: [
        { event_id: "a", sequence: 2, event_type: "PAYMENT_CONFIRMED", occurred_at: "2026-09-06T00:00:12Z", details: {} },
        { event_id: "b", sequence: 3, event_type: "PAYMENT_DISPUTED", occurred_at: "2026-09-06T00:00:25Z", details: {} },
      ],
      notification: { notify_url: "https://shop.example.com/webhooks/perpay" },
      latest_notification: { event_type: "PAYMENT_DISPUTED", status: "UNMATERIALIZED", completed_at: null },
    });
    stubOrderDetailReads(order);
    renderInRouter(<OrderDetailView orderId={order.order_id} mode="sheet" />);
    const progress = await screen.findByRole("list", { name: "订单生命周期进度" });
    expect(progress).toHaveTextContent(/有争议.*08:00:25.*争议通知无投递记录/);
    expect(progress).not.toHaveTextContent("08:00:12");
    await userEvent.setup().click(screen.getByText("更多时间与编号"));
    expect((await screen.findByText("收银台状态")).parentElement).toHaveTextContent("已停止收款");
    expect(screen.getByText("原生 API")).toBeVisible();
  });

  it("keeps the site named all separate from the global order cache", async () => {
    const pending = delayedRead<{ data: AdminOrderDetail }>();
    const read = vi.spyOn(siteApi, "fetchOrderDetail")
      .mockResolvedValueOnce({ data: makeOrderDetail("ord_A", "GLOBAL-ONLY") })
      .mockImplementation(() => pending.read());
    const deliveries = vi.spyOn(siteApi, "fetchOrderDeliveries")
      .mockResolvedValue({ data: [], page: { next_cursor: null } });
    const { rerender } = renderInRouter(<OrderDetailView orderId="ord_A" mode="sheet" />, {
      client: createIsolatedQueryClient(),
    });
    await screen.findByText("GLOBAL-ONLY");

    rerender(<OrderDetailView orderId="ord_A" mode="sheet" siteId="all" />);
    expect(screen.queryByText("GLOBAL-ONLY")).not.toBeInTheDocument();
    expect(read).toHaveBeenLastCalledWith("all", "ord_A", expect.any(AbortSignal));
    expect(deliveries).toHaveBeenLastCalledWith("all", "ord_A", expect.any(AbortSignal));
    pending.resolve({ data: makeOrderDetail("ord_A", "SITE-ONLY") });
    expect(await screen.findByText("SITE-ONLY")).toBeVisible();
  });

  it("prevents OrderDetailView from closing order B while displaying placeholder data for order A", async () => {
    const user = userEvent.setup();
    const pendingB = delayedRead<{ data: AdminOrderDetail }>();
    vi.spyOn(siteApi, "fetchOrderDetail").mockImplementation((_siteId, id) =>
      id === "ord_A" ? Promise.resolve({ data: makeOrderDetail("ord_A", "ORD-AAA") }) : pendingB.read(),
    );
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: [], page: { next_cursor: null } });
    const closeSpy = vi.spyOn(siteApi, "closeOrder").mockResolvedValue({ data: makeOrderDetail("ord_A", "ORD-AAA") } as never);

    const { rerender } = renderInRouter(<OrderDetailView orderId="ord_A" mode="sheet" />, {
      client: createIsolatedQueryClient(),
    });

    await screen.findByText("ORD-AAA");

    // Switch drawer to ord_B while ord_B is still in flight (placeholderData still holds ord_A!).
    rerender(<OrderDetailView orderId="ord_B" mode="sheet" />);

    // Open the actions dropdown: Close action MUST NOT be offered while stale placeholder data is shown!
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(screen.queryByText("关闭收银台")).not.toBeInTheDocument();
    expect(closeSpy).not.toHaveBeenCalled();

    // Cleanly settle pending promise.
    pendingB.resolve({ data: makeOrderDetail("ord_B", "ORD-BBB") });
    await screen.findByText("ORD-BBB");
  });

  it("links a superseded failure to the latest delivery without allowing redelivery", async () => {
    const detail = makeDeliveryDetail("del_A", "ord_A");
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: {
      ...detail, is_latest: false, latest_delivery_id: "del_B",
      delivery: { ...detail.delivery, status: "DEAD_LETTER" },
    } });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });
    renderInRouter(<NotificationDetailView deliveryId="del_A" mode="sheet" />, {
      client: new QueryClient(),
    });
    expect(await screen.findByText("查看最新投递")).toBeVisible();
    expect(screen.queryByRole("button", { name: "补发通知" })).not.toBeInTheDocument();
  });

  it("keeps a failed redelivery id when an independent reminder finishes", async () => {
    const detail = makeDeliveryDetail("del_A", "ord_A");
    const gate = Promise.withResolvers<void>();
    mockWorkspaceState.sites = [];
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: {
      ...detail, delivery: { ...detail.delivery, status: "DEAD_LETTER" },
    } });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });
    const ignore = vi.spyOn(siteApi, "ignoreSelectedWorkItems").mockImplementation(async (_, body) => {
      await gate.promise;
      return { data: { ...body, type: "ALL", ignored_count: 1 } };
    });
    const send = vi.spyOn(siteApi, "redeliverWebhook").mockRejectedValue(new Error("timeout"));
    renderInRouter(<NotificationDetailView deliveryId="del_A" mode="sheet" />, { client: createIsolatedQueryClient() });

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "忽略提醒" }));
    expect(ignore).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "补发通知" }));
    await user.type(await screen.findByLabelText(/补发原因/), "核对回执");
    const confirm = screen.getByRole("button", { name: "确认补发" });
    await user.click(confirm);
    expect(send).toHaveBeenCalledOnce();
    await act(async () => gate.resolve());
    await user.click(confirm);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![2].redelivery_id).toBeTruthy();
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it("keeps a notification locked across drawer navigation until each request settles", async () => {
    mockWorkspaceState.sites = [];
    const retry = Promise.withResolvers<never>();
    const ignore = Promise.withResolvers<never>();
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockImplementation(async (_, id) => ({
      data: makeDeliveryDetail(id, "ord_A"),
    }));
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });
    const send = vi.spyOn(siteApi, "retryWebhook").mockReturnValue(retry.promise);
    vi.spyOn(siteApi, "ignoreSelectedWorkItems").mockReturnValue(ignore.promise);
    const pane = (id: string) => <NotificationDetailView key={id} deliveryId={id} mode="sheet" />;
    const { rerender } = renderInRouter(pane("del_A"), { client: createIsolatedQueryClient() });
    const user = userEvent.setup();
    const retryButton = () => screen.findByRole("button", { name: "立即重试" });
    const reminder = () => screen.getByRole("button", { name: "忽略提醒" });

    await user.click(await retryButton());
    await user.click(reminder());
    rerender(pane("del_B"));
    expect(await retryButton()).toBeEnabled();
    expect(reminder()).toBeEnabled();
    rerender(pane("del_A"));
    expect(await retryButton()).toBeDisabled();
    expect(reminder()).toBeDisabled();
    await user.click(await retryButton());
    expect(send).toHaveBeenCalledOnce();
    await act(async () => ignore.reject(new Error("timeout")));
    await waitFor(() => expect(reminder()).toBeEnabled());
    expect(await retryButton()).toBeDisabled();
    await act(async () => retry.reject(new Error("timeout")));
    await waitFor(async () => expect(await retryButton()).toBeEnabled());
  });

  it("prevents NotificationDetailView from retrying delivery B while displaying placeholder data for delivery A", async () => {
    const pendingB = delayedRead<{ data: WebhookDeliveryDetail }>();
    vi.spyOn(siteApi, "fetchWebhookDelivery").mockImplementation((_siteId, id) =>
      id === "del_A" ? Promise.resolve({ data: makeDeliveryDetail("del_A", "ord_A") }) : pendingB.read(),
    );
    const attemptsB = delayedRead<{ data: [] }>();
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockImplementation((_siteId, id) =>
      id === "del_A" ? Promise.resolve({ data: [] }) : attemptsB.read(),
    );
    const retrySpy = vi.spyOn(siteApi, "retryWebhook").mockResolvedValue({} as never);

    const { rerender } = renderInRouter(<NotificationDetailView deliveryId="del_A" mode="sheet" />, {
      client: createIsolatedQueryClient(),
    });

    await screen.findByRole("button", { name: /立即重试/ });

    // Switch to del_B while del_B is pending (placeholderData holds del_A).
    rerender(<NotificationDetailView deliveryId="del_B" mode="sheet" />);

    // Retry button must NOT be active for placeholder data.
    expect(screen.queryByRole("button", { name: /立即重试/ })).not.toBeInTheDocument();
    expect(retrySpy).not.toHaveBeenCalled();

    pendingB.resolve({ data: makeDeliveryDetail("del_B", "ord_B") });
    await screen.findByRole("button", { name: /立即重试/ });
    expect(screen.queryByText("尚未发送。")).not.toBeInTheDocument();
    await act(async () => attemptsB.resolve({ data: [] }));
    expect(await screen.findByText("尚未发送。")).toBeVisible();
  });

  it("refreshes the site catalog without leaving the next page when creation finishes late", async () => {
    const user = userEvent.setup();
    const created = makeSite("site_3", "新增站点");
    appQueryClient.setQueryData(["site-defaults"], { data: created.configuration });
    appQueryClient.setQueryData(["sites"], { data: [] });
    const pending = delayedRead<ReturnType<typeof apiOk<Site>>>();
    const create = vi.spyOn(api, "createSite").mockImplementation(pending.read);
    renderInRouter(
      <Routes>
        <Route path="/sites/new" element={<><Link to="/other">离开</Link><SiteCreatePage /></>} />
        <Route path="/other" element={<input aria-label="其他草稿" />} />
        <Route path="*" element={<div>跳转到建站结果</div>} />
      </Routes>,
      { initialEntries: ["/sites/new"] },
    );
    await user.type(await screen.findByLabelText("网站名称 *"), "新增站点");
    await user.click(screen.getByRole("button", { name: "创建网站" }));
    expect(create).toHaveBeenCalledOnce();
    await user.click(screen.getByText("离开"));
    await user.type(screen.getByLabelText("其他草稿"), "未保存");
    await act(async () => pending.resolve(apiOk(created)));
    expect(appQueryClient.getQueryState(["sites"])?.isInvalidated).toBe(true);
    expect(screen.getByLabelText("其他草稿")).toHaveValue("未保存");
  });

  it("returns to the invalid domain when saving from a different settings tab", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "getSite").mockResolvedValue(apiOk(makeSite("site_1", "站点")));
    vi.spyOn(api, "listAlipayAccounts").mockResolvedValue(apiOk([]));
    const save = vi.spyOn(api, "updateSite");
    renderRoute("/sites/:clientId/settings/:section?", <SiteSettingsPage />, {
      entry: "/sites/site_1/settings",
    });
    await user.type(await screen.findByLabelText("付款回跳域名"), "https://192.0.2.1");
    await user.click(screen.getByRole("tab", { name: "收款与策略" }));
    expect(screen.queryByLabelText("付款回跳域名")).toBeNull();
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    const field = await screen.findByLabelText("付款回跳域名");
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(save).not.toHaveBeenCalled();
  });

  it.each(["rejected", "saved"])("keeps a late %s edit on the original site", async (outcome) => {
    const user = userEvent.setup();
    const site = makeSite("site_1", "网站一", 3);
    const key = ["site", site.client_id];
    const pending = Promise.withResolvers<ReturnType<typeof apiOk<Site>>>();
    vi.spyOn(api, "getSite").mockResolvedValue(apiOk(site));
    vi.spyOn(api, "listAlipayAccounts").mockResolvedValue(apiOk([]));
    const save = vi.spyOn(api, "updateSite").mockReturnValue(pending.promise);
    renderInRouter(
      <Routes>
        <Route path="/sites/:clientId/settings/:section?" element={<>
          <Link to="/other">切换网站</Link>
          <SiteSettingsPage />
        </>} />
        <Route path="/other" element={<input aria-label="另一网站的草稿" />} />
      </Routes>,
      { initialEntries: ["/sites/site_1/settings"] },
    );
    await user.type(await screen.findByLabelText("网站名称"), "修改");
    await user.click(screen.getByRole("tab", { name: "收款与策略" }));
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    expect(save).toHaveBeenCalledOnce();
    await user.click(screen.getByText("切换网站"));
    await user.type(screen.getByLabelText("另一网站的草稿"), "新内容");
    const newer = { data: makeSite("site_1", "并发修改", 5) };
    appQueryClient.setQueryData(key, newer);
    await act(async () => {
      if (outcome === "saved") {
        pending.resolve(apiOk(makeSite("site_1", "网站一修改", 4)));
      } else {
        pending.reject(new ApiError(undefined, {
          error: { code: "validation_error", fields: { "configuration.name": "网站名称冲突" } },
        }));
      }
    });
    expect(screen.getByLabelText("另一网站的草稿")).toHaveValue("新内容");
    expect(appQueryClient.getQueryData(key)).toEqual(newer);
  });

  it("submits captured baseRevision instead of background-refetched revision when saving SiteSettingsPage", async () => {
    const user = userEvent.setup();
    const initialSite = makeSite("site_1", "原始站点", 3, true);
    const updatedByOtherAdmin = makeSite("site_1", "原始站点", 4, false);

    vi.spyOn(api, "getSite").mockResolvedValue(apiOk(initialSite));
    const updateSpy = vi.spyOn(api, "updateSite").mockResolvedValue(apiOk(makeSite("site_1", "修改后的站点", 5, true)));

    renderRoute("/sites/:clientId/settings", <SiteSettingsPage />, {
      entry: "/sites/site_1/settings",
    });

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

  it("keeps a new notification selection when a retry from the previous page finishes", async () => {
    const gate = Promise.withResolvers<void>();
    const send = vi.spyOn(siteApi, "batchRetryWebhooks").mockImplementation(async () => {
      await gate.promise;
      return { data: { accepted_count: 1, started_count: 1, queued_count: 0, skipped_count: 0, items: [] } };
    });
    vi.spyOn(siteApi, "fetchWebhookDeliveries").mockImplementation(async (_, params) => {
      const id = params.cursor ? "SECOND" : "FIRST";
      const { delivery, target, event } = makeDeliveryDetail(id, id);
      return {
        data: [{ ...delivery, target, event, is_latest: true }],
        page: { next_cursor: params.cursor ? null : "more" },
      };
    });
    renderRoute("/notifications", <NotificationsPage />, {
      entry: "/notifications",
      client: createIsolatedQueryClient(),
    });
    const user = userEvent.setup();
    const retry = () => screen.getByRole("button", { name: "立即重试" });
    const select = async (id: string) => {
      const [box] = await screen.findAllByRole("checkbox", { name: new RegExp(id) });
      await user.click(box!);
      expect(box).toHaveAttribute("aria-checked", "true");
    };
    await select("FIRST");
    await user.click(retry());
    expect(send).toHaveBeenCalledWith(null, ["FIRST"]);
    await user.click(screen.getAllByRole("button", { name: "下一页" })[0]!);
    await select("SECOND");
    await act(async () => gate.resolve());
    for (const box of screen.getAllByRole("checkbox", { name: /SECOND/ })) {
      expect(box).toHaveAttribute("aria-checked", "true");
    }
    await user.click(retry());
    expect(send).toHaveBeenLastCalledWith(null, ["SECOND"]);
  });

  it("closes a successful batch dialog even if a refresh already removed the selected delivery", async () => {
    const client = createIsolatedQueryClient();
    const gate = Promise.withResolvers<void>();
    const send = vi.spyOn(siteApi, "batchRedeliverWebhooks").mockImplementation(async (_, body) => {
      await gate.promise;
      return { data: { operation_id: body.operation_id, created_count: 1, replayed_count: 0, skipped_count: 0, items: [] } };
    });
    const { delivery, target, event } = makeDeliveryDetail("dead", "ord_1");
    const row = { ...delivery, target, event, status: "DEAD_LETTER" as const, is_latest: true };
    vi.spyOn(siteApi, "fetchWebhookDeliveries").mockResolvedValue({
      data: [row], page: { next_cursor: null },
    });
    renderRoute("/notifications", <NotificationsPage />, { entry: "/notifications", client });
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole("checkbox", { name: /ord_1/ }))[0]!);
    await user.click(screen.getByRole("button", { name: "补发通知" }));
    await user.type(await screen.findByLabelText(/补发原因/), "核实后重发");
    await user.click(screen.getByRole("button", { name: "确认补发" }));
    expect(send).toHaveBeenCalledOnce();
    act(() => {
      client.setQueriesData({ queryKey: ["notifications"] }, { data: [], page: { next_cursor: null } });
    });
    await screen.findByText("所选通知均无法补发，请重新选择。");
    await act(async () => gate.resolve());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("disables selection and batch retry on NotificationsPage while new site filter data is loading", async () => {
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
    const pendingSite2 = delayedRead<unknown>();
    vi.spyOn(siteApi, "fetchWebhookDeliveries").mockImplementation((_siteId, params) => {
      if (params.api_client_id === "site_1,site_2") {
        return pendingSite2.read() as never;
      }
      return Promise.resolve({
        data: [rowSite1],
        page: { next_cursor: null },
      }) as never;
    });

    const user = userEvent.setup();
    renderRoute("/notifications", <NotificationsPage />, {
      entry: "/notifications?site=site_1",
      client: createIsolatedQueryClient(),
    });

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

    pendingSite2.resolve({ data: [], page: { next_cursor: null } });
  });

  it("only the visible test payment form can prevent its dialog from closing", async () => {
    const first = Promise.withResolvers<never>();
    const second = Promise.withResolvers<never>();
    const create = vi.spyOn(siteApi, "createTestPayment")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const user = userEvent.setup();
    mockWorkspaceState.testPayment.open = true;
    mockWorkspaceState.accounts = [{ ...alipayAccount, id: "acc_1" }];
    const { rerender } = renderInRouter(<TestPaymentDialog />);
    const submit = () => user.click(screen.getByRole("button", { name: "创建测试订单" }));
    const close = () => user.click(screen.getByRole("button", { name: "关闭对话框" }));
    await submit();
    expect(create).toHaveBeenCalledOnce();

    mockWorkspaceState.testPayment.key++;
    rerender(<TestPaymentDialog />);
    await close();
    expect(mockWorkspaceState.closeTestPayment).toHaveBeenCalledOnce();
    await submit();
    expect(create).toHaveBeenCalledTimes(2);
    await act(async () => first.reject(new Error("old")));
    await close();
    expect(mockWorkspaceState.closeTestPayment).toHaveBeenCalledOnce();
    expect(screen.queryByText("old")).not.toBeInTheDocument();

    await act(async () => second.reject(new Error("current")));
    expect(await screen.findByText("current")).toBeVisible();
    await close();
    expect(mockWorkspaceState.closeTestPayment).toHaveBeenCalledTimes(2);
  });

  it("keeps test orders blocked while paused or unconfigured and accepts an alternate configured route", () => {
    const site = makeSite("site_1", "站点一", 1, false);
    mockWorkspaceState.sites = [site];
    mockWorkspaceState.accounts = [
      { ...alipayAccount, id: "acc_1", configured: false },
      { ...alipayAccount, id: "acc_2" },
    ];
    const create = vi.spyOn(siteApi, "createTestPayment");
    const view = renderInRouter(<TestPaymentForm defaultSiteId="site_1" />);
    const submit = screen.getByRole("button", { name: "创建测试订单" });
    expect(submit).toBeDisabled();
    expect(screen.getByText(/恢复接单/)).toBeVisible();
    site.configuration.accepting_orders = true;
    view.rerender(<TestPaymentForm defaultSiteId="site_1" />);
    expect(submit).toBeDisabled();
    expect(screen.getByRole("link", { name: "配置并启用收款账号" })).toHaveAttribute("href", "/accounts/acc_1");
    site.configuration.collection = { mode: "RANDOM", accounts: [{ account_id: "acc_1" }, { account_id: "acc_2" }] };
    view.rerender(<TestPaymentForm defaultSiteId="site_1" />);
    expect(submit).toBeEnabled();
    expect(create).not.toHaveBeenCalled();
  });

  it("preserves explicit target site #101+ via api.getSite instead of falling back to sites[0] in TestPaymentForm", async () => {
    const user = userEvent.setup();
    const site101 = makeSite("site_101", "第101个网站", 1, true);

    vi.spyOn(api, "getSite").mockResolvedValue(apiOk(site101));
    const createSpy = vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        order_id: "ord_test_101",
        api_client_id: "site_101",
      },
    } as never);

    renderInRouter(<TestPaymentForm defaultSiteId="site_101" />, {
      client: createIsolatedQueryClient(),
    });

    // Wait for site_101 to resolve and appear as the selected option.
    await screen.findByText("第101个网站");

    await user.click(screen.getByRole("button", { name: "创建测试订单" }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledOnce());
    // Target site MUST be site_101, NEVER sites[0] ("site_1")!
    expect(createSpy.mock.calls[0]![1]).toBe("site_101");
  });

  it("rejects another order's confirmation while refreshing a test payment", async () => {
    vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: makeCreatedTestPayment(),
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
    renderInRouter(<TestPaymentForm defaultSiteId="site_1" />, {
      client: createIsolatedQueryClient(),
    });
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
    vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: makeCreatedTestPayment(),
    });
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({
      data: {
        ...baseOrder,
        payment: { status: "CONFIRMED", basis, received_amount_cents: 101 },
        received_amount_cents: 101,
      },
    });
    renderInRouter(<TestPaymentForm defaultSiteId="site_1" />, {
      client: createIsolatedQueryClient(),
    });
    await user.click(screen.getByRole("button", { name: "创建测试订单" }));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByText("打开收银台")).not.toBeInTheDocument();
    expect(screen.queryByText(/统计与订单列表已同步刷新/)).not.toBeInTheDocument();
  });

  it("uses read-only GET (not POST /check) when manually refreshing during BFCache revalidation and shows offline notice when restoring offline", async () => {
    const { requests, resolveLatest } = stubPendingFetch();

    const nowMs = Date.UTC(2026, 8, 6, 0, 0, 0);
    const initial = makeCheckoutInitial(nowMs, 300_000);
    const order = initial.checkout!;

    const controller = createCheckoutController(initial);
    const stop = controller.start();
    try {
      dispatchPersistedPageShow();
      expect(controller.getSnapshot().revalidatingAfterRestore).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe("GET");

      // Clicking manual refresh while revalidating MUST stay read-only GET, NEVER POST /check!
      void controller.refresh(true);
      expect(requests).toHaveLength(2);
      expect(requests[1]!.method).toBe("GET");
      expect(requests[1]!.url.endsWith("/check")).toBe(false);

      resolveLatest(checkoutJsonResponse(order, nowMs + 500));
      await waitFor(() => expect(controller.getSnapshot().revalidatingAfterRestore).toBe(false));

      // Restoring from BFCache while offline MUST populate the offline message immediately.
      const onlineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      try {
        dispatchPersistedPageShow();
        expect(controller.getSnapshot().revalidatingAfterRestore).toBe(true);
        expect(controller.getSnapshot().message).toBeTruthy();
      } finally {
        onlineSpy.mockRestore();
      }
    } finally {
      stop();
    }
  });

  it("keeps each order delivery locked until its own retry finishes", async () => {
    const first = Promise.withResolvers<never>();
    const second = Promise.withResolvers<never>();
    const deliveries = ["PAYMENT_DISPUTED", "PAYMENT_CONFIRMED"].map((event_type, i) => {
      const detail = makeDeliveryDetail("del_" + i, "ord_A");
      return { ...detail, event: { ...detail.event, event_type }, attempts: [] };
    });
    vi.spyOn(siteApi, "fetchOrderDetail").mockResolvedValue({ data: makeOrderDetail("ord_A", "ORD-A") });
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockResolvedValue({ data: deliveries, page: { next_cursor: null } });
    const retry = vi.spyOn(siteApi, "retryWebhook")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderInRouter(<OrderDetailView orderId="ord_A" mode="sheet" />, { client: createIsolatedQueryClient() });

    const user = userEvent.setup();
    const buttons = await screen.findAllByRole("button", { name: /重试/ });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) await user.click(button);
    expect(retry.mock.calls).toEqual([[null, "del_0"], [null, "del_1"]]);
    expect(buttons[0]).toBeDisabled();
    expect(buttons[1]).toBeDisabled();
    await act(async () => first.reject(new Error("timeout")));
    expect(buttons[0]).toBeEnabled();
    expect(buttons[1]).toBeDisabled();
    await user.click(buttons[1]!);
    expect(retry).toHaveBeenCalledTimes(2);
    await act(async () => second.reject(new Error("timeout")));
    expect(buttons[1]).toBeEnabled();
  });

  it("blocks OrderDetailView delivery actions while deliveriesQuery still holds placeholder rows from order A", async () => {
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

    const pendingDeliveriesB = delayedRead<{ data: OrderWebhookDeliveryDetail[]; page: { next_cursor: null } }>();
    vi.spyOn(siteApi, "fetchOrderDetail").mockImplementation((_siteId, id) =>
      Promise.resolve({ data: makeOrderDetail(id, id === "ord_A" ? "ORD-AAA" : "ORD-BBB") }),
    );
    vi.spyOn(siteApi, "fetchOrderDeliveries").mockImplementation((_siteId, id) =>
      id === "ord_A"
        ? Promise.resolve({ data: [deliveryA], page: { next_cursor: null } })
        : pendingDeliveriesB.read(),
    );
    const retrySpy = vi.spyOn(siteApi, "retryWebhook").mockResolvedValue({ data: {} } as never);

    const { rerender } = renderInRouter(<OrderDetailView orderId="ord_A" mode="sheet" />, {
      client: createIsolatedQueryClient(),
    });

    await screen.findByRole("button", { name: /重试/ });

    // Switch to ord_B: detailQuery resolves immediately, but deliveriesQuery still holds ord_A's delivery!
    rerender(<OrderDetailView orderId="ord_B" mode="sheet" />);

    await screen.findByText("ORD-BBB");
    expect(screen.queryByRole("button", { name: /重试/ })).not.toBeInTheDocument();
    expect(retrySpy).not.toHaveBeenCalled();

    pendingDeliveriesB.resolve({ data: [], page: { next_cursor: null } });
  });

  it("discards the reversal reason when the same view switches payment matches", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    for (const id of ["first", "second"]) {
      client.setQueryData(["match-detail", null, id], {
        data: {
          payment_match_id: id, order_id: id, ledger_entry_id: id, status: "SETTLED", evidence_type: "MANUAL",
          created_at: "2026-01-01T00:00:00Z", creation_operation: { actor_type: "ADMIN" },
          order: { merchant_order_no: id, payable_amount_cents: 100, payment_status: "CONFIRMED", checkout_status: "CLOSED" },
          ledger_entry: { amount_cents: 100, external_event_id: id, occurred_at: "2026-01-01T00:00:00Z" },
        },
      });
    }
    const user = userEvent.setup();
    const { rerender } = renderInRouter(<MatchDetailView paymentMatchId="first" />, { client });
    const open = () => user.click(screen.getByRole("button", { name: "撤销关联" }));
    await open();
    await user.type(await screen.findByLabelText(/撤销原因/), "只撤销第一笔");
    rerender(<MatchDetailView paymentMatchId="second" />);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await open();
    expect(await screen.findByLabelText(/撤销原因/)).toHaveValue("");
  });

  it("hides manual settlement action in LedgerDetailView while displaying placeholder data for entry A", async () => {
    const pendingB = delayedRead<ReturnType<typeof apiOk<AdminLedgerDetail>>>();
    vi.spyOn(api, "getAdministratorLedgerEntry").mockImplementation((opts) => {
      const id = (opts as { path: { ledgerEntryId: string } }).path.ledgerEntryId;
      if (id === "led_A") {
        return Promise.resolve(apiOk(makeLedger("led_A", "EXT-AAA")));
      }
      return pendingB.read();
    });

    const { rerender } = renderInRouter(<LedgerDetailView ledgerEntryId="led_A" mode="sheet" />, {
      client: createIsolatedQueryClient(),
    });

    await screen.findByRole("button", { name: /人工关联订单/ });

    rerender(<LedgerDetailView ledgerEntryId="led_B" mode="sheet" />);

    // While led_B loads, placeholder led_A must NOT expose manual settlement button!
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /人工关联订单/ })).not.toBeInTheDocument();
    });

    pendingB.resolve(apiOk(makeLedger("led_B", "EXT-BBB")));
    await screen.findByRole("button", { name: /人工关联订单/ });

    // Returning to a cached entry has no placeholder phase to hide the old dialog.
    const lookup = vi.spyOn(api, "listManualSettlementOrders").mockResolvedValue({
      ...apiOk([]),
      data: { data: [], page: { next_cursor: null } },
    });
    await userEvent.click(screen.getByRole("button", { name: /人工关联订单/ }));
    await screen.findByRole("dialog", { name: "选择关联订单" });
    expect(lookup.mock.calls[0]?.[0]?.query?.ledger_entry_id).toBe("led_B");
    rerender(<LedgerDetailView ledgerEntryId="led_A" mode="sheet" />);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("does not revive an old ledger review after a failed refresh or loss of eligibility", async () => {
    const client = createIsolatedQueryClient();
    const entry = makeLedger("led_A", "EXT-AAA");
    const read = vi.spyOn(api, "getAdministratorLedgerEntry").mockResolvedValue(apiOk(entry));
    const lookup = vi.spyOn(api, "listManualSettlementOrders").mockResolvedValue({
      ...apiOk([]),
      data: { data: [], page: { next_cursor: null } },
    });
    const refresh = () => client.invalidateQueries({ queryKey: ["ledger-detail", "led_A"] });
    const open = async () => {
      await userEvent.click(await screen.findByRole("button", { name: "人工关联订单" }));
      await screen.findByRole("dialog", { name: "选择关联订单" });
    };

    renderInRouter(<LedgerDetailView ledgerEntryId="led_A" />, { client });
    await open();
    read.mockRejectedValueOnce(new Error("流水详情读取失败"));
    await act(refresh);
    await userEvent.click(await screen.findByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "人工关联订单" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(lookup).toHaveBeenCalledOnce();

    await open();
    read.mockResolvedValueOnce(apiOk({ ...entry, manual_settlement_allowed: false }));
    await act(refresh);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "人工关联订单" })).not.toBeInTheDocument();
    await act(refresh);
    await screen.findByRole("button", { name: "人工关联订单" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("reads autofilled credentials at submit, keeps them on failure and clears them only on success", async () => {
    vi.spyOn(api, "listAdminTokens").mockResolvedValue(apiOk([]));
    vi.spyOn(api, "listAdministratorSessions").mockResolvedValue(apiOk([]));
    vi.spyOn(api, "getAdminAccessSettings").mockResolvedValue(apiOk({
      ...baseSettings.admin_access, revision: baseSettings.revision, current_ip: "192.0.2.1",
    }));
    const first = Promise.withResolvers<never>();
    const update = vi.spyOn(api, "changeAdministratorPassword")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ data: undefined, error: undefined, response: new Response(null, { status: 204 }) });
    renderRoute("/settings/:tab", <SettingsPage />, { entry: "/settings/security" });

    const current = await screen.findByLabelText<HTMLInputElement>("当前密码");
    const next = screen.getByLabelText<HTMLInputElement>("新密码");
    const confirm = screen.getByLabelText<HTMLInputElement>("确认新密码");
    // A password manager can fill all three controls without firing React change events.
    current.value = "old-password";
    next.value = confirm.value = "another-password";
    const form = current.form!;
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith({
      body: { current_password: "old-password", new_password: "another-password" },
    });
    await act(async () => first.reject(new Error("当前密码错误")));
    expect(current).toHaveAttribute("aria-invalid", "true");
    expect(next).toHaveValue("another-password");
    fireEvent.change(current, { target: { value: "correct-password" } });
    expect(current).not.toHaveAttribute("aria-invalid");
    fireEvent.submit(form);
    await waitFor(() => expect(current).toHaveValue(""));
    expect(next).toHaveValue("");
    expect(confirm).toHaveValue("");
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("keeps confirmed access rules after failed IP refresh, then clears them on denial", async () => {
    const user = userEvent.setup();
    const access = { ...baseSettings.admin_access, revision: baseSettings.revision, current_ip: "192.0.2.17" };
    const saved = { enabled: false, cidrs: ["192.0.2.17/32"] };
    const next = { ...baseSettings, admin_access: saved, revision: access.revision + 1 };
    vi.spyOn(api, "listAdminTokens").mockResolvedValue(apiOk([]));
    vi.spyOn(api, "listAdministratorSessions").mockResolvedValue(apiOk([]));
    vi.spyOn(api, "getAdminAccessSettings")
      .mockResolvedValueOnce(apiOk(access))
      .mockRejectedValueOnce(new Error("IP 回读失败"))
      .mockResolvedValue({
        data: undefined,
        error: { error: { code: "admin_ip_not_allowed", message: "拒绝访问", request_id: "acl-denied" } },
        response: new Response(null, { status: 403 }),
      });
    vi.spyOn(api, "updateAdminAccessSettings").mockResolvedValue(apiOk(next));
    renderRoute("/settings/:tab", <SettingsPage />, { entry: "/settings/security" });
    await user.click(await screen.findByRole("button", { name: "加入当前 IP" }));
    await user.click(screen.getByRole("button", { name: /保存更改/ }));
    expect(await screen.findByText("IP 回读失败")).toBeVisible();
    expect(screen.getByText(saved.cidrs[0]!)).toBeVisible();
    expect(appQueryClient.getQueryData(["admin-access"])).toMatchObject({
      data: { ...saved, revision: next.revision },
    });

    await act(async () => { await appQueryClient.refetchQueries({ queryKey: ["admin-access"] }); });
    await waitFor(() => expect(screen.queryByLabelText("新增白名单 CIDR")).toBeNull());
    expect(screen.queryByText(saved.cidrs[0]!)).toBeNull();
    expect(appQueryClient.getQueryData(["admin-access"])).toBeUndefined();
  });

  it("keeps one revision for backup and advanced fields until a manual undo", async () => {
    const user = userEvent.setup();
    const fields = () => <Routes><Route path="/settings/:tab" element={<SettingsPage />} /></Routes>;
    const { rerender } = renderInRouter(fields(), { initialEntries: ["/settings/advanced"] });
    const keep = await screen.findByLabelText("保留份数");
    const rotation = screen.getByLabelText("令牌签名密钥轮换周期（天）");
    const edit = async (input: HTMLElement, value: string) => {
      await user.clear(input);
      await user.type(input, value);
      await user.tab();
    };
    const current = mockWorkspaceState.settings;
    try {
      await edit(keep, "14");
      mockWorkspaceState.settings = {
        ...current,
        revision: current.revision + 1,
        advanced: { ...current.advanced, checkout_key_rotation_days: 180 },
      };
      rerender(fields());
      expect(keep).toHaveDisplayValue("14");
      expect(rotation).toHaveDisplayValue("90");
      await edit(keep, "7");
      expect(rotation).toHaveDisplayValue("180");

      const backup = vi.spyOn(api, "updateBackupSettings");
      const advanced = vi.spyOn(api, "updateAdvancedSettings").mockResolvedValue(
        apiOk({ ...mockWorkspaceState.settings, revision: current.revision + 2 }),
      );
      await edit(rotation, "365");
      await user.click(screen.getByRole("button", { name: /保存更改/ }));
      expect(backup).not.toHaveBeenCalled();
      expect(advanced).toHaveBeenCalledWith(expect.objectContaining({
        body: { ...current.advanced, revision: current.revision + 1, checkout_key_rotation_days: 365 },
      }));
    } finally {
      mockWorkspaceState.settings = current;
    }
  });

  it("submits one settings write for a shortcut and click in the same turn and unlocks on failure", async () => {
    const first = Promise.withResolvers<never>();
    const display = { ...baseSettings.display, system_name: "保留草稿" };
    const update = vi.spyOn(api, "updateDisplaySettings")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(apiOk({ ...baseSettings, revision: baseSettings.revision + 1, display }));
    renderRoute("/settings/:tab", <SettingsPage />, { entry: "/settings/display" });
    const name = await screen.findByDisplayValue(baseSettings.display.system_name);
    fireEvent.change(name, { target: { value: display.system_name } });
    const save = await screen.findByRole("button", { name: /保存更改/ });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }));
      save.click();
    });
    expect(update).toHaveBeenCalledOnce();
    expect(save).toBeDisabled();
    await act(async () => first.reject(new Error("保存冲突")));
    expect(name).toHaveDisplayValue(display.system_name);
    expect(save).toBeEnabled();
    await userEvent.setup().click(save);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
  });

  it("syncs untouched DisplaySection on background refetch and resets baseRevision on onReset so second Save uses the latest revision", async () => {
    const user = userEvent.setup();
    const originalSettings = mockWorkspaceState.settings;
    mockWorkspaceState.settings = {
      ...baseSettings,
      revision: 1,
      display: { ...baseSettings.display, system_name: "品牌一" },
    };
    const updateSpy = vi.spyOn(api, "updateDisplaySettings").mockResolvedValue(
      apiOk({
        ...baseSettings,
        revision: 3,
        display: { ...baseSettings.display, system_name: "品牌三" },
      }),
    );

    const renderSettingsRoute = () => (
      <Routes>
        <Route path="/settings/:section" element={<SettingsPage />} />
      </Routes>
    );

    try {
      const { rerender } = renderInRouter(renderSettingsRoute(), {
        initialEntries: ["/settings/general"],
      });

      const input = (await screen.findByDisplayValue("品牌一")) as HTMLInputElement;

      // 1. Untouched form receives background refetch (rev 1 -> 2): MUST sync cleanly with NO DirtyBar!
      mockWorkspaceState.settings = {
        ...baseSettings,
        revision: 2,
        display: { ...baseSettings.display, system_name: "品牌二" },
      };
      rerender(renderSettingsRoute());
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
      rerender(renderSettingsRoute());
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

  it("does not carry a reason into a reopened confirmation or an action without a reason", () => {
    const confirm = vi.fn();
    const dialog = (open: boolean, reasonLabel?: string) => (
      <ConfirmDialog
        open={open}
        onOpenChange={() => {}}
        title="核对记录"
        description="确认操作"
        reasonLabel={reasonLabel}
        reasonRequired
        onConfirm={confirm}
      />
    );
    const { rerender } = render(dialog(true, "核对说明"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "上一笔说明" } });
    rerender(dialog(false, "核对说明"));
    rerender(dialog(true, "核对说明"));
    expect(screen.getByRole("textbox")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByText("请填写操作原因后再继续。")).toBeVisible();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "本次说明" } });
    rerender(dialog(true));
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(confirm).toHaveBeenCalledWith("");
  });

  it("keeps account conflict feedback and late navigation local to the creation form", async () => {
    const user = userEvent.setup();
    const pending = delayedRead<ReturnType<typeof apiOk<AlipayAccount>>>();
    const create = vi.spyOn(api, "createAlipayAccount")
      .mockRejectedValueOnce(new ApiError(new Response(null, { status: 409 }), {
        error: { code: "alipay_account_app_conflict", message: "AppID 已被占用" },
      }))
      .mockImplementation(pending.read);
    renderInRouter(
      <Routes>
        <Route path="/accounts" element={<><Link to="/other">离开</Link><AccountsPage /></>} />
        <Route path="/other" element={<input aria-label="其他草稿" />} />
        <Route path="*" element={<div>账号详情</div>} />
      </Routes>,
      { initialEntries: ["/accounts"] },
    );
    const leave = screen.getByText("离开");
    await user.click(screen.getByRole("button", { name: "添加收款账号" }));
    const submit = screen.getByRole("button", { name: "创建并配置" });
    const name = screen.getByLabelText("账号备注名称 *");
    const appId = screen.getByLabelText("开放平台 AppID（可选）");
    await user.type(name, "收款号");
    await user.type(appId, "2021009988776655");
    await user.click(submit);
    expect(appId).toHaveAttribute("aria-invalid", "true");
    expect(name).not.toHaveAttribute("aria-invalid", "true");

    await user.click(submit);
    expect(submit).toBeDisabled();
    expect(create.mock.calls[1]![0].body.operation_id).toBe(create.mock.calls[0]![0].body.operation_id);
    act(() => leave.click());
    await user.type(await screen.findByLabelText("其他草稿"), "未保存");
    await act(async () => pending.resolve(apiOk(alipayAccount)));
    expect(appQueryClient.getQueryState(["alipay-accounts"])?.isInvalidated).toBe(true);
    expect(screen.getByLabelText("其他草稿")).toHaveValue("未保存");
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

    vi.spyOn(api, "getAlipayAccount").mockResolvedValue(apiOk(makeAccount(1, "旧账号名")));

    renderRoute("/accounts/:accountId", <AccountDetailPage />, {
      entry: "/accounts/acc_sync_1",
    });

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

    const name = screen.getByLabelText("备注名称");
    await user.clear(name);
    await user.type(name, "新账号名");
    expect(await screen.findByDisplayValue("又一次修改")).toBeVisible();
    expect(screen.queryByRole("button", { name: /保存更改/ })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(keyLabel), "second-draft");
    vi.mocked(api.getAlipayAccount).mockRejectedValueOnce(new ApiError(new Response(null, { status: 403 }), {}));
    const queryKey = ["alipay-account", "acc_sync_1"];
    await act(async () => { await appQueryClient.refetchQueries({ queryKey }); });
    await waitFor(() => expect(screen.queryByLabelText(keyLabel)).not.toBeInTheDocument());
    act(() => { appQueryClient.setQueryData(queryKey, { data: makeAccount(5, "恢复访问") }); });
    expect(await screen.findByLabelText(keyLabel)).toHaveValue("");
    expect(screen.getByLabelText("备注名称")).toHaveValue("恢复访问");
  });

  it("updates selected target site in TestPaymentForm when defaultSiteId prop changes while mounted", async () => {
    const user = userEvent.setup();
    const createSpy = vi.spyOn(siteApi, "createTestPayment").mockResolvedValue({
      data: {
        ...baseOrder,
        order_id: "ord_test_switch",
        api_client_id: "site_2",
      },
    } as never);

    const { rerender } = renderInRouter(<TestPaymentForm defaultSiteId="site_1" />, {
      client: createIsolatedQueryClient(),
    });

    await screen.findByText("站点一");

    rerender(<TestPaymentForm defaultSiteId="site_2" />);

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

    stubOrderDetailReads(makeRefundableOrder(1));
    const saveRefundSpy = vi
      .spyOn(siteApi, "setOrderRefundMark")
      .mockResolvedValue({ data: makeRefundableOrder(2) } as never);

    const client = createIsolatedQueryClient();
    renderInRouter(<OrderDetailView orderId="ord_refund_lock" mode="sheet" />, { client });

    await user.click(await screen.findByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /标记.*退款|人工退款标记/ }));

    await user.type(await screen.findByPlaceholderText(/支付宝退款单号/), "测试退款");
    await user.click(screen.getByRole("switch", { name: "标记为已退款" }));

    vi.mocked(siteApi.fetchOrderDetail).mockRejectedValueOnce(new Error("订单详情读取失败"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["order-detail"] });
    });
    await user.click(await screen.findByRole("button", { name: "重试" }));
    const note = await screen.findByPlaceholderText(/支付宝退款单号/);
    expect(note).toHaveValue("测试退款");
    expect(screen.getByRole("switch", { name: "标记为已退款" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "保存标记" })).toBeEnabled();

    await user.click(screen.getByRole("switch", { name: "标记为已退款" }));
    // Background refetch bumps refund_mark.version from 1 -> 2 while modal is open.
    act(() => {
      client.setQueryData(["order-detail", null, "ord_refund_lock"], {
        data: makeRefundableOrder(2),
      });
    });

    await screen.findByText(/订单、收款关联或退款标记已变化/);
    expect((note as HTMLTextAreaElement).value).toBe("测试退款");
    const save = screen.getByRole("button", { name: "保存标记" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.click(save);
    expect(saveRefundSpy).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /标记.*退款|人工退款标记/ }));
    expect(await screen.findByPlaceholderText(/支付宝退款单号/)).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "保存标记" }));
    expect(saveRefundSpy).toHaveBeenCalledWith(null, "ord_refund_lock", expect.objectContaining({
      version: 2, payment_match_id: "receipt-1", marked: true,
    }));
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
    const rotateSpy = vi
      .spyOn(api, "rotateSiteApiSecret")
      .mockResolvedValue(apiOk({ site: makeSite("site_int_1", "集成站", 4), secret: "new-sec" }));
    const renameSpy = vi
      .spyOn(api, "changeSiteClientId")
      .mockResolvedValue(apiOk(makeSite("site_int_1", "集成站", 5)));

    const siteRev3 = {
      ...makeSite("site_int_1", "集成站", 3),
      secrets: { api_secret: true, webhook_secret: true },
    };
    const siteRev4 = {
      ...makeSite("site_int_1", "集成站", 4),
      secrets: { api_secret: true, webhook_secret: true },
    };
    const siteRev5 = { ...siteRev4, revision: 5 };

    const { rerender } = renderInRouter(<SiteIntegrationPanel site={siteRev3} onSiteUpdated={() => {}} />);

    // 1. Open rotate dialog at rev 3, bump prop to rev 4, confirm -> MUST submit rev 3.
    const rotateButtons = await screen.findAllByRole("button", { name: "轮换" });
    await user.click(rotateButtons[0]!);
    rerender(<SiteIntegrationPanel site={siteRev4} onSiteUpdated={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "确认轮换" }));
    await waitFor(() => expect(rotateSpy).toHaveBeenCalledOnce());
    expect((rotateSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(3);

    // Close the generated secret modal if shown.
    const closeBtns = screen.queryAllByRole("button", { name: /关闭|知道了/ });
    if (closeBtns.length > 0) await user.click(closeBtns[0]!);

    // 2. Open rename dialog at rev 4, bump prop to rev 5, submit -> MUST submit rev 4.
    await user.click(screen.getByRole("button", { name: "修改 Client ID" }));
    rerender(<SiteIntegrationPanel site={siteRev5} onSiteUpdated={() => {}} />);
    const input = await screen.findByLabelText(/新的公开 Client ID/i);
    await user.clear(input);
    await user.type(input, "shop-renamed-id");
    await user.click(screen.getByRole("button", { name: /保存|确认修改/ }));
    await waitFor(() => expect(renameSpy).toHaveBeenCalledOnce());
    expect((renameSpy.mock.calls[0]![0] as { body: { revision: number } }).body.revision).toBe(4);
  });

  it("snapshots revision on clean-form site deletion dialog despite background refetch", async () => {
    const user = userEvent.setup();
    const deletableRev3 = { ...makeSite("site_del_1", "待删站", 3), deletable: true };
    const deletableRev4 = { ...makeSite("site_del_1", "待删站", 4), deletable: true };

    vi.spyOn(api, "getSite").mockResolvedValue(apiOk(deletableRev3));
    const deleteSpy = vi.spyOn(api, "deleteSite").mockResolvedValue({
      data: undefined,
      error: undefined,
      response: new Response(null, { status: 204 }),
    } as never);

    renderInRouter(
      <Routes>
        <Route path="/sites/:clientId/settings" element={<SiteSettingsPage />} />
        <Route path="/sites" element={<div>Sites List</div>} />
      </Routes>,
      { initialEntries: ["/sites/site_del_1/settings"] },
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
    const viewport = mobileMedia(1280);
    const pendingSiteB = Promise.withResolvers<{ data: typeof baseOrder[]; page: { next_cursor: string | null } }>();

    const fetchOrdersSpy = vi.spyOn(siteApi, "fetchOrders").mockImplementation((_siteId, query) => {
      if (query?.api_client_id === "site_1,site_2") return pendingSiteB.promise as never;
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

    renderRoute("/orders", <OrdersPage />, {
      entry: "/orders?site=site_1",
    });

    const [siteARow] = await screen.findAllByText("站点一专属商品");
    viewport.resize(390);
    viewport.resize(1280);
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
    expect(screen.queryByText("站点一专属商品")).toBeNull();
    expect(screen.queryByText("少收 ¥1.25 · 人工确认")).toBeNull();
    expect(screen.queryByText(/本页应付/)).not.toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: "导出 CSV" })) {
      expect(button).toBeDisabled();
    }
    expect(detailSpy).not.toHaveBeenCalled();

    pendingSiteB.resolve({ data: [], page: { next_cursor: null } });
  });
});
