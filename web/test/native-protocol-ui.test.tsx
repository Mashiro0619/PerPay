import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  queryClient as appQueryClient,
  type Site,
  type WebhookAttempt,
  type WebhookDeliveryDetail,
} from "../src/api/client";
import * as epayApi from "../src/api/integration";
import { NotificationDetailView } from "../src/features/notifications/notification-detail-view";
import { SiteIntegrationPanel } from "../src/features/sites/site-integration-panel";
import { apiErrorMessage } from "../src/lib/api-errors";
import * as downloads from "../src/lib/download";
import { webhookErrorLabel } from "../src/lib/labels";
import * as siteApi from "../src/lib/site-api";

vi.mock("../src/context/auth", () => ({
  useAuth: () => ({ demoReadOnly: false }),
}));

let mockWorkspaceSites: Site[] = [];

vi.mock("../src/context/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/context/workspace")>();
  return {
    ...actual,
    useWorkspace: () => ({
      siteId: null,
      sites: mockWorkspaceSites,
      accounts: [],
      sitesLoading: false,
      settings: undefined,
      status: undefined,
      siteName: (id: string | null | undefined) => id ?? "默认站点",
      openTestPayment: vi.fn(),
    }),
  };
});

function makeSite(overrides?: Partial<Site>): Site {
  return {
    client_id: "shop_demo",
    api_client_id: "shop_demo",
    revision: 5,
    configuration: {
      name: "示例商店",
      accepting_orders: true,
      notifications_enabled: true,
      notification_origin: "https://shop.example.com",
      return_origin: "https://shop.example.com",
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
          checkout_name: "示例商店",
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
    secrets: { api_secret: true, webhook_secret: true },
    webhook_key_id: "77777777-7777-4777-8777-777777777777",
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
    deleted_at: null,
    ...overrides,
  } as unknown as Site;
}

describe("1.2.0 native protocol admin UI", () => {
  beforeEach(() => {
    appQueryClient.clear();
    mockWorkspaceSites = [];
    vi.spyOn(epayApi, "getSiteEpay").mockResolvedValue({
      client_id: "shop_demo",
      pid: "1001",
      revision: 1,
      v1_enabled: false,
      v2_enabled: false,
      v1_key_version: 1,
      merchant_key_version: 1,
      platform_key_version: 1,
      public_origin: "https://pay.example.com",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("displays webhook_key_id, gateway origin, native endpoints, view/rotate modals, initial generation copy, and decoupled native export", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "viewSiteWebhookSecret").mockResolvedValue({
      data: {
        data: {
          secret: "synthetic-webhook-secret-value",
          key_id: "77777777-7777-4777-8777-777777777777",
        },
      },
      error: undefined,
      response: Response.json({}),
    } as never);
    const rotateSpy = vi.spyOn(api, "rotateSiteWebhookSecret").mockResolvedValue({
      data: {
        data: {
          secret: "rotated-webhook-secret-value",
          key_id: "99999999-9999-4999-8999-999999999999",
          site: makeSite({
            revision: 6,
            webhook_key_id: "99999999-9999-4999-8999-999999999999",
          }),
        },
      },
      error: undefined,
      response: Response.json({}),
    } as never);

    const { rerender } = render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={makeSite()} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTitle(/77777777-7777-4777-8777-777777777777/)).toBeInTheDocument();
    expect(await screen.findByText("https://pay.example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /接口速查与配置模板/ }));
    expect(screen.getByText("/api/v1/system/status")).toBeInTheDocument();
    expect(screen.getByText("/api/v1/events/{eventId}")).toBeInTheDocument();
    expect(screen.getByText(/PERPAY_WEBHOOK_KEY_ID=<YOUR_WEBHOOK_KEY_ID>/)).toBeInTheDocument();

    // Open webhook_secret view modal -> shows secret and Webhook Key ID
    const viewButtons = screen.getAllByRole("button", { name: "查看" });
    await user.click(viewButtons[1]!);
    expect(await screen.findByText("synthetic-webhook-secret-value")).toBeInTheDocument();
    expect(screen.getByText(/Webhook Key ID（X-PerPay-Webhook-Key-Id）/)).toBeInTheDocument();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    hidden.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.queryByText("synthetic-webhook-secret-value")).not.toBeInTheDocument();

    // Rotate existing webhook_secret -> destructive rotate copy + new key_id in SecretDialog
    const rotateButtons = screen.getAllByRole("button", { name: "轮换" });
    await user.click(rotateButtons[1]!);
    expect(await screen.findByText("轮换回调通知密钥")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认轮换" }));
    await waitFor(() => expect(rotateSpy).toHaveBeenCalledOnce());
    expect(await screen.findByText("rotated-webhook-secret-value")).toBeInTheDocument();
    expect(screen.getByText(/99999999-9999-4999-8999-999999999999/)).toBeInTheDocument();
    await user.keyboard("{Escape}");

    // Re-render without api_secret or webhook_secret -> shows warning AND non-destructive "生成" dialog/result copy
    const initialApiRotateSpy = vi.spyOn(api, "rotateSiteApiSecret").mockResolvedValue({
      data: {
        data: {
          secret: "initial-api-secret-value",
          site: makeSite({
            revision: 7,
            secrets: { api_secret: true, webhook_secret: false },
            webhook_key_id: null,
          }),
        },
      },
      error: undefined,
      response: Response.json({}),
    } as never);
    rerender(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel
            site={makeSite({
              secrets: { api_secret: false, webhook_secret: false },
              webhook_key_id: null,
            })}
            onSiteUpdated={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/已开通知但尚未生成原生回调密钥/)).toBeInTheDocument();
    const generateButtons = screen.getAllByRole("button", { name: "生成" });
    await user.click(generateButtons[0]!);
    expect(await screen.findByText("生成 API 签名密钥")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认生成" }));
    await waitFor(() => expect(initialApiRotateSpy).toHaveBeenCalledOnce());
    expect(await screen.findByText("initial-api-secret-value")).toBeInTheDocument();
    expect(screen.queryByText(/旧密钥.*失效/)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(generateButtons[1]!);
    expect(await screen.findByText("生成回调通知密钥")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认生成" })).toBeInTheDocument();
  });

  it("discards a late secret even when the request completes after returning to the page", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof epayApi.viewEpaySecret>>>();
    const read = vi.spyOn(epayApi, "viewEpaySecret").mockReturnValue(pending.promise);
    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={makeSite()} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.click(screen.getByText("易支付 V1"));
    await user.click(await screen.findByRole("button", { name: "查看" }));
    const signal = read.mock.calls[0]![2];
    expect(signal.aborted).toBe(false);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(signal.aborted).toBe(true);
    await act(async () => { pending.resolve({ secret: "late-synthetic-secret", public_key: null }); });
    expect(screen.queryByText("late-synthetic-secret")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(await screen.findByText("late-synthetic-secret")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("downloads only placeholders locally for all three protocols", async () => {
    const user = userEvent.setup();
    const exportSpy = vi.spyOn(epayApi, "exportSiteIntegration");
    const download = vi.spyOn(downloads, "triggerBlobDownload").mockImplementation(() => {});
    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={makeSite()} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("https://pay.example.com");
    await user.click(screen.getByRole("button", { name: /接口速查与配置模板/ }));
    for (const [label, protocol, placeholder] of [
      ["原生 API", "native", "PERPAY_API_SECRET=<YOUR_API_SECRET>"],
      ["易支付 V1", "epay_v1", "EPAY_V1_KEY=<YOUR_EPAY_V1_KEY>"],
      ["易支付 V2", "epay_v2", "EPAY_MERCHANT_PRIVATE_KEY=<YOUR_MERCHANT_PRIVATE_KEY>"],
    ] as const) {
      await user.click(screen.getByText(label));
      await user.click(screen.getByRole("button", { name: "下载脱敏模板" }));
      const [file, filename] = download.mock.calls.at(-1)!;
      expect(filename).toBe(`perpay-${protocol}.env.example`);
      const text = await file.text();
      expect(text).toContain(`PAYMENT_PROTOCOL=${protocol}`);
      expect(text).toContain(placeholder);
      expect(text).not.toMatch(/shop_demo|1001|77777777|example\.com|示例商店/);
    }
    expect(exportSpy).not.toHaveBeenCalled();
  });

  it("allows native .env export without epay ErrorState even if getSiteEpay fails", async () => {
    const user = userEvent.setup();
    const download = vi.spyOn(downloads, "triggerBlobDownload").mockImplementation(() => {});
    vi.spyOn(epayApi, "getSiteEpay").mockRejectedValue(new Error("epay unavailable"));
    const exportSpy = vi
      .spyOn(epayApi, "exportSiteIntegration")
      .mockResolvedValue(new Blob(["PAYMENT_PROTOCOL=native\n"], { type: "text/plain" }));

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <SiteIntegrationPanel site={makeSite()} onSiteUpdated={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: /原生 HMAC API 私有配置（含密钥）/ }));
    expect(screen.queryByText(/epay unavailable/)).not.toBeInTheDocument();
    const downloadButton = screen.getByRole("button", { name: "下载含密钥的私有配置" });
    expect(downloadButton).not.toBeDisabled();
    await user.click(downloadButton);
    await waitFor(() => expect(exportSpy).toHaveBeenCalledOnce());
    expect(exportSpy.mock.calls[0]![1]).toMatchObject({
      protocol: "native",
      site_revision: 5,
      epay_revision: 0,
    });
    expect(download).toHaveBeenCalledWith(expect.any(Blob), "perpay-private-shop_demo-native.env");
  });

  it("displays latest attempt key_id, hides retry on revoked RETRY_WAIT confirmations, and translates 1.2.0 error codes", async () => {
    const user = userEvent.setup();
    const detail: WebhookDeliveryDetail = {
      is_latest: true,
      latest_delivery_id: "33333333-3333-4333-8333-333333333333",
      redelivery_blocked_reason: "payment_confirmation_revoked",
      reminder_ignored: false,
      delivery: {
        delivery_id: "33333333-3333-4333-8333-333333333333",
        event_id: "44444444-4444-4444-8444-444444444444",
        target_id: "55555555-5555-4555-8555-555555555555",
        generation: 1,
        predecessor_delivery_id: null,
        requested_by_type: "SYSTEM",
        requested_by_actor_id: null,
        reason: null,
        status: "RETRY_WAIT",
        attempt_count: 2,
        next_attempt_at: "2026-09-01T00:05:00.000Z",
        acknowledged_at: null,
        dead_lettered_at: null,
        last_error_code: "transport_cancelled_before_send",
        created_at: "2026-09-01T00:00:00.000Z",
        updated_at: "2026-09-01T00:00:02.000Z",
      },
      event: {
        event_id: "44444444-4444-4444-8444-444444444444",
        event_type: "PAYMENT_CONFIRMED",
        order_id: "11111111-1111-4111-8111-111111111111",
        order_version: 2,
        payload_fingerprint: "a".repeat(64),
        created_at: "2026-09-01T00:00:00.000Z",
        payload: { event_type: "PAYMENT_CONFIRMED" },
      },
      target: {
        target_id: "55555555-5555-4555-8555-555555555555",
        order_id: "11111111-1111-4111-8111-111111111111",
        api_client_id: "shop_demo",
        format: "NATIVE_JSON_V1",
        target_url: "https://shop.example.com/api/payments/perpay",
        allowed_origin: "https://shop.example.com",
        url_fingerprint: "b".repeat(64),
        created_at: "2026-09-01T00:00:00.000Z",
      },
    } as unknown as WebhookDeliveryDetail;
    const attempts = [
      {
        attempt_id: "66666666-6666-4666-8666-666666666661",
        attempt_number: 1,
        key_version: 1,
        key_id: "11111111-1111-4111-8111-111111111111",
        protocol: "native",
        request_method: "POST",
        request_url: "https://shop.example.com/api/payments/perpay",
        request_fingerprint: "c".repeat(64),
        request_timestamp: 1756684800000,
        request_body_fingerprint: "d".repeat(64),
        outcome: "RETRYABLE_FAILURE",
        resolved_addresses_fingerprint: null,
        connected_address: null,
        http_status: 503,
        response_bytes: 12,
        response_fingerprint: "e".repeat(64),
        ack_code: "http_status_not_ack",
        error_code: "http_status_not_ack",
        started_at: "2026-09-01T00:00:00.000Z",
        finished_at: "2026-09-01T00:00:01.000Z",
      },
      {
        attempt_id: "66666666-6666-4666-8666-666666666662",
        attempt_number: 2,
        key_version: 2,
        key_id: "88888888-8888-4888-8888-888888888888",
        protocol: "native",
        request_method: "POST",
        request_url: "https://shop.example.com/api/payments/perpay",
        request_fingerprint: "c".repeat(64),
        request_timestamp: 1756684801000,
        request_body_fingerprint: "d".repeat(64),
        outcome: "RETRYABLE_FAILURE",
        resolved_addresses_fingerprint: null,
        connected_address: null,
        http_status: null,
        response_bytes: null,
        response_fingerprint: null,
        ack_code: null,
        error_code: "transport_cancelled_before_send",
        started_at: "2026-09-01T00:00:01.000Z",
        finished_at: "2026-09-01T00:00:02.000Z",
      },
    ] as unknown as WebhookAttempt[];

    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: detail });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: attempts });

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <NotificationDetailView
            deliveryId={detail.delivery.delivery_id}
            siteId={null}
            mode="page"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const technical = await screen.findByRole("button", { name: "第 2 次投递详情" });
    await user.click(technical);
    expect(await screen.findByText(/88888888/)).toBeInTheDocument();
    // Revoked PAYMENT_CONFIRMED in RETRY_WAIT MUST NOT offer "立即重试" or "忽略提醒"
    expect(screen.queryByRole("button", { name: "立即重试" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "忽略提醒" })).not.toBeInTheDocument();
    // Expanding 技术标识 shows the latest attempt's Key ID (88888888...)
    await user.click(screen.getByRole("button", { name: /技术标识/ }));
    expect(screen.getByText("最近签名 Key ID")).toBeInTheDocument();
    expect(
      screen.getAllByTitle(/88888888-8888-4888-8888-888888888888/).length,
    ).toBeGreaterThanOrEqual(1);

    expect(webhookErrorLabel("transport_cancelled_before_send")).not.toBe("transport_cancelled_before_send");
    expect(webhookErrorLabel("response_status_invalid")).not.toBe("response_status_invalid");
    expect(webhookErrorLabel("lease_expired_outcome_unknown")).not.toBe("lease_expired_outcome_unknown");
    expect(apiErrorMessage("api_rate_limited", "fallback", 429)).not.toBe("fallback");
  });

  it("hides reminder toggle on inactive-origin deliveries that backend marks ended", async () => {
    mockWorkspaceSites = [
      makeSite({
        configuration: {
          ...makeSite().configuration,
          notification_origin: "https://new-shop.example.com",
        },
      }),
    ];
    const inactiveOriginDetail: WebhookDeliveryDetail = {
      is_latest: true,
      latest_delivery_id: "33333333-3333-4333-8333-333333333334",
      redelivery_blocked_reason: null,
      reminder_ignored: false,
      delivery: {
        delivery_id: "33333333-3333-4333-8333-333333333334",
        event_id: "44444444-4444-4444-8444-444444444445",
        target_id: "55555555-5555-4555-8555-555555555556",
        generation: 1,
        predecessor_delivery_id: null,
        requested_by_type: "SYSTEM",
        requested_by_actor_id: null,
        reason: null,
        status: "DEAD_LETTER",
        attempt_count: 12,
        next_attempt_at: null,
        acknowledged_at: null,
        dead_lettered_at: "2026-09-01T01:00:00.000Z",
        last_error_code: "http_status_not_ack",
        created_at: "2026-09-01T00:00:00.000Z",
        updated_at: "2026-09-01T01:00:00.000Z",
      },
      event: {
        event_id: "44444444-4444-4444-8444-444444444445",
        event_type: "PAYMENT_CONFIRMED",
        order_id: "11111111-1111-4111-8111-111111111112",
        order_version: 2,
        payload_fingerprint: "a".repeat(64),
        created_at: "2026-09-01T00:00:00.000Z",
        payload: { event_type: "PAYMENT_CONFIRMED" },
      },
      target: {
        target_id: "55555555-5555-4555-8555-555555555556",
        order_id: "11111111-1111-4111-8111-111111111112",
        api_client_id: "shop_demo",
        format: "NATIVE_JSON_V1",
        target_url: "https://shop.example.com/api/payments/perpay",
        allowed_origin: "https://shop.example.com",
        url_fingerprint: "b".repeat(64),
        created_at: "2026-09-01T00:00:00.000Z",
      },
    } as unknown as WebhookDeliveryDetail;

    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: inactiveOriginDetail });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });

    render(
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter>
          <NotificationDetailView
            deliveryId={inactiveOriginDetail.delivery.delivery_id}
            siteId={null}
            mode="page"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("https://shop.example.com/api/payments/perpay")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "忽略提醒" })).not.toBeInTheDocument();
  });
});
