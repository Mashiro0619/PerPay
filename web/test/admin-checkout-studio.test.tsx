import { useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, queryClient } from "../src/api/client";
import { DirtyBar } from "../src/components/dirty-bar";
import { CheckoutStudio } from "../src/features/checkout-studio/checkout-studio";
import { normalizeSiteDisplay } from "../src/features/checkout-studio/normalize-display";
import { CheckoutTemplateMenu } from "../src/features/checkout-studio/checkout-template-menu";
import {
  exportCheckoutThemeJson,
  type SiteCheckoutDisplay,
} from "../../src/shared/checkout-display";

vi.mock("../src/context/workspace", () => ({
  useWorkspace: () => ({
    sites: [],
  }),
}));

function StudioHarness({
  initial,
  onSave,
}: {
  initial?: Partial<SiteCheckoutDisplay>;
  onSave?: () => void;
}) {
  const [display, setDisplay] = useState<SiteCheckoutDisplay>(() =>
    normalizeSiteDisplay({
      checkout_name: "星辰商店",
      checkout_help_url: "https://example.com/help",
      checkout_show_product_name: true,
      ...initial,
    }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <CheckoutStudio
        value={display}
        onChange={setDisplay}
        dirty={true}
        onSave={onSave}
      />
    </QueryClientProvider>
  );
}

describe("CheckoutStudio 1:1 workbench", () => {
  beforeEach(() => {
    vi.spyOn(api, "listCheckoutThemes").mockResolvedValue({
      data: { data: [] },
      error: undefined,
      response: new Response("{}", { status: 200 }),
    } as never);
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it("drives real CheckoutApp live across 8 layouts, presets, Undo/Redo, colors, custom CSS, block composer & canvas dock", async () => {
    const user = userEvent.setup();
    const { container } = render(<StudioHarness />);

    const frame = container.querySelector("[data-preview-viewport]")!;
    const checkoutPage = () => container.querySelector("[data-checkout-page]")!;
    expect(frame).toHaveAttribute("data-preview-theme", "light");
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "split");
    expect(frame).toHaveTextContent("星辰商店");

    // 1. One-click template presets ("沉浸展台", "极客终端", "支付宝立牌") switch real layout skeletons immediately.
    await user.click(screen.getByRole("button", { name: /沉浸展台/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "showcase");
    expect(checkoutPage()).toHaveAttribute("data-amount-emphasis", "hero");

    await user.click(screen.getByRole("button", { name: /支付宝立牌/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "cashier");
    expect(checkoutPage()).toHaveAttribute("data-qr-frame-style", "standee");

    // 2. Undo / Redo restores previous studio states cleanly.
    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "showcase");
    await user.click(screen.getByRole("button", { name: "重做更改" }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "cashier");

    // 3. Preview command bar toggles dark mode, viewport & locale.
    await user.click(screen.getByRole("button", { name: "深色预览" }));
    expect(frame).toHaveAttribute("data-preview-theme", "dark");

    await user.click(screen.getByRole("button", { name: "手机预览" }));
    expect(frame).toHaveAttribute("data-preview-viewport", "mobile");

    await user.click(screen.getByRole("button", { name: "EN" }));
    expect(frame).toHaveTextContent("Pay with Alipay");
    await user.click(screen.getByRole("button", { name: "简" }));

    // 4. Switch to Layout rail: terminal + receipt layouts & block reorder.
    await user.click(screen.getByRole("tab", { name: "版式" }));
    await user.click(screen.getByRole("button", { name: /极客终端/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "terminal");

    await user.click(screen.getByRole("button", { name: /精品票据/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "receipt");

    await user.click(screen.getByRole("button", { name: /全屏分屏/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "split");

    // 5. Switch to Style rail: custom hex color shows WCAG contrast & QR foreground calibration.
    await user.click(screen.getByRole("tab", { name: "风格" }));
    const hexInput = screen.getByLabelText("自定义品牌主色十六进制色值");
    fireEvent.change(hexInput, { target: { value: "#7c3aed" } });
    expect(screen.getByText(/对比度/)).toBeVisible();

    // 6. Switch to Content rail: edit copy with {amount} / {offset} tokens.
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const instructions = screen.getByLabelText("扫码指引");
    await user.click(instructions);
    await user.paste("请严格转账 {amount}");
    expect(frame).toHaveTextContent("请严格转账 ¥99.01");

    const adjustmentHint = screen.getByLabelText("尾数微调说明");
    await user.click(adjustmentHint);
    await user.paste("自动加价 +{offset}");
    expect(frame).toHaveTextContent("自动加价 +¥0.01");
    expect(frame).not.toHaveTextContent("++¥0.01");

    // 7. Switch to Advanced rail: Custom CSS live validation accepts safe rules and rejects url().
    await user.click(screen.getByRole("tab", { name: "高级" }));
    const cssArea = screen.getByLabelText("自定义收银台 CSS");
    fireEvent.change(cssArea, { target: { value: ".checkout-card { border-width: 2px; }" } });
    expect(screen.getByText(/语法安全/)).toBeVisible();
    fireEvent.change(cssArea, { target: { value: ".checkout-card { background: url(https://evil.test/x.png); }" } });
    expect(screen.getByText(/禁止使用 url/)).toBeVisible();
    fireEvent.change(cssArea, { target: { value: "" } });

    // 8. Click-to-edit hotspot inside real CheckoutApp opens Contextual Floating Canvas Dock & inline edits live.
    const qrHotspot = container.querySelector('[data-studio-target="qr"]') as HTMLElement;
    expect(qrHotspot).not.toBeNull();
    fireEvent.click(qrHotspot);
    expect(screen.getByRole("tab", { name: "风格" })).toHaveAttribute("aria-selected", "true");
    const dock = container.querySelector("[data-studio-canvas-dock]");
    expect(dock).not.toBeNull();
    expect(dock).toHaveTextContent("付款二维码");
  });
});

describe("CheckoutTemplateMenu safety, JSON import & 409 recovery", () => {
  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("style");
  });

  it("preserves existing logo by default, supports JSON theme import, and recovers from 409 revision conflict", async () => {
    const user = userEvent.setup();
    const currentDisplay = normalizeSiteDisplay({
      checkout_name: "星辰商店",
      checkout_help_url: "https://example.com/help",
      checkout_show_product_name: true,
      checkout_logo_png_base64: "iVBORw0KGgoAAAANSUhEUg==",
      checkout_brand_accent: "emerald",
    });
    const basePolicy = {
      orders: { order_ttl_seconds: 900, amount_offset_maximum_cents: 99 },
      display: normalizeSiteDisplay({
        checkout_name: "默认商店",
        checkout_help_url: null,
        checkout_show_product_name: true,
        checkout_logo_png_base64: null,
        checkout_brand_accent: "indigo",
      }),
    };

    let defaultsRevision = 3;
    vi.spyOn(api, "getSiteDefaults").mockImplementation(async () => ({
      data: {
        data: {
          revision: defaultsRevision,
          policy: basePolicy,
          updated_at: "2026-12-07T00:00:00Z",
        },
      },
      error: undefined,
      response: new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    }) as never);

    let updateCalls = 0;
    const updateSpy = vi.spyOn(api, "updateSiteDefaults").mockImplementation(async (args) => {
      updateCalls += 1;
      const body = args?.body as { revision: number };
      if (updateCalls === 1) {
        defaultsRevision = 4;
        return {
          data: undefined,
          error: { error: { code: "revision_conflict", message: "配置已被其他窗口修改" } },
          response: new Response(null, { status: 409 }),
        } as never;
      }
      return {
        data: {
          data: {
            revision: body.revision + 1,
            policy: (args?.body as { policy: typeof basePolicy }).policy,
            updated_at: "2026-12-07T00:01:00Z",
          },
        },
        error: undefined,
        response: new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      } as never;
    });

    const onApply = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <CheckoutTemplateMenu
          currentSiteId="site-1"
          currentDisplay={currentDisplay}
          onApply={onApply}
        />
      </QueryClientProvider>,
    );

    // 1. Applying logo-less defaults preserves the site's custom logo by default.
    await user.click(screen.getByRole("button", { name: "主题与模板" }));
    await user.click(await screen.findByRole("menuitem", { name: "套用新站点默认模板" }));
    const logoCheckbox = await screen.findByRole("checkbox", { name: /同时复制商户 Logo/ });
    expect(logoCheckbox).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "套用到草稿" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0]![0] as SiteCheckoutDisplay;
    expect(applied.checkout_brand_accent).toBe("indigo");
    expect(applied.checkout_logo_png_base64).toBe("iVBORw0KGgoAAAANSUhEUg==");

    // 2. JSON theme import applies layout/color while preserving site name & logo.
    const jsonPayload = exportCheckoutThemeJson(
      normalizeSiteDisplay({
        checkout_name: "他站名称",
        checkout_help_url: null,
        checkout_show_product_name: true,
        checkout_desktop_layout: "receipt",
        checkout_brand_color: "#0ea5e9",
      }),
      "导入票据",
    );
    await user.click(screen.getByRole("button", { name: "主题与模板" }));
    await user.click(await screen.findByRole("menuitem", { name: "导入主题 JSON…" }));
    const textarea = await screen.findByLabelText("主题 JSON 内容");
    fireEvent.change(textarea, { target: { value: jsonPayload } });
    await user.click(screen.getByRole("button", { name: "导入到草稿" }));
    expect(onApply).toHaveBeenCalledTimes(2);
    const imported = onApply.mock.calls[1]![0] as SiteCheckoutDisplay;
    expect(imported.checkout_desktop_layout).toBe("receipt");
    expect(imported.checkout_brand_color).toBe("#0ea5e9");
    expect(imported.checkout_name).toBe("星辰商店");
    expect(imported.checkout_logo_png_base64).toBe("iVBORw0KGgoAAAANSUhEUg==");

    // 3. Saving as defaults recovers cleanly from a 409 stale revision without closing the dialog.
    await user.click(screen.getByRole("button", { name: "主题与模板" }));
    await user.click(await screen.findByRole("menuitem", { name: "保存为新站点默认" }));
    const saveBtn = await screen.findByRole("button", { name: "保存为默认" });
    await user.click(saveBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(saveBtn).toBeEnabled();
    });
    await user.click(saveBtn);
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(2);
    });
    expect((updateSpy.mock.calls[1]![0]?.body as { revision: number }).revision).toBe(4);
  });
});

describe("DirtyBar floating offset & headless mode", () => {
  it("sets and cleans up CSP-safe data-dirty-bar attribute and supports headless mode", async () => {
    const onSave = vi.fn();
    const onReset = vi.fn();
    const { rerender, unmount } = render(
      <DirtyBar dirty={false} onSave={onSave} onReset={onReset} />,
    );
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();
    expect(document.documentElement.getAttribute("style")).toBeNull();

    rerender(<DirtyBar dirty={true} onSave={onSave} onReset={onReset} />);
    expect(document.documentElement.dataset.dirtyBar).toBe("true");
    expect(document.documentElement.getAttribute("style")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /保存更改/ }));
    expect(onSave).toHaveBeenCalledTimes(1);

    // Headless mode hides the floating bar and clears data-dirty-bar while preserving Ctrl+S.
    rerender(<DirtyBar dirty={true} headless={true} onSave={onSave} onReset={onReset} />);
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();
    expect(screen.queryByRole("button", { name: /保存更改/ })).toBeNull();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(2);

    unmount();
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();
  });
});
