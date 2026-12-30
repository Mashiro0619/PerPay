import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import { SiteIntegrationPanel, integrationBrief } from "../src/features/sites/site-integration-panel";
import { AdminTokensSection } from "../src/features/settings/admin-tokens";
import { apiErrorMessage } from "../src/lib/api-errors";
import * as downloads from "../src/lib/download";
import { webhookErrorLabel } from "../src/lib/labels";
import * as siteApi from "../src/lib/site-api";
import { renderInRouter } from "./admin-render";
import { apiOk, siteFields } from "./fixtures";

vi.mock("../src/context/auth", () => ({
  useAuth: () => ({ demoReadOnly: false }),
}));

let mockWorkspaceSites: Site[] = [];

vi.mock("../src/context/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/context/workspace")>();
  return {
    ...actual,
    useWorkspaceDialogs: () => ({ commandOpen: false, testPayment: { open: false, siteId: null, key: 0 } }),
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
    ...siteFields("shop_demo", "示例商店", 5, {
      accepting_orders: true,
      notifications_enabled: true,
      notification_origin: "https://shop.example.com",
      return_origin: "https://shop.example.com",
    }),
    secrets: { api_secret: true, webhook_secret: true },
    api_key_id: "aaaaaaaa-1111-4111-8111-222222222222",
    webhook_key_id: "77777777-7777-4777-8777-777777777777",
    deleted_at: null,
    ...overrides,
  };
}

function nativeDelivery(
  orderId: string,
  delivery: Pick<WebhookDeliveryDetail["delivery"],
    "delivery_id" | "target_id" | "event_id" | "status" | "attempt_count" |
    "next_attempt_at" | "dead_lettered_at" | "last_error_code" | "updated_at"
  >,
  blocked: WebhookDeliveryDetail["redelivery_blocked_reason"],
): WebhookDeliveryDetail {
  const createdAt = "2026-09-01T00:00:00.000Z";
  return {
    is_latest: true,
    latest_delivery_id: delivery.delivery_id,
    redelivery_blocked_reason: blocked,
    reminder_ignored: false,
    delivery: {
      ...delivery,
      generation: 1,
      predecessor_delivery_id: null,
      requested_by_type: "SYSTEM",
      requested_by_actor_id: null,
      reason: null,
      acknowledged_at: null,
      created_at: createdAt,
    },
    event: {
      event_id: delivery.event_id,
      event_type: "PAYMENT_CONFIRMED",
      order_id: orderId,
      order_version: 2,
      payload_fingerprint: "a".repeat(64),
      created_at: createdAt,
      payload: { event_type: "PAYMENT_CONFIRMED" },
    },
    target: {
      target_id: delivery.target_id,
      order_id: orderId,
      api_client_id: "shop_demo",
      format: "NATIVE_JSON_V2",
      target_url: "https://shop.example.com/api/payments/perpay",
      allowed_origin: "https://shop.example.com",
      url_fingerprint: "b".repeat(64),
      created_at: createdAt,
    },
  } as WebhookDeliveryDetail;
}

const epayConfig = {
  client_id: "shop_demo",
  pid: "1001",
  revision: 1,
  v1_enabled: false,
  v2_enabled: false,
  v1_key_version: 1,
  merchant_key_version: 1,
  platform_key_version: 1,
  public_origin: "https://pay.example.com",
};

function renderIntegration(site: Site = makeSite(), onSiteUpdated = () => {}) {
  return renderInRouter(<SiteIntegrationPanel site={site} onSiteUpdated={onSiteUpdated} />);
}

