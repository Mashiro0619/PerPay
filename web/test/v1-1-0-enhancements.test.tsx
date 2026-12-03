import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, Outlet, Route, RouterProvider, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PublicCheckoutDisplay } from "../../src/shared/checkout-display";
import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";
import { queryClient, type AdminOrderDetail, type Site, type SitePolicy, type WebhookDeliverySummary } from "../src/api/client";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import { BackupFiles } from "../src/components/backup-files";
import { Toaster } from "../src/components/ui/toast";
import { DraftProvider } from "../src/drafts";
import { RequestNoticeProvider } from "../src/lib/request-notices";
import Notifications from "../src/pages/Notifications";
import { OrderDetail } from "../src/pages/OrderDetail";
import { SiteSettingsPage } from "../src/pages/Sites";
import { WorkspaceProvider } from "../src/workspace";
import { paidOrder } from "./detail-fixtures";
import { apiError, json, orderId } from "./fixtures";

const epoch = Date.UTC(2026, 11, 3, 6, 0, 0);

function makeCheckoutOrder(displayOverrides: Partial<PublicCheckoutDisplay> = {}): CheckoutViewOrder {
  return {
    display: {
      name: "星河商城",
      help_url: "https://help.example.com",
      help_label: null,
      show_product_name: true,
      show_merchant_order_no: true,
      show_countdown: true,
      show_amount_adjustment: true,
      show_alipay_launch: true,
      show_theme_toggle: true,
      locale: "zh-CN",
      ...displayOverrides,
    },
    merchant_order_no: "ORD_LOCALE_01",
    product_name: "专业版套餐",
    currency: "CNY",
    requested_amount_cents: 1900,
    return_url: null,
    payment_instructions: {
      payable_amount_cents: 1901,
      currency: "CNY",
      collection_code_payload: "https://qr.alipay.com/fkx123456",
    },
    checkout: {
      status: "OPEN",
      expires_at: new Date(epoch + 600_000).toISOString(),
      closed_at: null,
    },
    payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
    refund: { status: "NONE" },
  };
}

function makeCheckoutInitial(order: CheckoutViewOrder): CheckoutInitial {
  return {
    serverTime: epoch,
    apiUrl: "/api/public/v1/checkouts/pct1_locale",
    qrUrl: "/api/public/v1/checkouts/pct1_locale/qr.svg",
    qrAvailable: true,
    alipayLaunchAvailable: true,
    initialError: null,
    checkout: order,
  };
}

function makeSite(clientId: string, name: string, displayOverrides: Partial<Site["configuration"]["policy"]["display"]> = {}): Site {
  return {
    secrets: { api_secret: true, webhook_secret: true },
    client_id: clientId,
    revision: 2,
    configuration: {
      name,
      accepting_orders: true,
      notifications_enabled: false,
      notification_origin: null,
      return_origin: null,
      policy: {
        orders: {
          order_ttl_seconds: 300,
          allow_zero_amount_offset: false,
          amount_offset_maximum_cents: 99,
          amount_reuse_cooldown_seconds: 600,
          pending_order_limit: null,
        },
        display: {
          checkout_name: `${name}收银台`,
          checkout_help_url: `https://help.${clientId}.example.com`,
          checkout_help_label: `${name}客服`,
          checkout_desktop_layout: "split",
          checkout_brand_accent: "alipay",
          checkout_logo_png_base64: null,
          checkout_locale: "zh-CN",
          checkout_show_locale_toggle: false,
          checkout_auto_return_seconds: null,
          checkout_show_brand: true,
          checkout_show_product_name: true,
          checkout_show_merchant_order_no: true,
          checkout_show_countdown: true,
          checkout_show_amount_adjustment: true,
          checkout_show_alipay_launch: true,
          checkout_show_theme_toggle: true,
          checkout_show_payment_instructions: true,
          checkout_show_expired_detail: true,
          checkout_show_disputed_detail: true,
          checkout_show_closed_detail: true,
          checkout_payment_instructions: null,
          checkout_adjustment_hint: null,
          checkout_notice: null,
          checkout_confirmed_detail: null,
          checkout_expired_detail: null,
          checkout_disputed_detail: null,
          checkout_closed_detail: null,
          ...displayOverrides,
        },
        notification_delivery: {
          timeout_milliseconds: 5000,
          maximum_attempts: 12,
          retry_base_seconds: 5,
          retry_maximum_seconds: 3600,
        },
      },
    },
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    deleted_at: null,
  };
}

