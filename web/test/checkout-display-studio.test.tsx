import { useState } from "react";
import { deflateSync } from "node:zlib";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient, type Site, type SitePolicy } from "../src/api/client";
import { SitePolicyFields } from "../src/components/SitePolicyFields";
import { Toaster } from "../src/components/ui/toast";
import { DraftProvider } from "../src/drafts";
import SiteDefaultsPage from "../src/pages/SiteDefaults";
import { SiteEditorPage, SiteSettingsPage } from "../src/pages/Sites";
import { json } from "./fixtures";

function makeSite(): Site {
  return {
    secrets: { api_secret: true, webhook_secret: true },
    client_id: "site_visual",
    revision: 2,
    configuration: {
      name: "可视化收银台测试站",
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
          checkout_name: "星河商店收银台",
          checkout_help_url: "https://help.example.com",
          checkout_help_label: null,
          checkout_show_product_name: true,
          checkout_show_merchant_order_no: true,
          checkout_show_countdown: true,
          checkout_show_amount_adjustment: true,
          checkout_show_alipay_launch: true,
          checkout_show_theme_toggle: true,
          checkout_payment_instructions: null,
          checkout_adjustment_hint: null,
          checkout_notice: null,
          checkout_confirmed_detail: null,
          checkout_expired_detail: null,
          checkout_disputed_detail: null,
          checkout_closed_detail: null,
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

function mountStudio() {
  let saved = makeSite();
  const writes: Array<{ revision: number; configuration: Site["configuration"] }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/admin/v1/sites/site_visual" && request.method === "GET") {
        return json({ data: saved });
      }
      if (path === "/api/admin/v1/sites/site_visual" && request.method === "PUT") {
        const body = (await request.clone().json()) as {
          revision: number;
          configuration: Site["configuration"];
        };
        writes.push(body);
        saved = {
          ...saved,
          revision: saved.revision + 1,
          configuration: body.configuration,
        };
        return json({ data: saved });
      }
      return json({ error: { code: "route_not_found", message: "Not found" } }, 404);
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
    { initialEntries: ["/sites/site_visual/settings/display"] },
  );

  render(
    <QueryClientProvider client={queryClient}>
      <Toaster>
        <RouterProvider router={router} />
      </Toaster>
    </QueryClientProvider>,
  );

  return { writes };
}

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("CheckoutDisplayStudio", () => {
  it("renders a live interactive preview, syncs hotspot clicks with inspector controls, and saves updates", async () => {
    const { writes } = mountStudio();
    const user = userEvent.setup();

    const preview = await screen.findByText("星河商店收银台");
    expect(preview).toBeVisible();
    const previewShell = document.querySelector("[data-checkout-preview]") as HTMLElement;
    expect(previewShell).toHaveAttribute("data-preview-state", "UNPAID");
    expect(previewShell).toHaveAttribute("data-preview-viewport", "desktop");
    expect(previewShell.querySelector("[data-preview-product-name]")).not.toBeNull();
    expect(previewShell.querySelector("[data-preview-breakdown]")).not.toBeNull();
    expect(previewShell.querySelector("[data-preview-adjustment-hint]")).toBeNull();

    // Toggling a module updates the live preview immediately and exposes a quick restore chip.
    const productSwitch = screen.getByRole("switch", { name: "显示商品名称" });
    await user.click(productSwitch);
    expect(previewShell.querySelector("[data-preview-product-name]")).toBeNull();
    expect(screen.getByRole("button", { name: "商品名称" })).toBeVisible();

    // Clicking a canvas hotspot switches to the matching inspector tab and focuses its control.
    await user.click(within(previewShell).getByRole("button", { name: "定位配置：待付款指引文案" }));
    const instructionsInput = screen.getByLabelText("待付款指引文案");
    expect(instructionsInput).toBeVisible();
    fireEvent.change(instructionsInput, { target: { value: "请严格支付 {amount}，完成后自动跳转。" } });
    expect(previewShell.querySelector("[data-preview-instructions]")).toHaveTextContent(
      "请严格支付 ¥19.01，完成后自动跳转。",
    );

    // Focusing a terminal copy field switches the live preview to that order state.
    const expiredInput = screen.getByLabelText("付款时间已过说明");
    fireEvent.focus(expiredInput);
    expect(previewShell).toHaveAttribute("data-preview-state", "EXPIRED");
    fireEvent.change(expiredInput, { target: { value: "超时后请点击刷新或联系客服核对。" } });
    expect(previewShell.querySelector("[data-preview-terminal-note]")).toHaveTextContent(
      "超时后请点击刷新或联系客服核对。",
    );

    // Clicking the brand hotspot switches to the brand tab and updates the live header.
    await user.click(within(previewShell).getByRole("button", { name: "定位配置：收银台名称" }));
    const nameInput = screen.getByLabelText("收银台名称");
    fireEvent.change(nameInput, { target: { value: "极光数字收银台" } });
    expect(previewShell.querySelector("[data-preview-brand-name]")).toHaveTextContent(
      "极光数字收银台",
    );

    // Saving submits PUT /api/admin/v1/sites/:clientId with the updated policy.display.
    await user.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.revision).toBe(2);
    expect(writes[0]?.configuration.policy.display).toMatchObject({
      checkout_name: "极光数字收银台",
      checkout_show_product_name: false,
      checkout_payment_instructions: "请严格支付 {amount}，完成后自动跳转。",
      checkout_expired_detail: "超时后请点击刷新或联系客服核对。",
    });
  });

  it("switches preview viewport to mobile when toggling the Alipay launch button", async () => {
    mountStudio();
    const user = userEvent.setup();

    await screen.findByText("星河商店收银台");
    const previewShell = document.querySelector("[data-checkout-preview]") as HTMLElement;
    expect(previewShell).toHaveAttribute("data-preview-viewport", "desktop");

    await user.click(screen.getByRole("switch", { name: "显示“打开支付宝”按钮" }));
    expect(previewShell).toHaveAttribute("data-preview-viewport", "mobile");
    expect(within(previewShell).queryByText("打开支付宝")).not.toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "显示“打开支付宝”按钮" }));
    expect(within(previewShell).getByText("打开支付宝")).toBeVisible();
  });

  it("shows an optional default-off confirmed copy slot that toggles and previews live", async () => {
    mountStudio();
    const user = userEvent.setup();

    await screen.findByText("星河商店收银台");
    const previewShell = document.querySelector("[data-checkout-preview]") as HTMLElement;

    await user.click(
      within(previewShell).getByRole("button", { name: "付款成功" }),
    );
    expect(previewShell).toHaveAttribute("data-preview-state", "CONFIRMED");

    const optionalSlot = within(previewShell).getByRole("button", {
      name: "启用并编辑付款成功说明（可选，默认关闭无文案）",
    });
    expect(optionalSlot).toBeVisible();

    await user.click(optionalSlot);
    const toggle = screen.getByRole("switch", { name: "启用付款成功说明" });
    expect(toggle).toBeChecked();
    const textarea = screen.getByLabelText("付款成功说明");
    expect(textarea).toBeVisible();

    fireEvent.change(textarea, {
      target: { value: "权益已自动到账，请返回商家使用。" },
    });
    expect(previewShell.querySelector("[data-preview-terminal-note]")).toHaveTextContent(
      "权益已自动到账，请返回商家使用。",
    );
    expect(
      within(previewShell).queryByRole("button", {
        name: "启用并编辑付款成功说明（可选，默认关闭无文案）",
      }),
    ).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: "付款成功说明" })).not.toBeInTheDocument();
    expect(
      within(previewShell).getByRole("button", {
        name: "启用并编辑付款成功说明（可选，默认关闭无文案）",
      }),
    ).toBeVisible();
  });

  it("allows disabling payment instructions and terminal explanations while removing mobile card rounding", async () => {
    const { writes } = mountStudio();
    const user = userEvent.setup();

    await screen.findByText("星河商店收银台");
    const previewShell = document.querySelector("[data-checkout-preview]") as HTMLElement;
    const previewCard = () => previewShell.querySelector(".checkout-preview-card") as HTMLElement;
    expect(previewShell).toHaveAttribute("data-preview-desktop-layout", "split");
    expect(previewCard()).toHaveAttribute("data-preview-split-card", "true");

    const cardOption = screen.getByRole("button", { name: /聚焦双栏卡/ });
    await user.click(cardOption);
    expect(cardOption).toHaveAttribute("aria-pressed", "true");
    expect(previewShell).toHaveAttribute("data-preview-desktop-layout", "card");
    expect(previewCard()).toHaveClass("rounded-2xl");

    const compactOption = screen.getByRole("button", { name: /居中单栏/ });
    await user.click(compactOption);
    expect(compactOption).toHaveAttribute("aria-pressed", "true");
    expect(previewShell).toHaveAttribute("data-preview-desktop-layout", "compact");
    expect(previewCard()).toHaveClass("rounded-2xl");
    expect(previewCard()).not.toHaveAttribute("data-preview-two-column");

    await user.click(within(previewShell).getByRole("button", { name: "手机" }));
    expect(previewShell).toHaveAttribute("data-preview-viewport", "mobile");
    expect(previewCard()).toHaveClass("rounded-none", "border-0", "bg-transparent");
    expect(previewCard()).toHaveAttribute("data-preview-frameless", "true");
    expect(previewShell.querySelector("[data-preview-summary]")).toHaveClass(
      "rounded-2xl",
      "bg-muted/70",
    );

    await user.click(screen.getByRole("tab", { name: "文案" }));
    const instructionsToggle = screen.getByRole("switch", { name: "显示待付款指引文案" });
    expect(instructionsToggle).toBeChecked();
    await user.click(instructionsToggle);
    expect(instructionsToggle).not.toBeChecked();
    expect(instructionsToggle).toHaveAccessibleDescription("已关闭，收银台不展示此文案。");
    expect(previewShell.querySelector("[data-preview-instructions]")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "待付款指引文案" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "待付款指引" })).toBeVisible();

    for (const [label, state] of [
      ["显示付款时间已过说明", "EXPIRED"],
      ["显示付款待商家核实说明", "DISPUTED"],
      ["显示订单已关闭说明", "CLOSED"],
    ] as const) {
      const toggle = screen.getByRole("switch", { name: label });
      expect(toggle).toBeChecked();
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(previewShell).toHaveAttribute("data-preview-state", state);
      expect(previewShell.querySelector("[data-preview-terminal-note]")).toBeNull();
    }

    await user.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.configuration.policy.display).toMatchObject({
      checkout_desktop_layout: "compact",
      checkout_show_payment_instructions: false,
      checkout_show_expired_detail: false,
      checkout_show_disputed_detail: false,
      checkout_show_closed_detail: false,
    });
  });

  it("surfaces server validation errors for copy toggle fields and binds them to the collapsed switch", async () => {
    const saved = makeSite();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/admin/v1/sites/site_visual" && request.method === "GET") {
          return json({ data: saved });
        }
        if (path === "/api/admin/v1/sites/site_visual" && request.method === "PUT") {
          return json(
            {
              error: {
                code: "validation_error",
                message: "请求参数无效。",
                fields: {
                  "configuration.policy.display.checkout_show_payment_instructions":
                    "开关参数格式无效。",
                },
              },
            },
            400,
          );
        }
        return json({ error: { code: "route_not_found", message: "Not found" } }, 404);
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
      { initialEntries: ["/sites/site_visual/settings/display"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </QueryClientProvider>,
    );

    const user = userEvent.setup();
    await screen.findByText("星河商店收银台");
    await user.click(screen.getByRole("tab", { name: "文案" }));
    const toggle = screen.getByRole("switch", { name: "显示待付款指引文案" });
    await user.click(toggle);
    await user.click(screen.getByRole("tab", { name: "模块" }));
    await user.click(screen.getByRole("button", { name: "保存配置" }));

    const errorText = await screen.findByText("开关参数格式无效。");
    expect(errorText).toBeVisible();
    const focusedToggle = screen.getByRole("switch", { name: "显示待付款指引文案" });
    expect(focusedToggle).toHaveAttribute("aria-invalid", "true");
    expect(focusedToggle).toHaveAccessibleDescription(/开关参数格式无效/);
  });
});