describe("Native v2 admin UI", () => {
  beforeEach(() => {
    appQueryClient.clear();
    mockWorkspaceSites = [];
    vi.spyOn(epayApi, "getSiteEpay").mockResolvedValue({ ...epayConfig });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("copies only placeholders for the selected protocol and keeps signature credentials separate", () => {
    const guide = integrationBrief("native");
    for (const name of ["SITE_ID", "CLIENT_ID", "API_KEY_ID", "API_SECRET", "WEBHOOK_SECRET"]) {
      expect(guide).toContain(`PERPAY_${name}=<YOUR_${name}>`);
    }
    expect(guide).toContain('{"ack":true}');
    expect(guide).not.toMatch(/pp_(?:wh|adm|api)_|PERPAY_ADMIN_TOKEN|EPAY_V1_KEY/);
    expect(integrationBrief("epay_v1")).not.toMatch(/PERPAY_API_SECRET|MERCHANT_PRIVATE_KEY/);
    expect(integrationBrief("epay_v2")).not.toMatch(/PERPAY_WEBHOOK_SECRET|EPAY_V1_KEY/);
  });

  it("issues read-only access by default, clears the one-time value on hide, and revokes by ID", async () => {
    const user = userEvent.setup();
    const token = "pp_adm_" + "a".repeat(43);
    const record = {
      name: "网站巡检", token_id: "f751e98d-34c9-4bde-afd6-2610fc301014", prefix: token.slice(0, 15),
      scopes: ["read"], expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      last_used_at: null, revoked_at: null,
    };
    const response = (data: unknown) => ({ data: { data }, response: Response.json({}) }) as never;
    const list = vi.spyOn(api, "listAdminTokens").mockResolvedValueOnce(response([]))
      .mockResolvedValue(response([record]));
    const create = vi.spyOn(api, "createAdminToken").mockResolvedValue(response({ token, record }));
    const revoke = vi.spyOn(api, "revokeAdminToken").mockResolvedValue(response({}));
    render(<QueryClientProvider client={appQueryClient}><AdminTokensSection /></QueryClientProvider>);
    await user.type(screen.getByLabelText("令牌名称"), record.name);
    await user.click(screen.getByRole("button", { name: "创建令牌" }));
    expect(await screen.findByText(token)).toBeInTheDocument();
    expect(create).toHaveBeenCalledWith({ body: expect.objectContaining({ name: record.name, scopes: ["read"] }) });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    hidden.mockRestore();
    await waitFor(() => expect(screen.queryByText(token)).not.toBeInTheDocument());
    expect(JSON.stringify(appQueryClient.getQueriesData({}))).not.toContain(token);
    await user.click(await screen.findByRole("button", { name: "吊销 " + record.name }));
    list.mockResolvedValue(response([{ ...record, revoked_at: new Date().toISOString() }]));
    await user.click(screen.getByRole("button", { name: "确认吊销" }));
    expect(revoke).toHaveBeenCalledWith({ path: { tokenId: record.token_id }, body: {} });
    expect(await screen.findByText("已吊销")).toBeInTheDocument();
  });

  it("discards an issuance response arriving after the administrator has left the page", async () => {
    const user = userEvent.setup();
    const deferred = Promise.withResolvers<never>();
    const secret = "pp_adm_" + "b".repeat(43);
    vi.spyOn(api, "listAdminTokens").mockResolvedValue({ data: { data: [] }, response: Response.json({}) } as never);
    vi.spyOn(api, "createAdminToken").mockReturnValue(deferred.promise);
    render(<QueryClientProvider client={appQueryClient}><AdminTokensSection /></QueryClientProvider>);
    await user.type(screen.getByLabelText("令牌名称"), "部署");
    await user.click(screen.getByRole("button", { name: "创建令牌" }));
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => {
      deferred.resolve({ data: { data: { token: secret } }, response: Response.json({}) } as never);
      await deferred.promise;
    });
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(JSON.stringify(appQueryClient.getQueriesData({}))).not.toContain(secret);
  });

  it("displays the API key ID, gateway origin, native endpoints, view/rotate modals, initial generation copy, and decoupled native export", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "viewSiteWebhookSecret").mockResolvedValue(
      apiOk({
        secret: "synthetic-webhook-secret-value",
        key_id: "77777777-7777-4777-8777-777777777777",
      }),
    );
    const rotateSpy = vi.spyOn(api, "rotateSiteWebhookSecret").mockResolvedValue(
      apiOk({
        secret: "rotated-webhook-secret-value",
        key_id: "99999999-9999-4999-8999-999999999999",
        site: makeSite({
          revision: 6,
          webhook_key_id: "99999999-9999-4999-8999-999999999999",
        }),
      }),
    );

    const { rerender } = renderIntegration();

    expect(screen.getByText("aaaaaaaa-1111-4111-8111-222222222222")).toBeInTheDocument();
    expect(screen.queryByText(/77777777/)).not.toBeInTheDocument();
    expect(await screen.findByText("https://pay.example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /接口速查与配置模板/ }));
    expect(screen.getByText("/api/v2/system/status")).toBeInTheDocument();
    expect(screen.getByText("/api/v2/events/{eventId}")).toBeInTheDocument();
    expect(screen.getByText(/PERPAY_API_KEY_ID=<YOUR_API_KEY_ID>/)).toBeInTheDocument();

    // Webhook verification no longer requires an external key ID.
    const viewButtons = screen.getAllByRole("button", { name: "查看" });
    await user.click(viewButtons[1]!);
    expect(await screen.findByText("synthetic-webhook-secret-value")).toBeInTheDocument();
    expect(screen.queryByText(/Webhook Key ID/)).not.toBeInTheDocument();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    hidden.mockReturnValue(false);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.queryByText("synthetic-webhook-secret-value")).not.toBeInTheDocument();

    // Rotation defaults to a 24-hour grace period.
    const rotateButtons = screen.getAllByRole("button", { name: "轮换" });
    await user.click(rotateButtons[1]!);
    expect(await screen.findByText("轮换回调通知密钥")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认轮换" }));
    await waitFor(() => expect(rotateSpy).toHaveBeenCalledOnce());
    expect(await screen.findByText("rotated-webhook-secret-value")).toBeInTheDocument();
    expect(screen.queryByText(/99999999-9999-4999-8999-999999999999/)).not.toBeInTheDocument();
    expect(rotateSpy.mock.calls[0]?.[0].body.grace_seconds).toBe(86400);
    await user.keyboard("{Escape}");

    // Re-render without api_secret or webhook_secret -> shows warning AND non-destructive "生成" dialog/result copy
    const initialApiRotateSpy = vi.spyOn(api, "rotateSiteApiSecret").mockResolvedValue(
      apiOk({
        secret: "initial-api-secret-value",
        site: makeSite({
          revision: 7,
          secrets: { api_secret: true, webhook_secret: false },
          webhook_key_id: null,
        }),
      }),
    );
    rerender(
      <SiteIntegrationPanel
        site={makeSite({
          secrets: { api_secret: false, webhook_secret: false },
          webhook_key_id: null,
        })}
        onSiteUpdated={() => {}}
      />,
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

  it("tests only the entered address, clears stale results and revokes a previous key by revision", async () => {
    const user = userEvent.setup();
    const updated = vi.fn();
    const site = makeSite({ webhook_previous_expires_at: new Date(Date.now() + 3600_000).toISOString() });
    const send = vi.spyOn(api, "testSiteWebhook").mockResolvedValue(
      apiOk({
        event_id: "aaaaaaaa-2222-4222-8222-333333333333",
        acknowledged: false,
        dns: "ok",
        tls: "ok",
        http_status: 200,
        error_code: "ack_shape_invalid",
        elapsed_ms: 30,
      }),
    );
    const revoke = vi.spyOn(api, "revokePreviousSiteWebhookSecret").mockResolvedValue(apiOk(makeSite()));
    renderIntegration(site, updated);
    await user.click(screen.getByRole("button", { name: /测试通知/ }));
    const url = screen.getByRole("textbox", { name: "通知地址" });
    await user.clear(url);
    await user.type(url, "https://shop.example.com/custom");
    await user.click(screen.getByRole("button", { name: "发送测试通知" }));
    expect(await screen.findByText("应答格式不符合约定")).toBeInTheDocument();
    expect(send.mock.calls[0]?.[0].body).toEqual({ revision: site.revision, notify_url: "https://shop.example.com/custom" });
    await user.click(screen.getByRole("button", { name: /原生 API v2 私有配置（含密钥）/ }));
    const exported = screen.getByRole("textbox", { name: /异步通知 URL/ });
    await user.type(exported, "2");
    expect(url).toHaveValue("https://shop.example.com/custom2");
    expect(screen.queryByText("应答格式不符合约定")).not.toBeInTheDocument();
    const late = Promise.withResolvers<Awaited<ReturnType<typeof api.testSiteWebhook<true>>>>();
    send.mockReturnValueOnce(late.promise);
    await user.click(screen.getByRole("button", { name: "发送测试通知" }));
    await user.type(exported, "3");
    await act(async () => late.resolve({
      data: { data: { acknowledged: true, event_id: "bbbbbbbb-2222-4222-8222-333333333333",
        dns: "ok", tls: "ok", http_status: 200, error_code: null, elapsed_ms: 40 } },
      request: new Request("https://shop.example.com/custom2"), response: Response.json({}),
    }));
    expect(screen.queryByText("接收端已签收")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "发送测试通知" }));
    expect(await screen.findByText("应答格式不符合约定")).toBeInTheDocument();
    await user.type(url, "4");
    expect(screen.queryByText("应答格式不符合约定")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "提前停用" }));
    expect(revoke).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "立即停用" }));
    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    expect(revoke.mock.calls[0]?.[0].body).toEqual({ revision: site.revision });
  });

  it.each([
    [0, "确认生成"],
    [1, "确认轮换"],
    [-1, "确认轮换"],
  ] as const)("requires a rotation warning unless V1 key version is explicitly zero (%s)", async (version, label) => {
    vi.mocked(epayApi.getSiteEpay).mockResolvedValue({ ...epayConfig, v1_key_version: version });
    const user = userEvent.setup();
    renderIntegration();
    await user.click(screen.getByText("易支付 V1"));
    await user.click(await screen.findByRole("button", { name: /^(生成|轮换)$/ }));
    expect(await screen.findByRole("button", { name: label })).toBeInTheDocument();
  });

  it("sends only one Client ID change when the form is submitted twice before rendering", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<never>();
    const rename = vi.spyOn(api, "changeSiteClientId")
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(apiOk(makeSite({ revision: 6, api_client_id: "shop-v2" })));
    renderIntegration();
    await user.click(screen.getByRole("button", { name: "修改 Client ID" }));
    const input = await screen.findByLabelText<HTMLTextAreaElement>(/新的公开 Client ID/);
    await user.clear(input);
    await user.type(input, "shop-v2");
    act(() => {
      input.form!.requestSubmit();
      input.form!.requestSubmit();
    });
    expect(rename).toHaveBeenCalledOnce();
    expect(input).toBeDisabled();
    await act(async () => pending.reject(new Error("请重试")));
    expect(input).toHaveValue("shop-v2");
    expect(input).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(rename).toHaveBeenCalledTimes(2);
    expect(rename.mock.calls[1]![0].body).toEqual(rename.mock.calls[0]![0].body);
  });

  it("invalidates a pending secret view when the administrator edits the public ID", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<ReturnType<typeof apiOk<{ secret: string; key_id: string }>>>();
    const read = vi.spyOn(api, "viewSiteApiSecret").mockReturnValueOnce(pending.promise);
    renderIntegration();
    await user.click(screen.getAllByRole("button", { name: "查看" })[0]!);
    const signal = read.mock.calls[0]![0].signal!;
    expect(signal.aborted).toBe(false);
    await user.click(screen.getByRole("button", { name: "修改 Client ID" }));
    const edit = await screen.findByRole("dialog", { name: "修改公开 API Client ID" });
    expect(signal.aborted).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(edit).not.toBeInTheDocument());
    await act(async () => pending.resolve(apiOk({ secret: "late-synthetic-secret", key_id: "key-id" })));
    expect(screen.queryByText("late-synthetic-secret")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(read).toHaveBeenCalledOnce();
  });

  it("discards a late secret even when the request completes after returning to the page", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof epayApi.viewEpaySecret>>>();
    const read = vi.spyOn(epayApi, "viewEpaySecret").mockReturnValue(pending.promise);
    renderIntegration();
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

  it("keeps a completed rotation's revision but discards its plaintext after hiding the page", async () => {
    const user = userEvent.setup();
    const updated = vi.fn();
    const site = makeSite({ revision: 6 });
    const secret = "discard-after-rotation";
    const reply = apiOk({ site, secret, key_id: site.api_key_id });
    const pending = Promise.withResolvers<typeof reply>();
    const rotate = vi.spyOn(api, "rotateSiteApiSecret").mockReturnValueOnce(pending.promise);
    renderIntegration(makeSite(), updated);
    await user.click(screen.getAllByRole("button", { name: "轮换" })[0]!);
    await user.click(await screen.findByRole("button", { name: "确认轮换" }));
    expect(rotate).toHaveBeenCalledOnce();
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => pending.resolve(reply));
    expect(updated).toHaveBeenCalledWith(site, 5);
    expect(screen.queryByText(secret)).not.toBeInTheDocument();
    expect(JSON.stringify(appQueryClient.getQueriesData({}))).not.toContain(secret);
  });

  it("preserves a requested download across a covering dialog but cancels it on protocol switch", async () => {
    const user = userEvent.setup();
    const download = vi.spyOn(downloads, "triggerBlobDownload").mockImplementation(() => {});
    const pending = Promise.withResolvers<Blob>();
    const exporting = vi.spyOn(epayApi, "exportSiteIntegration").mockReturnValueOnce(pending.promise);
    renderIntegration();
    await user.click(screen.getByRole("button", { name: /原生 API v2 私有配置（含密钥）/ }));
    await user.click(screen.getByRole("button", { name: "下载含密钥的私有配置" }));
    const signal = exporting.mock.calls[0]![2];
    await user.click(screen.getByRole("button", { name: "修改 Client ID" }));
    expect(signal.aborted).toBe(false);
    await user.keyboard("{Escape}");
    await user.click(screen.getByText("易支付 V1"));
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(new Blob(["discard"])));
    expect(download).not.toHaveBeenCalled();
  });

  it("downloads only placeholders locally for all three protocols", async () => {
    const user = userEvent.setup();
    const exportSpy = vi.spyOn(epayApi, "exportSiteIntegration");
    const download = vi.spyOn(downloads, "triggerBlobDownload").mockImplementation(() => {});
    renderIntegration();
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

    renderIntegration();

    await user.click(screen.getByRole("button", { name: /原生 API v2 私有配置（含密钥）/ }));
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
    const detail = nativeDelivery(
      "11111111-1111-4111-8111-111111111111",
      {
        delivery_id: "33333333-3333-4333-8333-333333333333",
        event_id: "44444444-4444-4444-8444-444444444444",
        target_id: "55555555-5555-4555-8555-555555555555",
        status: "RETRY_WAIT",
        attempt_count: 2,
        next_attempt_at: "2026-09-01T00:05:00.000Z",
        dead_lettered_at: null,
        last_error_code: "transport_cancelled_before_send",
        updated_at: "2026-09-01T00:00:02.000Z",
      },
      "payment_confirmation_revoked",
    );
    const firstAttempt = {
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
    } satisfies Omit<WebhookAttempt, "delivery_id">;
    const attempts = [
      firstAttempt,
      {
        ...firstAttempt,
        attempt_id: "66666666-6666-4666-8666-666666666662",
        attempt_number: 2,
        key_version: 2,
        key_id: "88888888-8888-4888-8888-888888888888",
        request_timestamp: 1756684801000,
        http_status: null,
        response_bytes: null,
        response_fingerprint: null,
        ack_code: null,
        error_code: "transport_cancelled_before_send",
        started_at: "2026-09-01T00:00:01.000Z",
        finished_at: "2026-09-01T00:00:02.000Z",
      },
    ] as WebhookAttempt[];

    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: detail });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: attempts });

    renderInRouter(
      <NotificationDetailView
        deliveryId={detail.delivery.delivery_id}
        siteId={null}
        mode="page"
      />,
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
    const inactiveOriginDetail = nativeDelivery(
      "11111111-1111-4111-8111-111111111112",
      {
        delivery_id: "33333333-3333-4333-8333-333333333334",
        event_id: "44444444-4444-4444-8444-444444444445",
        target_id: "55555555-5555-4555-8555-555555555556",
        status: "DEAD_LETTER",
        attempt_count: 12,
        next_attempt_at: null,
        dead_lettered_at: "2026-09-01T01:00:00.000Z",
        last_error_code: "http_status_not_ack",
        updated_at: "2026-09-01T01:00:00.000Z",
      },
      null,
    );

    vi.spyOn(siteApi, "fetchWebhookDelivery").mockResolvedValue({ data: inactiveOriginDetail });
    vi.spyOn(siteApi, "fetchWebhookAttempts").mockResolvedValue({ data: [] });

    renderInRouter(
      <NotificationDetailView
        deliveryId={inactiveOriginDetail.delivery.delivery_id}
        siteId={null}
        mode="page"
      />,
    );

    expect(await screen.findByText("https://shop.example.com/api/payments/perpay")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "忽略提醒" })).not.toBeInTheDocument();
  });
});