function makeDeliverySummary(
  id: string,
  status: WebhookDeliverySummary["status"],
  productName: string,
  overrides: Partial<WebhookDeliverySummary> = {},
): WebhookDeliverySummary {
  return {
    delivery_id: id,
    event_id: "22222222-2222-4222-8222-222222222220",
    status,
    generation: 1,
    attempt_count: status === "DEAD_LETTER" ? 5 : 1,
    is_latest: true,
    redelivery_blocked_reason: null,
    next_attempt_at: status === "RETRY_WAIT" ? "2026-12-03T06:10:00.000Z" : null,
    acknowledged_at: status === "ACKNOWLEDGED" ? "2026-12-03T06:01:00.000Z" : null,
    dead_lettered_at: status === "DEAD_LETTER" ? "2026-12-03T06:05:00.000Z" : null,
    last_error_code: status === "ACKNOWLEDGED" ? null : "http_status_not_ack",
    created_at: "2026-12-03T06:00:00.000Z",
    updated_at: "2026-12-03T06:01:00.000Z",
    target_id: "11111111-1111-4111-8111-111111111110",
    predecessor_delivery_id: null,
    request_key: id,
    requested_by_type: "SYSTEM",
    requested_by_actor_id: null,
    reason: null,
    lease_expires_at: null,
    reminder_ignored: false,
    event: {
      event_type: "PAYMENT_CONFIRMED",
      order_id: orderId,
    },
    target: {
      format: "NATIVE_JSON_V1",
      url_fingerprint: "a".repeat(64),
    },
    order_summary: {
      order_id: orderId,
      api_client_id: "site_a",
      site_name: "测试站点",
      merchant_order_no: `M-${productName}`,
      product_name: productName,
      requested_amount_cents: 1900,
      payable_amount_cents: 1900,
      received_amount_cents: 1900,
      payment_confirmed_at: "2026-12-03T06:00:00.000Z",
    },
    ...overrides,
  };
}

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  document.documentElement.lang = "";
  vi.restoreAllMocks();
});

