import { useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient, type Site, type SitePolicy } from "../src/api/client";
import { SitePolicyFields } from "../src/components/SitePolicyFields";
import { Toaster } from "../src/components/ui/toast";
import { DraftProvider } from "../src/drafts";
import { SiteSettingsPage } from "../src/pages/Sites";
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
});