describe("SitePolicyFields copy toggles", () => {
  it("toggles copy fields off and on, binds collapsed descriptions and toggle errors, and restores defaults", async () => {
    const user = userEvent.setup();
    const latest: { value: SitePolicy } = {
      value: structuredClone(makeSite().configuration.policy),
    };
    function Harness({
      errors,
    }: {
      errors?: Readonly<Record<string, string>>;
    }) {
      const [policy, setPolicy] = useState<SitePolicy>(() =>
        structuredClone(latest.value),
      );
      return (
        <SitePolicyFields
          section="display"
          value={policy}
          errors={errors}
          onChange={(next) => {
            latest.value = next;
            setPolicy(next);
          }}
        />
      );
    }

    const { rerender } = render(<Harness />);
    await user.click(screen.getByRole("tab", { name: "文案" }));

    const expiredToggle = screen.getByRole("switch", { name: "显示付款时间已过说明" });
    expect(expiredToggle).toBeChecked();
    await user.click(expiredToggle);
    expect(expiredToggle).not.toBeChecked();
    expect(latest.value.display.checkout_show_expired_detail).toBe(false);
    expect(screen.queryByRole("textbox", { name: "付款时间已过说明" })).not.toBeInTheDocument();
    expect(expiredToggle).toHaveAccessibleDescription("已关闭，收银台不展示此文案。");

    rerender(
      <Harness
        errors={{
          "configuration.policy.display.checkout_show_expired_detail":
            "过期说明开关无效。",
        }}
      />,
    );
    expect(screen.getByText("过期说明开关无效。")).toBeVisible();
    expect(expiredToggle).toHaveAttribute("aria-invalid", "true");
    expect(expiredToggle).toHaveAccessibleDescription(/过期说明开关无效/);

    await user.click(screen.getByRole("button", { name: "恢复全部默认文案" }));
    expect(latest.value.display.checkout_show_expired_detail).toBe(true);
    expect(screen.getByRole("textbox", { name: "付款时间已过说明" })).toBeVisible();

    // Confirmed detail uses an optional switch matching its "默认关闭" hint.
    const confirmedToggle = screen.getByRole("switch", { name: "显示付款成功说明" });
    expect(confirmedToggle).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: "付款成功说明" })).not.toBeInTheDocument();
    await user.click(confirmedToggle);
    expect(screen.getByRole("textbox", { name: "付款成功说明" })).toBeVisible();

    // No duplicate "显示商品名称" switch across tabs and no removed "显示二维码工具栏" switch.
    await user.click(screen.getByRole("tab", { name: "基础" }));
    expect(screen.queryByRole("switch", { name: "显示商品名称" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "模块" }));
    expect(screen.getAllByRole("switch", { name: "显示商品名称" })).toHaveLength(1);
    expect(screen.queryByRole("switch", { name: /二维码工具栏/ })).not.toBeInTheDocument();
  });

  it("keeps Brand tab help label untouched when Copy tab resets all copy and disables Undo during conflict review", async () => {
    const user = userEvent.setup();
    const initial = makeSite();
    initial.configuration.policy.display.checkout_help_label = "联系专属客服";
    initial.configuration.policy.display.checkout_notice = "仅测试公告";

    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "PUT" && path === `/api/admin/v1/sites/${initial.client_id}`) {
          return json(
            {
              error: {
                code: "site_revision_conflict",
                message: "配置已被其他会话更新",
              },
            },
            409,
          );
        }
        return json({ data: initial });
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
      { initialEntries: [`/sites/${initial.client_id}/settings/display`] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <Toaster>
          <RouterProvider router={router} />
        </Toaster>
      </QueryClientProvider>,
    );

    await screen.findByText("星河商店收银台");
    await user.click(screen.getByRole("tab", { name: "文案" }));
    await user.click(screen.getByRole("button", { name: "全部恢复默认" }));

    // Help label on Brand tab must remain untouched.
    await user.click(screen.getByRole("tab", { name: "品牌" }));
    expect(screen.getByLabelText("帮助链接文案")).toHaveValue("联系专属客服");

    // Save triggers 409 conflict -> Undo button must be disabled while requiresReview is active.
    await user.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      expect(alerts.some((el) => el.textContent?.includes("网站配置已变更"))).toBe(true);
    });
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();
  });

  it("preserves concurrent name, accent, and locale edits while logo compression is still pending in both studio and defaults form", async () => {
    const user = userEvent.setup();
    const crc32 = (bytes: Uint8Array): number => {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
          crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array): Uint8Array => {
      const out = new Uint8Array(12 + data.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
      return out;
    };
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 16, false);
    ihdrView.setUint32(4, 16, false);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const validPngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(chunk("IHDR", ihdr)),
      Buffer.from(chunk("IDAT", deflateSync(new Uint8Array((1 + 16 * 3) * 16)))),
      Buffer.from(chunk("IEND", new Uint8Array(0))),
    ]);
    const validPngBlob = new Blob([validPngBytes], { type: "image/png" });
    Object.defineProperty(validPngBlob, "arrayBuffer", {
      value: async () => validPngBytes.buffer.slice(validPngBytes.byteOffset, validPngBytes.byteOffset + validPngBytes.byteLength),
    });

    const pendingToBlobCallbacks: Array<(blob: Blob | null) => void> = [];
    const origCreateImageBitmap = globalThis.createImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 128, height: 128, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      pendingToBlobCallbacks.push(cb);
    });

    try {
      // 1. CheckoutDisplayStudio
      const initial = makeSite();
      vi.stubGlobal("fetch", vi.fn(async () => json({ data: initial })));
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
        { initialEntries: [`/sites/${initial.client_id}/settings/display`] },
      );

      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={router} />
          </Toaster>
        </QueryClientProvider>,
      );

      await screen.findByText("星河商店收银台");
      await user.click(screen.getByRole("tab", { name: "品牌" }));

      const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      const file = new File([validPngBytes], "brand.png", { type: "image/png" });
      fireEvent.change(fileInput, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));

      // Edit name, accent, and locale while compression is still in progress.
      const nameInput = screen.getByLabelText("收银台名称");
      await user.clear(nameInput);
      await user.type(nameInput, "星河旗舰店");
      await user.click(screen.getByRole("button", { name: /翠绿/ }));
      await user.click(screen.getByRole("button", { name: "English" }));

      // Finish async logo compression -> must apply logo onto the latest draft without reverting edits.
      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
      });

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("更换 Logo");
      });
      expect(screen.getByLabelText("收银台名称")).toHaveValue("星河旗舰店");
      expect(screen.getByRole("button", { name: /翠绿/ })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
      unmount();

      // 2. SitePolicyFields (used by SiteDefaults & Sites forms)
      const latest: { value: SitePolicy } = { value: structuredClone(makeSite().configuration.policy) };
      function PolicyHarness() {
        const [policy, setPolicy] = useState<SitePolicy>(() => structuredClone(makeSite().configuration.policy));
        latest.value = policy;
        return (
          <SitePolicyFields
            section="display"
            value={policy}
            errors={{}}
            onChange={(next) => {
              latest.value = next;
              setPolicy(next);
            }}
          />
        );
      }

      render(<PolicyHarness />);
      const defaultsFileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      fireEvent.change(defaultsFileInput, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));

      const defaultsNameInput = screen.getByLabelText("收银台名称");
      await user.clear(defaultsNameInput);
      await user.type(defaultsNameInput, "默认模板新名称");
      await user.click(screen.getByRole("button", { name: /靛青/ }));
      await user.click(screen.getByRole("button", { name: "繁體中文" }));

      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
      });

      await waitFor(() => {
        expect(latest.value.display.checkout_logo_png_base64).toBe(validPngBytes.toString("base64"));
      });
      expect(latest.value.display.checkout_name).toBe("默认模板新名称");
      expect(latest.value.display.checkout_brand_accent).toBe("indigo");
      expect(latest.value.display.checkout_locale).toBe("zh-TW");
    } finally {
      toBlobSpy.mockRestore();
      ctxSpy.mockRestore();
      vi.stubGlobal("createImageBitmap", origCreateImageBitmap);
    }
  });

  it("disables saving while logo compression is pending in both studio and site defaults form so selected logos cannot be dropped", async () => {
    const user = userEvent.setup();
    const crc32 = (bytes: Uint8Array): number => {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
          crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array): Uint8Array => {
      const out = new Uint8Array(12 + data.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
      return out;
    };
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 16, false);
    ihdrView.setUint32(4, 16, false);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const validPngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(chunk("IHDR", ihdr)),
      Buffer.from(chunk("IDAT", deflateSync(new Uint8Array((1 + 16 * 3) * 16)))),
      Buffer.from(chunk("IEND", new Uint8Array(0))),
    ]);
    const validPngBase64 = validPngBytes.toString("base64");
    const validPngBlob = new Blob([validPngBytes], { type: "image/png" });
    Object.defineProperty(validPngBlob, "arrayBuffer", {
      value: async () => validPngBytes.buffer.slice(validPngBytes.byteOffset, validPngBytes.byteOffset + validPngBytes.byteLength),
    });

    const pendingToBlobCallbacks: Array<(blob: Blob | null) => void> = [];
    const origCreateImageBitmap = globalThis.createImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 128, height: 128, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      pendingToBlobCallbacks.push(cb);
    });

    try {
      // 1. CheckoutDisplayStudio: already dirty before starting logo upload -> save must be disabled during compression.
      const initial = makeSite();
      let studioPutBody: { configuration: { policy: SitePolicy } } | null = null;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (request.method === "PUT" && path === `/api/admin/v1/sites/${initial.client_id}`) {
            studioPutBody = (await request.json()) as { configuration: { policy: SitePolicy } };
            return json({ data: { ...initial, revision: initial.revision + 1, configuration: studioPutBody.configuration } });
          }
          return json({ data: initial });
        }),
      );
      const studioRouter = createMemoryRouter(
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
        { initialEntries: [`/sites/${initial.client_id}/settings/display`] },
      );

      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={studioRouter} />
          </Toaster>
        </QueryClientProvider>,
      );

      await screen.findByText("星河商店收银台");
      await user.click(screen.getByRole("tab", { name: "品牌" }));

      // Make form dirty first so Save would otherwise be enabled.
      const nameInput = screen.getByLabelText("收银台名称");
      await user.clear(nameInput);
      await user.type(nameInput, "星河极速版");
      const saveStudioBtn = screen.getByRole("button", { name: "保存配置" });
      expect(saveStudioBtn).toBeEnabled();

      // Start logo compression -> Save must become disabled and form submission must be blocked.
      const file = new File([validPngBytes], "brand.png", { type: "image/png" });
      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));
      expect(saveStudioBtn).toBeDisabled();
      fireEvent.submit(document.querySelector("form")!);
      expect(studioPutBody).toBeNull();

      // Finish compression -> Save re-enables and submits BOTH the edited name and compressed logo.
      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
      });
      await waitFor(() => expect(saveStudioBtn).toBeEnabled());
      await user.click(saveStudioBtn);
      await waitFor(() => expect(studioPutBody).not.toBeNull());
      expect(studioPutBody!.configuration.policy.display.checkout_name).toBe("星河极速版");
      expect(studioPutBody!.configuration.policy.display.checkout_logo_png_base64).toBe(validPngBase64);
      unmount();

      // 2. SiteDefaultsPage: Save is normally always enabled, but must be disabled during logo compression.
      const defaultsSnapshot = { revision: 3, policy: structuredClone(makeSite().configuration.policy) };
      let defaultsPutBody: { policy: SitePolicy } | null = null;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (request.method === "PUT" && path === "/api/admin/v1/settings/site-defaults") {
            defaultsPutBody = (await request.json()) as { policy: SitePolicy };
            return json({ data: { revision: defaultsSnapshot.revision + 1, policy: defaultsPutBody.policy } });
          }
          return json({ data: defaultsSnapshot });
        }),
      );
      const defaultsRouter = createMemoryRouter(
        [
          {
            element: (
              <DraftProvider>
                <Outlet />
              </DraftProvider>
            ),
            children: [{ path: "/sites/defaults", element: <SiteDefaultsPage /> }],
          },
        ],
        { initialEntries: ["/sites/defaults"] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={defaultsRouter} />
          </Toaster>
        </QueryClientProvider>,
      );

      await screen.findByText("新网站默认设置");
      await user.click(screen.getByRole("tab", { name: "收银台展示" }));
      const saveDefaultsBtn = screen.getByRole("button", { name: "保存默认设置" });
      expect(saveDefaultsBtn).toBeEnabled();

      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));
      expect(saveDefaultsBtn).toBeDisabled();
      fireEvent.submit(document.querySelector("form")!);
      expect(defaultsPutBody).toBeNull();

      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
      });
      await waitFor(() => expect(saveDefaultsBtn).toBeEnabled());
      await user.click(saveDefaultsBtn);
      await waitFor(() => expect(defaultsPutBody).not.toBeNull());
      expect(defaultsPutBody!.policy.display.checkout_logo_png_base64).toBe(validPngBase64);
    } finally {
      toBlobSpy.mockRestore();
      ctxSpy.mockRestore();
      vi.stubGlobal("createImageBitmap", origCreateImageBitmap);
    }
  });

  it("cancels in-flight logo compression when clicking Undo in studio or Reset in site editor", async () => {
    const user = userEvent.setup();
    const crc32 = (bytes: Uint8Array): number => {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
          crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array): Uint8Array => {
      const out = new Uint8Array(12 + data.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
      return out;
    };
    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, 16, false);
    ihdrView.setUint32(4, 16, false);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const validPngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(chunk("IHDR", ihdr)),
      Buffer.from(chunk("IDAT", deflateSync(new Uint8Array((1 + 16 * 3) * 16)))),
      Buffer.from(chunk("IEND", new Uint8Array(0))),
    ]);
    const validPngBlob = new Blob([validPngBytes], { type: "image/png" });
    Object.defineProperty(validPngBlob, "arrayBuffer", {
      value: async () => validPngBytes.buffer.slice(validPngBytes.byteOffset, validPngBytes.byteOffset + validPngBytes.byteLength),
    });

    const pendingToBlobCallbacks: Array<(blob: Blob | null) => void> = [];
    const origCreateImageBitmap = globalThis.createImageBitmap;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 128, height: 128, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      pendingToBlobCallbacks.push(cb);
    });

    try {
      const initial = makeSite();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === "/api/admin/v1/alipay-accounts") return json({ data: [] });
          return json({ data: initial });
        }),
      );
      const file = new File([validPngBytes], "cancel-me.png", { type: "image/png" });

      // 1. CheckoutDisplayStudio: edit name -> start logo upload -> Undo -> late compression finish must be ignored.
      const studioRouter = createMemoryRouter(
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
        { initialEntries: [`/sites/${initial.client_id}/settings/display`] },
      );

      const { unmount } = render(
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={studioRouter} />
          </Toaster>
        </QueryClientProvider>,
      );

      await screen.findByText("星河商店收银台");
      await user.click(screen.getByRole("tab", { name: "品牌" }));

      const studioNameInput = screen.getByLabelText("收银台名称");
      await user.clear(studioNameInput);
      await user.type(studioNameInput, "临时草稿名");

      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("正在压缩…");

      await user.click(screen.getByRole("button", { name: "撤销" }));
      expect(screen.getByLabelText("收银台名称")).toHaveValue("星河商店收银台");
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("上传 Logo");

      // Late completion of the cancelled compression must NOT re-dirty the reverted draft.
      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
        await Promise.resolve();
      });
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("上传 Logo");
      expect(screen.getByText("已同步")).toBeVisible();
      expect(screen.queryByRole("button", { name: "撤销" })).not.toBeInTheDocument();
      unmount();

      // 2. SiteEditorPage (section="display"): edit name -> start logo upload -> Reset -> late compression finish must be ignored.
      const editorRouter = createMemoryRouter(
        [
          {
            element: (
              <DraftProvider>
                <Outlet />
              </DraftProvider>
            ),
            children: [
              { path: "/sites/:clientId/settings/:section", element: <SiteEditorPage /> },
            ],
          },
        ],
        { initialEntries: [`/sites/${initial.client_id}/settings/display`] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={editorRouter} />
          </Toaster>
        </QueryClientProvider>,
      );

      const editorNameInput = await screen.findByLabelText("收银台名称");
      await user.clear(editorNameInput);
      await user.type(editorNameInput, "临时编辑名");

      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [file] } });
      await waitFor(() => expect(pendingToBlobCallbacks).toHaveLength(1));
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("正在压缩…");

      await user.click(screen.getByRole("button", { name: "重置" }));
      expect(screen.getByLabelText("收银台名称")).toHaveValue("星河商店收银台");
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("上传 Logo");

      await act(async () => {
        pendingToBlobCallbacks.shift()!(validPngBlob);
        await Promise.resolve();
      });
      expect(screen.getByRole("button", { name: "商户 Logo" })).toHaveTextContent("上传 Logo");
      expect(screen.queryByRole("button", { name: "重置" })).not.toBeInTheDocument();
    } finally {
      toBlobSpy.mockRestore();
      ctxSpy.mockRestore();
      vi.stubGlobal("createImageBitmap", origCreateImageBitmap);
    }
  });
});