describe("v1.1.0 pre-release frontend enhancements", () => {
  it("hides checkout locale switcher by default and switches locales with sessionStorage persistence when enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ data: makeCheckoutOrder({ show_locale_toggle: false }) })),
    );
    const hiddenView = render(<CheckoutApp initial={makeCheckoutInitial(makeCheckoutOrder())} />);
    expect(screen.queryByRole("button", { name: /^语言，|^Language,|^語言，/i })).not.toBeInTheDocument();
    hiddenView.unmount();

    const enabledOrder = makeCheckoutOrder({ show_locale_toggle: true, locale: "zh-CN" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ data: enabledOrder })),
    );
    const user = userEvent.setup();
    render(<CheckoutApp initial={makeCheckoutInitial(enabledOrder)} />);
    const trigger = screen.getByRole("button", { name: /^语言，当前简体中文$/ });
    expect(trigger).toBeVisible();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitemradio", { name: "English" }));

    await waitFor(() => {
      expect(document.documentElement.lang).toBe("en");
      expect(window.sessionStorage.getItem("perpay:checkout-locale")).toBe("en");
    });
    expect(screen.getByRole("button", { name: /Language/i })).toBeVisible();
  });

  it("supports template copy from another site (preserving identity by default), apply defaults, and save defaults preserving orders & notifications", async () => {
    const currentSite = makeSite("site_a", "主站");
    const otherSite = makeSite("site_b", "精品站", {
      checkout_desktop_layout: "card",
      checkout_brand_accent: "emerald",
      checkout_show_locale_toggle: true,
      checkout_notice: "来自精品站的公告",
    });
    let defaults: { revision: number; policy: SitePolicy; updated_at: string } = {
      revision: 3,
      policy: {
        orders: {
          order_ttl_seconds: 900,
          allow_zero_amount_offset: true,
          amount_offset_maximum_cents: 50,
          amount_reuse_cooldown_seconds: 1200,
          pending_order_limit: 20,
        },
        display: {
          ...currentSite.configuration.policy.display,
          checkout_name: "默认收银台",
          checkout_brand_accent: "violet",
          checkout_notice: "默认模板公告",
        },
        notification_delivery: {
          timeout_milliseconds: 8000,
          maximum_attempts: 8,
          retry_base_seconds: 10,
          retry_maximum_seconds: 1800,
        },
      },
      updated_at: "2026-11-01T00:00:00.000Z",
    };
    const siteWrites: unknown[] = [];
    const defaultWrites: Array<{ revision: number; policy: SitePolicy }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/admin/v1/sites/site_a" && request.method === "GET") return json({ data: currentSite });
        if (path === "/api/admin/v1/sites/site_a" && request.method === "PUT") {
          siteWrites.push(await request.clone().json());
          return json({ data: currentSite });
        }
        if (path === "/api/admin/v1/sites" && request.method === "GET") {
          return json({ data: [currentSite, otherSite], page: { next_cursor: null } });
        }
        if (path === "/api/admin/v1/settings/site-defaults" && request.method === "GET") {
          return json({ data: defaults });
        }
        if (path === "/api/admin/v1/settings/site-defaults" && request.method === "PUT") {
          const body = (await request.clone().json()) as { revision: number; policy: SitePolicy };
          defaultWrites.push(body);
          defaults = { ...defaults, revision: defaults.revision + 1, policy: body.policy };
          return json({ data: defaults });
        }
        return apiError("route_not_found", "Not found", 404);
      }),
    );

    const router = createMemoryRouter(
      [
        {
          element: (
            <DraftProvider>
              <Outlet />
            </DraftProvider>
          ),
          children: [
            { path: "/sites/:clientId/settings/:section", element: <SiteSettingsPage /> },
          ],
        },
      ],
      { initialEntries: ["/sites/site_a/settings/display"] },
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </QueryClientProvider>,
    );

    // Wait for studio to mount; locale toggle hotspot should be absent by default
    const templateButton = await screen.findByRole("button", { name: /样式模板/ });
    expect(document.querySelector("[data-preview-locale-toggle]")).toBeNull();

    // 1. Copy from other site into draft (no auto-save, identity preserved by default)
    await user.click(templateButton);
    await user.click(await screen.findByRole("menuitem", { name: /从其他网站复制外观/ }));
    const copyDialog = await screen.findByRole("dialog", { name: "从其他网站复制外观" });
    await user.click(await within(copyDialog).findByRole("button", { name: "套用到当前草稿" }));

    expect(siteWrites).toHaveLength(0);
    await waitFor(() => {
      expect(document.querySelector("[data-preview-locale-toggle]")).not.toBeNull();
    });
    // Checkout name of site_a is preserved in the live preview (not replaced by 精品站收银台)
    expect(screen.getAllByText("主站收银台").length).toBeGreaterThan(0);
    expect(screen.queryByText("精品站收银台")).not.toBeInTheDocument();

    // 2. Save current draft as new site default style -> preserves orders, notifications & existing default identity
    await user.click(screen.getByRole("button", { name: /样式模板/ }));
    await user.click(await screen.findByRole("menuitem", { name: /保存为新网站默认样式/ }));
    const saveDialog = await screen.findByRole("alertdialog", { name: "保存为新网站默认样式？" });
    await user.click(within(saveDialog).getByRole("button", { name: "确认保存为默认样式" }));

    await waitFor(() => {
      expect(defaultWrites).toHaveLength(1);
    });
    expect(defaultWrites[0]!.policy.orders).toEqual(defaults.policy.orders);
    expect(defaultWrites[0]!.policy.notification_delivery).toEqual(defaults.policy.notification_delivery);
    expect(defaultWrites[0]!.policy.display.checkout_brand_accent).toBe("emerald");
    expect(defaultWrites[0]!.policy.display.checkout_show_locale_toggle).toBe(true);
    // Identity not included by default when saving template
    expect(defaultWrites[0]!.policy.display.checkout_name).toBe("默认收银台");

    // 3. Apply defaults into draft without auto-saving
    await user.click(screen.getByRole("button", { name: /样式模板/ }));
    await user.click(await screen.findByRole("menuitem", { name: /套用新网站默认样式/ }));
    const applyDialog = await screen.findByRole("dialog", { name: "套用新网站默认样式" });
    await user.click(await within(applyDialog).findByRole("button", { name: "套用到当前草稿" }));
    expect(siteWrites).toHaveLength(0);
  });

  it("paginates template source sites with after cursor and allows copying from subsequent pages", async () => {
    const currentSite = makeSite("site_a", "主站");
    const page1Site = makeSite("site_b", "第一页站点", { checkout_brand_accent: "amber" });
    const page2Site = makeSite("site_c", "第二页站点", {
      checkout_brand_accent: "rose",
      checkout_show_locale_toggle: true,
    });
    const listQueries: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/admin/v1/sites/site_a" && request.method === "GET") {
          return json({ data: currentSite });
        }
        if (url.pathname === "/api/admin/v1/sites" && request.method === "GET") {
          listQueries.push(url.search);
          if (url.searchParams.get("after") === "site_b") {
            return json({ data: [page2Site], page: { next_cursor: null } });
          }
          return json({ data: [currentSite, page1Site], page: { next_cursor: "site_b" } });
        }
        return apiError("route_not_found", "Not found", 404);
      }),
    );

    const router = createMemoryRouter(
      [
        {
          element: (
            <DraftProvider>
              <Outlet />
            </DraftProvider>
          ),
          children: [
            { path: "/sites/:clientId/settings/:section", element: <SiteSettingsPage /> },
          ],
        },
      ],
      { initialEntries: ["/sites/site_a/settings/display"] },
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: /样式模板/ }));
    await user.click(await screen.findByRole("menuitem", { name: /从其他网站复制外观/ }));
    const dialog = await screen.findByRole("dialog", { name: "从其他网站复制外观" });

    const loadMore = await within(dialog).findByRole("button", { name: "加载更多网站" });
    await user.click(loadMore);

    await waitFor(() => {
      expect(within(dialog).queryByRole("button", { name: "加载更多网站" })).not.toBeInTheDocument();
    });
    expect(listQueries).toEqual(["?limit=100", "?limit=100&after=site_b"]);

    // Select page-2 site and apply its template to the draft
    await user.click(within(dialog).getByRole("combobox", { name: "选择来源网站" }));
    await user.click(await screen.findByRole("option", { name: /第二页站点/ }));
    await user.click(within(dialog).getByRole("button", { name: "套用到当前草稿" }));

    await waitFor(() => {
      expect(document.querySelector("[data-preview-locale-toggle]")).not.toBeNull();
    });
  });

  it("downloads backup files directly and reminds administrator to store the master key separately", async () => {
    const fileName = "perpay.sqlite3.backup-2026-12-03T06-00-00.000Z-11111111-1111-4111-8111-111111111111.sqlite3";
    const sha256 = "b".repeat(64);
    const urls: string[] = [];
    let failDownload = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request | string) => {
        const rawUrl = typeof request === "string" ? request : request.url;
        urls.push(rawUrl);
        const url = new URL(rawUrl, "http://localhost");
        if (url.pathname === "/api/admin/v1/system/backups") {
          return json({
            data: {
              items: [
                { name: fileName, created_at: "2026-12-03T06:00:00.000Z", size_bytes: 2048, sha256, safety_backup: false },
              ],
            },
          });
        }
        if (url.pathname.endsWith("/download")) {
          if (failDownload) return apiError("backup_changed", "备份文件在下载前已变化，请刷新后重试。", 409);
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-type": "application/vnd.sqlite3" },
          });
        }
        return apiError("route_not_found", "Not found", 404);
      }),
    );
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:backup-test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <MemoryRouter>
            <BackupFiles blocked={false} />
          </MemoryRouter>
        </Toaster>
      </QueryClientProvider>,
    );

    const downloadButton = await screen.findByRole("button", { name: new RegExp(`下载.*${fileName}|^下载$`) });
    await user.click(downloadButton);

    await waitFor(() => {
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
    });
    expect(urls.some((item) => item.includes(`/download?expected_sha256=${sha256}`))).toBe(true);
    expect(await screen.findByText(/请将主密钥与备份文件分开保存/)).toBeVisible();

    failDownload = true;
    await user.click(screen.getByRole("button", { name: new RegExp(`下载.*${fileName}|^下载$`) }));
    expect(await screen.findByText(/备份文件在下载前已变化/)).toBeVisible();
  });

  it("allows closing OPEN+UNPAID orders directly from the footer bar with optional reason and renders timeline cleanly", async () => {
    const makeOpenOrder = (): AdminOrderDetail => ({
      ...paidOrder,
      received_amount_cents: null,
      payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
      checkout: { ...paidOrder.checkout, status: "OPEN", closed_at: null },
      reconciliation: { matches: [], exceptions: [] },
      events: [
        {
          event_id: "e0000000-0000-4000-8000-000000000001",
          sequence: 1,
          event_type: "CREATED",
          occurred_at: "2026-12-03T06:00:00.000Z",
          details: {},
        },
      ],
    });
    let currentOrder = makeOpenOrder();
    const closeBodies: Array<{ operation_id: string; reason?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === `/api/admin/v1/orders/${orderId}/actions/close`) {
          const body = (await request.clone().json()) as { operation_id: string; reason?: string };
          closeBodies.push(body);
          currentOrder = {
            ...currentOrder,
            checkout: { ...currentOrder.checkout, status: "CLOSED", closed_at: "2026-12-03T06:02:00.000Z" },
            events: [
              ...currentOrder.events,
              {
                event_id: "e0000000-0000-4000-8000-000000000002",
                sequence: 2,
                event_type: "CHECKOUT_CLOSED",
                occurred_at: "2026-12-03T06:02:00.000Z",
                details: {
                  reason: "admin_request",
                  actor_id: "admin",
                  ...(body.reason ? { admin_reason: body.reason } : {}),
                  operation_id: body.operation_id,
                },
              },
            ],
          };
          return json({ data: { order: currentOrder, replayed: false } });
        }
        if (url.pathname === `/api/admin/v1/orders/${orderId}`) return json({ data: currentOrder });
        if (url.pathname.endsWith("/notifications/deliveries")) return json({ data: [], page: { next_cursor: null } });
        return json({ data: {} });
      }),
    );

    const user = userEvent.setup();
    const firstRender = render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <MemoryRouter initialEntries={[`/orders/${orderId}`]}>
            <RequestNoticeProvider>
              <Routes>
                <Route path="/orders/:orderId" element={<OrderDetail />} />
              </Routes>
            </RequestNoticeProvider>
          </MemoryRouter>
        </Toaster>
      </QueryClientProvider>,
    );

    await screen.findByText(currentOrder.product_name);
    // Close Order button sits directly in the footer bar, not inside the overflow menu.
    const closeButton = screen.getByRole("button", { name: "关闭订单" });
    expect(closeButton.closest("[data-record-primary-actions]")).not.toBeNull();
    await user.click(closeButton);
    const dialog = await screen.findByRole("dialog", { name: "关闭订单收银台" });
    const reasonInput = within(dialog).getByLabelText("操作理由（可选）");
    expect(reasonInput).not.toBeRequired();
    // Submit directly without filling any reason.
    await user.click(within(dialog).getByRole("button", { name: "确认关闭订单" }));

    await waitFor(() => {
      expect(closeBodies).toHaveLength(1);
    });
    expect(closeBodies[0]!.reason).toBeUndefined();
    expect(closeBodies[0]!.operation_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(await screen.findByText("订单收银台已关闭")).toBeVisible();
    expect(await screen.findByText("管理员手动关闭")).toBeVisible();
    expect(screen.queryByText(/^admin：/)).not.toBeInTheDocument();
    firstRender.unmount();

    // Also verify quick reason selection still works when admin chooses to provide a reason.
    queryClient.clear();
    currentOrder = makeOpenOrder();
    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <MemoryRouter initialEntries={[`/orders/${orderId}`]}>
            <RequestNoticeProvider>
              <Routes>
                <Route path="/orders/:orderId" element={<OrderDetail />} />
              </Routes>
            </RequestNoticeProvider>
          </MemoryRouter>
        </Toaster>
      </QueryClientProvider>,
    );
    await screen.findByText(currentOrder.product_name);
    await user.click(screen.getByRole("button", { name: "关闭订单" }));
    const secondDialog = await screen.findByRole("dialog", { name: "关闭订单收银台" });
    await user.click(within(secondDialog).getByRole("button", { name: "买家取消订单" }));
    await user.click(within(secondDialog).getByRole("button", { name: "确认关闭订单" }));

    await waitFor(() => {
      expect(closeBodies).toHaveLength(2);
    });
    expect(closeBodies[1]!.reason).toBe("买家取消订单");
    expect(await screen.findByText("admin：买家取消订单")).toBeVisible();
  });

  it("enables checkboxes only for actionable notifications and supports batch retry and batch redeliver", async () => {
    const retryId1 = "11111111-1111-4111-8111-111111111111";
    const deadId1 = "22222222-2222-4222-8222-222222222222";
    const ackId = "33333333-3333-4333-8333-333333333333";
    const staleDeadId = "44444444-4444-4444-8444-444444444444";
    const rows: WebhookDeliverySummary[] = [
      makeDeliverySummary(retryId1, "RETRY_WAIT", "重试商品"),
      makeDeliverySummary(deadId1, "DEAD_LETTER", "死信商品"),
      makeDeliverySummary(ackId, "ACKNOWLEDGED", "已确认商品"),
      makeDeliverySummary(staleDeadId, "DEAD_LETTER", "历史死信商品", { is_latest: false }),
    ];
    const retryCalls: Array<{ delivery_ids: string[] }> = [];
    const redeliverCalls: Array<{ operation_id: string; reason: string; delivery_ids: string[] }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/api/admin/v1/webhooks/deliveries") {
          return json({ data: rows, page: { next_cursor: null } });
        }
        if (request.method === "POST" && url.pathname === "/api/admin/v1/webhooks/deliveries/actions/batch-retry") {
          const body = (await request.clone().json()) as { delivery_ids: string[] };
          retryCalls.push(body);
          return json({
            data: { accepted_count: body.delivery_ids.length, started_count: body.delivery_ids.length, queued_count: 0, skipped_count: 0, items: [] },
          }, 202);
        }
        if (request.method === "POST" && url.pathname === "/api/admin/v1/webhooks/deliveries/actions/batch-redeliver") {
          const body = (await request.clone().json()) as { operation_id: string; reason: string; delivery_ids: string[] };
          redeliverCalls.push(body);
          return json({
            data: { operation_id: body.operation_id, created_count: body.delivery_ids.length, replayed_count: 0, skipped_count: 0, items: [] },
          }, 201);
        }
        return json({ data: {} });
      }),
    );

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <MemoryRouter initialEntries={["/notifications"]}>
            <WorkspaceProvider>
              <RequestNoticeProvider>
                <Routes>
                  <Route path="/notifications" element={<Notifications />} />
                </Routes>
              </RequestNoticeProvider>
            </WorkspaceProvider>
          </MemoryRouter>
        </Toaster>
      </QueryClientProvider>,
    );

    const retryCheckbox = (await screen.findAllByRole("checkbox", { name: "选择通知：重试商品" }))[0]!;
    const deadCheckbox = screen.getAllByRole("checkbox", { name: "选择通知：死信商品" })[0]!;
    const ackCheckbox = screen.getAllByRole("checkbox", { name: "选择通知：已确认商品" })[0]!;
    const staleCheckbox = screen.getAllByRole("checkbox", { name: "选择通知：历史死信商品" })[0]!;

    expect(retryCheckbox).not.toHaveAttribute("aria-disabled", "true");
    expect(deadCheckbox).not.toHaveAttribute("aria-disabled", "true");
    expect(ackCheckbox).toHaveAttribute("aria-disabled", "true");
    expect(staleCheckbox).toHaveAttribute("aria-disabled", "true");

    // Select both actionable rows -> contextual bar shows both actions
    await user.click(retryCheckbox);
    await user.click(deadCheckbox);
    const bar = screen.getByRole("region", { name: "已选通知操作" });
    expect(bar).toHaveTextContent("已选 2 条通知");
    expect(within(bar).getByRole("button", { name: "批量立即重试（1）" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "批量重新发送（1）" })).toBeVisible();

    // Execute batch retry
    await user.click(within(bar).getByRole("button", { name: "批量立即重试（1）" }));
    const retryDialog = await screen.findByRole("alertdialog", { name: "批量立即重试通知" });
    await user.click(within(retryDialog).getByRole("button", { name: "确认立即重试（1 条）" }));
    await waitFor(() => {
      expect(retryCalls).toEqual([{ delivery_ids: [retryId1] }]);
    });
    expect(await screen.findByText(/已受理 1 条通知重试/)).toBeVisible();

    // Execute batch redeliver
    await user.click(screen.getAllByRole("checkbox", { name: "选择通知：死信商品" })[0]!);
    const bar2 = screen.getByRole("region", { name: "已选通知操作" });
    await user.click(within(bar2).getByRole("button", { name: "批量重新发送（1）" }));
    const redeliverDialog = await screen.findByRole("dialog", { name: "批量重新发送通知" });
    await user.click(within(redeliverDialog).getByRole("button", { name: "回调修复后手动重发" }));
    await user.click(within(redeliverDialog).getByRole("button", { name: "确认重新发送（1 条）" }));
    await waitFor(() => {
      expect(redeliverCalls).toHaveLength(1);
    });
    expect(redeliverCalls[0]!.delivery_ids).toEqual([deadId1]);
    expect(redeliverCalls[0]!.reason).toBe("回调修复后手动重发");
    expect(await screen.findByText(/已创建 1 条新通知等待发送/)).toBeVisible();
  });
});
