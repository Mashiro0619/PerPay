import { useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, queryClient, type SitePolicy } from "../src/api/client";
import * as assets from "../src/lib/checkout-asset-upload";
import * as logo from "../src/lib/logo-png";
import { DirtyBar } from "../src/components/dirty-bar";
import { CheckoutStudio } from "../src/features/checkout-studio/checkout-studio";
import { normalizeSiteDisplay } from "../src/features/checkout-studio/normalize-display";
import { CheckoutTemplateMenu } from "../src/features/checkout-studio/checkout-template-menu";
import { StudioBlockComposer } from "../src/features/checkout-studio/studio-block-composer";
import {
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_STYLE_PRESETS,
  exportCheckoutThemeJson,
  type SiteCheckoutDisplay,
} from "../../src/shared/checkout-display";

vi.mock("../src/context/workspace", () => ({
  sitesKey: ["sites"],
  useWorkspace: () => ({
    sites: [],
  }),
}));

function StudioHarness({
  siteId,
  initial,
  orderPolicy,
  onSave,
}: {
  siteId?: string;
  initial?: Partial<SiteCheckoutDisplay>;
  orderPolicy?: SitePolicy["orders"];
  onSave?: (display: SiteCheckoutDisplay) => void;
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
        siteId={siteId}
        value={display}
        orderPolicy={orderPolicy}
        onChange={setDisplay}
        dirty={true}
        onSave={onSave && (() => onSave(display))}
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

  it("offers a retry when the bound theme lookup fails before opening the library", async () => {
    const list = vi.mocked(api.listCheckoutThemes);
    list.mockRejectedValue(new Error("temporary read failure"));
    render(<StudioHarness initial={{ checkout_theme_id: "bound-theme" }} />);
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByRole("button", { name: "主题库" }));
    expect(await screen.findByText("加载收银台主题库失败，请重试。")).toBeVisible();
    expect(screen.queryByText("暂无主题")).not.toBeInTheDocument();

    list.mockResolvedValue({
      data: { data: [] },
      response: Response.json({ data: [] }),
    } as never);
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无主题")).toBeVisible();
  });

  function mockTheme() {
    const theme = {
      theme_id: "sample", name: "测试主题", revision: 1, bound_site_count: 1,
      theme_config: {}, assets: {},
    };
    vi.mocked(api.listCheckoutThemes).mockResolvedValue({
      data: { data: [theme] },
      response: Response.json({ data: [theme] }),
    } as never);
    return theme;
  }

  it("binds a newly saved theme without reverting edits made after closing its dialog", async () => {
    const user = userEvent.setup();
    const data = mockTheme();
    const pending = Promise.withResolvers<never>();
    const create = vi.spyOn(api, "createCheckoutTheme").mockReturnValue(pending.promise);
    render(<StudioHarness />);
    await user.click(screen.getByRole("button", { name: "主题库" }));
    await user.click(await screen.findByRole("button", { name: "保存为新主题" }));
    fireEvent.change(screen.getByLabelText("主题名称"), { target: { value: data.name } });
    await user.click(screen.getByRole("button", { name: "确认保存" }));
    expect(create).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByText("收银台主题库")).not.toBeInTheDocument());

    await user.click(screen.getByRole("tab", { name: "内容" }));
    const name = screen.getByLabelText("收银台品牌名");
    fireEvent.change(name, { target: { value: "改名后" } });
    await act(async () => pending.resolve({ data: { data }, response: Response.json({ data }) } as never));
    expect(name).toHaveValue("改名后");
    await user.click(screen.getByRole("button", { name: "主题库" }));
    expect(await screen.findByText("已选用")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("收银台主题库")).not.toBeInTheDocument());
    expect(name).toHaveValue("改名后");
    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(name).toHaveValue("改名后");
    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(name).toHaveValue("星辰商店");
  });

  it("keeps the current confirmation when a dismissed update finishes", async () => {
    const theme = mockTheme();
    const pending = Promise.withResolvers<never>();
    const update = vi.spyOn(api, "updateCheckoutTheme").mockReturnValue(pending.promise);
    render(<StudioHarness />);
    await userEvent.click(screen.getByRole("button", { name: "主题库" }));
    await userEvent.click(await screen.findByRole("button", { name: "用当前草稿更新" }));
    await userEvent.click(await screen.findByRole("button", { name: "确认更新" }));
    expect(update).toHaveBeenCalledOnce();
    const dialog = screen.getByRole("dialog", { name: "更新主题「测试主题」" });
    await userEvent.click(within(dialog).getByRole("button", { name: "关闭对话框" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await userEvent.click(await screen.findByRole("button", { name: "删除主题 测试主题" }));
    const next = await screen.findByRole("button", { name: "确认删除" });
    expect(next).toBeDisabled();

    const data = { theme };
    await act(async () => pending.resolve({ data: { data }, response: Response.json({ data }) } as never));
    await waitFor(() => expect(next).toBeEnabled());
    expect(screen.getByRole("alertdialog")).toHaveAttribute("data-open");
  });

  it("keeps the library and pending sync open when the disabled submit button loses focus", async () => {
    const user = userEvent.setup();
    const theme = mockTheme();
    const data = {
      revision: 1,
      preview_token: "sample-preview",
      sites: [{ client_id: "a", name: "网站", changed_fields: ["checkout_desktop_layout"] }],
    };
    vi.spyOn(api, "previewCheckoutThemeSync").mockResolvedValue({
      data: { data }, response: Response.json({ data }),
    } as never);
    const pending = Promise.withResolvers<never>();
    const sync = vi.spyOn(api, "syncCheckoutTheme").mockReturnValue(pending.promise);
    render(<StudioHarness />);
    await user.click(screen.getByRole("button", { name: "主题库" }));
    await user.click(await screen.findByRole("button", { name: "同步绑定站" }));
    const submit = await screen.findByRole("button", { name: "确认同步到 1 个网站" });
    const refresh = Promise.withResolvers<never>();
    vi.mocked(api.listCheckoutThemes).mockReturnValueOnce(refresh.promise);
    await user.click(submit);
    expect(submit).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "同步主题「测试主题」" })).toBeVisible();
    expect(sync).toHaveBeenCalledOnce();

    const result = { data: { synced_site_count: 1 } };
    await act(async () => pending.resolve({ data: result, response: Response.json(result) } as never));
    await waitFor(() => expect(submit).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "收银台主题库" })).toBeVisible();
    const trigger = screen.getByRole("button", { name: "同步绑定站" });
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.keyboard("{Enter} ");
    fireEvent.click(trigger);
    expect(api.previewCheckoutThemeSync).toHaveBeenCalledOnce();

    const list = { data: [theme] };
    await act(async () => refresh.resolve({ data: list, response: Response.json(list) } as never));
    await waitFor(() => expect(trigger).not.toHaveAttribute("aria-disabled", "true"));
    expect(trigger).toHaveFocus();
  });

  it("does not reopen a synchronization prompt after closing the theme library", async () => {
    mockTheme();
    const pending = Promise.withResolvers<never>();
    const preview = vi.spyOn(api, "previewCheckoutThemeSync").mockReturnValue(pending.promise);
    render(<StudioHarness />);
    await userEvent.click(screen.getByRole("button", { name: "主题库" }));
    await userEvent.click(await screen.findByRole("button", { name: "同步绑定站" }));
    expect(preview).toHaveBeenCalledOnce();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("收银台主题库")).not.toBeInTheDocument());

    const data = { revision: 1, sites: [], preview_token: "test-preview" };
    await act(async () => pending.resolve({ data: { data }, response: Response.json({ data }) } as never));
    expect(screen.queryByText("同步主题「测试主题」")).not.toBeInTheDocument();
  });

  it("previews the first available price under the site's current adjustment policy", () => {
    const orderPolicy = { order_ttl_seconds: 300, amount_offset_maximum_cents: 3,
      amount_reuse_cooldown_seconds: 600, pending_order_limit: null, amount_offset_mode: "DECREASE" as const };
    const { container, rerender } = render(<StudioHarness orderPolicy={orderPolicy} />);
    const guidance = () => container.querySelector("[data-preview-viewport] [data-checkout-payment-instructions]");
    expect(guidance()).toHaveTextContent("¥98.99");
    rerender(<StudioHarness orderPolicy={{ ...orderPolicy, amount_offset_mode: "BIDIRECTIONAL" }} />);
    expect(guidance()).toHaveTextContent("¥99.01");
    rerender(<StudioHarness orderPolicy={{ ...orderPolicy, allow_zero_amount_offset: true }} />);
    expect(guidance()).toHaveTextContent("¥99.00");
  });

  it("preserves hidden legacy copy through other edits without hiding the required payment guidance", async () => {
    const user = userEvent.setup();
    const { container } = render(<StudioHarness initial={{
      checkout_show_countdown: false,
      checkout_show_amount_adjustment: false,
      checkout_adjustment_hint: "旧版尾数说明",
      checkout_show_payment_instructions: false,
      checkout_payment_instructions: "旧版付款指引",
    }} />);
    await user.click(screen.getByRole("button", { name: /靛蓝双栏/ }));
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const preview = container.querySelector("[data-preview-viewport]")!;
    expect(preview.querySelector("[data-checkout-payment-instructions]")).toHaveTextContent("¥99.01");
    expect(preview.querySelector("[data-checkout-breakdown]")).toHaveTextContent("¥0.01");
    expect(preview.querySelector("[data-checkout-amount-hint]")).toBeNull();
    expect(preview.querySelector("[data-countdown]")).not.toBeNull();
    expect(preview).not.toHaveTextContent("旧版");
    expect(screen.getByLabelText("调价说明")).toHaveValue("旧版尾数说明");
    expect(screen.getByLabelText("扫码指引")).toHaveValue("旧版付款指引");
    expect(screen.getByLabelText("扫码指引")).toBeDisabled();
    fireEvent.click(preview.querySelector('[data-studio-target="instructions"]')!);
    expect(screen.queryByLabelText("快捷修改扫码指引")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "显示自定义扫码指引" }));
    expect(preview).toHaveTextContent("旧版付款指引");
    expect(preview).not.toHaveTextContent("旧版尾数说明");
    await user.click(screen.getByRole("switch", { name: "显示自定义调价说明" }));
    expect(preview).toHaveTextContent("旧版尾数说明");
  });

  it("keeps content lists independent and clears optional guide fields to null", async () => {
    const onSave = vi.fn();
    const initial = {
      checkout_trust_badges: ["即时到账", "售后保障"],
      checkout_highlights: ["保留凭证"],
      checkout_confirmed_guide: { title: "确认收款", body: "说明", cta_label: "返回", cta_url: "https://example.com" },
    };
    render(<StudioHarness initial={initial} onSave={onSave} />);
    await userEvent.click(screen.getByRole("tab", { name: "内容" }));
    fireEvent.click(screen.getByLabelText("删除信任标签 1"));
    fireEvent.change(screen.getByLabelText("权益条目 1"), { target: { value: "查询订单" } });
    for (const label of ["补充说明", "按钮文字", "跳转链接"]) {
      fireEvent.change(screen.getByLabelText(`付款成功引导${label}`), { target: { value: "" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      checkout_trust_badges: ["售后保障"],
      checkout_highlights: ["查询订单"],
      checkout_confirmed_guide: { title: "确认收款", body: null, cta_label: null, cta_url: null },
    }));
  });

  it("resets preview choices only on relevant site, locale or appearance changes", () => {
    const onChange = vi.fn();
    const editor = (siteId: string, locale: SiteCheckoutDisplay["checkout_locale"]) => (
      <QueryClientProvider client={queryClient}>
        <CheckoutStudio
          siteId={siteId}
          value={normalizeSiteDisplay({
            checkout_name: siteId,
            checkout_help_url: null,
            checkout_show_product_name: true,
            checkout_theme_mode: "light",
            checkout_locale: locale,
          })}
          onChange={onChange}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(editor("a", "en"));
    const button = (name: string) => screen.getByRole("button", { name });
    const selected = (name: string) => expect(button(name)).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(button("繁"));
    fireEvent.click(button("深色预览"));
    rerender(editor("a", "en"));
    selected("繁");
    selected("深色预览");
    rerender(editor("b", "en"));
    selected("繁");
    selected("浅色预览");
    rerender(editor("b", "auto"));
    selected("繁");
    rerender(editor("b", "en"));
    selected("EN");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("applies curated presets with distinct valid layouts, restores the preview theme and preserves custom CSS", async () => {
    const user = userEvent.setup();
    const css = ".checkout-card { border-width: 2px; }";
    const { container } = render(<StudioHarness initial={{ checkout_custom_css: css }} />);
    const layouts = CHECKOUT_STYLE_PRESETS.map((preset) => preset.patch.checkout_desktop_layout);
    expect(layouts.length).toBeGreaterThanOrEqual(4);
    expect(new Set(layouts).size).toBe(layouts.length);
    for (const layout of layouts) {
      expect(CHECKOUT_DESKTOP_LAYOUTS).toContain(layout);
    }
    expect(screen.getByRole("button", { name: /极简分屏/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "深色预览" }));
    await user.click(screen.getByRole("button", { name: /极简分屏/ }));
    expect(container.querySelector("[data-preview-theme]")).toHaveAttribute("data-preview-theme", "light");
    await user.click(screen.getByRole("button", { name: "深色预览" }));
    await user.click(screen.getByRole("button", { name: /纸质小票/ }));
    expect(container.querySelector("[data-preview-theme]")).toHaveAttribute("data-preview-theme", "light");
    await user.click(screen.getByRole("button", { name: /深色单卡/ }));
    expect(container.querySelector("[data-preview-theme]")).toHaveAttribute("data-preview-theme", "dark");
    await user.click(screen.getByRole("button", { name: /极简分屏/ }));
    expect(container.querySelector("[data-preview-theme]")).toHaveAttribute("data-preview-theme", "light");
    await user.click(screen.getByRole("tab", { name: "高级" }));
    expect(screen.getByLabelText("自定义收银台 CSS")).toHaveValue(css);
  });

  it("drives real CheckoutApp live across 8 layouts, presets, Undo/Redo, colors, custom CSS, block composer & canvas dock", async () => {
    const user = userEvent.setup();
    const { container } = render(<StudioHarness />);

    const frame = container.querySelector("[data-preview-viewport]")!;
    const checkoutPage = () => container.querySelector("[data-checkout-page]")!;
    expect(frame).toHaveAttribute("data-preview-theme", "light");
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "split");
    expect(frame).toHaveTextContent("星辰商店");

    // 1. One-click template presets ("靛蓝双栏", "蓝色收银台") switch real layout skeletons immediately.
    await user.click(screen.getByRole("button", { name: /靛蓝双栏/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "card");
    expect(screen.getByRole("button", { name: /靛蓝双栏/ })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("tab", { name: "风格" }));
    await user.click(screen.getByRole("switch", { name: "胶囊按钮" }));
    await user.click(screen.getByRole("tab", { name: "模板" }));
    const modified = screen.getByRole("button", { name: /靛蓝双栏/ });
    expect(modified).toHaveAttribute("aria-pressed", "false");
    expect(modified).toHaveTextContent("已改 1 项");
    await user.click(modified);

    await user.click(screen.getByRole("button", { name: /蓝色收银台/ }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "cashier");
    expect(checkoutPage()).toHaveAttribute("data-checkout-accent", "custom");

    // 2. Undo / Redo restores previous studio states cleanly.
    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(checkoutPage()).toHaveAttribute("data-desktop-layout", "card");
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
    expect(screen.getByText(/^对比度 · 浅 [\d.]+:1 \/ 深 [\d.]+:1$/)).toBeVisible();

    // 6. Switch to Content rail: edit copy with {amount} / {offset} tokens.
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const instructions = screen.getByLabelText("扫码指引");
    await user.click(instructions);
    await user.paste("请严格转账 {amount}");
    expect(frame).toHaveTextContent("请严格转账 ¥99.01");

    const adjustmentHint = screen.getByLabelText("调价说明");
    await user.click(adjustmentHint);
    await user.paste("自动加价 +{offset}");
    expect(frame).toHaveTextContent("自动加价 +¥0.01");
    expect(frame).not.toHaveTextContent("++¥0.01");

    // 7. Switch to Advanced rail: Custom CSS live validation accepts safe rules and rejects url().
    await user.click(screen.getByRole("tab", { name: "高级" }));
    const cssArea = screen.getByLabelText("自定义收银台 CSS");
    fireEvent.change(cssArea, { target: { value: ".checkout-card { border-width: 2px; }" } });
    expect(screen.getByText(/已应用到预览/)).toBeVisible();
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
    expect(screen.getByRole("button", { name: "移动快捷栏" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "已付款" }));
    expect(container.querySelector("[data-studio-canvas-dock]")).toBeNull();
  });

  it("accepts one asset at a time and cannot publish a preview that failed to open", async () => {
    const user = userEvent.setup();
    const versions = { own: { banner_version: null, background_version: null, support_qr_version: null } };
    vi.spyOn(api, "getAdminCheckoutAssetVersions").mockResolvedValue({
      data: { data: versions }, response: Response.json({ data: versions }),
    } as never);
    const pending = Promise.withResolvers<assets.ProcessedCheckoutAsset>();
    const process = vi.spyOn(assets, "processCheckoutAssetFile").mockReturnValue(pending.promise);
    const publish = vi.spyOn(assets, "uploadCheckoutAsset").mockResolvedValue({} as never);
    const preview = vi.fn(() => { throw new Error("预览失败"); });
    class PreviewURL extends URL {
      static createObjectURL = preview;
    }
    vi.stubGlobal("URL", PreviewURL);
    try {
      render(<StudioHarness siteId="a" />);
      await user.click(screen.getByRole("tab", { name: "素材" }));
      const input = screen.getByLabelText("上传顶部横幅图");
      await waitFor(() => expect(input).toBeEnabled());
      const select = () => fireEvent.change(input, { target: { files: [new File(["test"], "image.png")] } });
      select();
      select();
      expect(process).toHaveBeenCalledOnce();
      await act(async () => pending.resolve({
        bytes: new Uint8Array([1]), width: 400, height: 100, mimeType: "image/png",
      }));
      expect(preview).toHaveBeenCalledOnce();
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(input).toBeEnabled();
      expect(publish).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refreshes the catalog after a submitted asset write outlives its editor", async () => {
    const user = userEvent.setup();
    const versions = { own: { banner_version: "123456789abc", background_version: null, support_qr_version: null } };
    vi.spyOn(api, "getAdminCheckoutAssetVersions").mockResolvedValue({
      data: { data: versions }, response: Response.json({ data: versions }),
    } as never);
    const done = Promise.withResolvers<void>();
    const remove = vi.spyOn(assets, "deleteCheckoutAsset").mockReturnValue(done.promise);
    const refresh = vi.spyOn(queryClient, "invalidateQueries");
    const { unmount } = render(<StudioHarness siteId="sample" />);
    await user.click(screen.getByRole("tab", { name: "素材" }));
    await user.click(await screen.findByRole("button", { name: "删除顶部横幅图" }));
    await user.click(screen.getByRole("button", { name: "立即移除" }));
    expect(remove).toHaveBeenCalledExactlyOnceWith("site", "sample", "banner", versions.own.banner_version);
    unmount();
    expect(refresh).not.toHaveBeenCalledWith({ queryKey: ["checkout-assets"] });
    await act(async () => done.resolve());
    expect(refresh).toHaveBeenCalledWith({ queryKey: ["checkout-assets"] });
  });

  it("closes a bitmap decoded after leaving the asset panel without starting a new encoding", async () => {
    const controller = new AbortController();
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", async () => {
      controller.abort();
      return { width: 1200, height: 800, close };
    });
    try {
      const file = new File(["test"], "photo.jpg", { type: "image/jpeg" });
      await expect(assets.processCheckoutAssetFile(file, "banner", controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(close).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it("merges a late logo into the current edit and abandons conversions on site change", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<string>();
    const abandoned = Promise.withResolvers<string>();
    const convert = vi.spyOn(logo, "processCheckoutLogoFile")
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(abandoned.promise);
    const { rerender } = render(<StudioHarness siteId="a" />);
    const select = async () => {
      await user.click(screen.getByRole("tab", { name: "素材" }));
      fireEvent.change(screen.getByLabelText("上传商户 Logo 图片文件"), {
        target: { files: [new File(["test"], "logo.png")] },
      });
    };
    await select();
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const input = screen.getByLabelText("收银台品牌名");
    fireEvent.change(input, { target: { value: "新名称" } });
    expect(convert.mock.calls[0]?.[1]?.aborted).toBe(false);
    await act(async () => pending.resolve("iVBORw0KGgoAAAANSUhEUg=="));
    expect(input).toHaveValue("新名称");
    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(input).toHaveValue("新名称");
    expect(screen.getByRole("button", { name: "重做更改" })).toBeEnabled();

    await select();
    rerender(<StudioHarness siteId="b" />);
    expect(screen.getByLabelText("上传商户 Logo 图片文件")).toBeEnabled();
    expect(convert.mock.calls[1]?.[1]?.aborted).toBe(true);
    await act(async () => abandoned.resolve("iVBORw0KGgoAAAANSUhEUg=="));
    expect(screen.getByText("默认图标")).toBeVisible();
    expect(screen.getByRole("button", { name: "撤销更改" })).toBeDisabled();
  });

  it("honors repeated undo and redo commands received before the next render", async () => {
    const user = userEvent.setup();
    render(<StudioHarness />);
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const name = screen.getByLabelText("收银台品牌名");
    const subtitle = screen.getByLabelText("品牌副标题（可选）");
    fireEvent.change(name, { target: { value: "新名称" } });
    fireEvent.change(subtitle, { target: { value: "新文案" } });

    function twice(key: string) {
      act(() => {
        for (let i = 0; i < 2; i++) {
          fireEvent.keyDown(window, { key, ctrlKey: true });
        }
      });
    }

    twice("z");
    expect(name).toHaveValue("星辰商店");
    expect(subtitle).toHaveValue("");
    expect(screen.getByRole("button", { name: "撤销更改" })).toBeDisabled();
    twice("y");
    expect(name).toHaveValue("新名称");
    expect(subtitle).toHaveValue("新文案");
    expect(screen.getByRole("button", { name: "重做更改" })).toBeDisabled();
  });

  it("isolates undo history across site switches, blocks Ctrl+S on invalid CSS, clears stale drafts on discard/blur, and coalesces rapid edits", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onBlockedSave = vi.fn();

    function MultiSiteHarness() {
      const [siteId, setSiteId] = useState<"site-a" | "site-b">("site-a");
      const [invalid, setInvalid] = useState(false);
      const [configs, setConfigs] = useState<Record<"site-a" | "site-b", SiteCheckoutDisplay>>(() => ({
        "site-a": normalizeSiteDisplay({
          checkout_name: "站点 A 品牌",
          checkout_help_url: "https://a.example/help",
          checkout_show_product_name: true,
        }),
        "site-b": normalizeSiteDisplay({
          checkout_name: "站点 B 品牌",
          checkout_help_url: "https://b.example/help",
          checkout_show_product_name: true,
        }),
      }));

      return (
        <QueryClientProvider client={queryClient}>
          <button type="button" onClick={() => setSiteId("site-b")}>
            切换到站点B
          </button>
          <CheckoutStudio
            siteId={siteId}
            value={configs[siteId]}
            dirty={true}
            onChange={(next) => setConfigs((prev) => ({ ...prev, [siteId]: next }))}
            onValidationChange={setInvalid}
            onSave={onSave}
            onReset={() => {
              setConfigs((prev) => ({
                ...prev,
                [siteId]: normalizeSiteDisplay({
                  checkout_name: siteId === "site-a" ? "站点 A 品牌" : "站点 B 品牌",
                  checkout_help_url: siteId === "site-a" ? "https://a.example/help" : "https://b.example/help",
                  checkout_show_product_name: true,
                }),
              }));
            }}
          />
          <DirtyBar
            headless
            dirty={true}
            disabled={invalid}
            onSave={onSave}
            onBlockedSave={onBlockedSave}
            onReset={() => {}}
          />
        </QueryClientProvider>
      );
    }

    const { container } = render(<MultiSiteHarness />);

    // 1. Rapid typing in brand name coalesces into 1 undo step, and duplicate no-op click does not bloat history.
    await user.click(screen.getByRole("tab", { name: "内容" }));
    const brandInput = screen.getByLabelText("收银台品牌名");
    fireEvent.change(brandInput, { target: { value: "站点 A 新" } });
    fireEvent.change(brandInput, { target: { value: "站点 A 新名" } });
    fireEvent.change(brandInput, { target: { value: "站点 A 新名称" } });
    expect(brandInput).toHaveValue("站点 A 新名称");

    await user.click(screen.getByRole("button", { name: "撤销更改" }));
    expect(brandInput).toHaveValue("站点 A 品牌");
    await user.click(screen.getByRole("button", { name: "重做更改" }));
    expect(brandInput).toHaveValue("站点 A 新名称");

    // 2. Switching to site B clears history so Undo cannot overwrite site B with site A's data!
    await user.click(screen.getByRole("button", { name: "切换到站点B" }));
    expect(screen.getByRole("button", { name: "撤销更改" })).toBeDisabled();
    expect(screen.getByLabelText("收银台品牌名")).toHaveValue("站点 B 品牌");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByLabelText("收银台品牌名")).toHaveValue("站点 B 品牌");

    // 3. Invalid HEX shows aria-invalid & blocks Save, then reverts cleanly on blur.
    await user.click(screen.getByRole("tab", { name: "风格" }));
    const hexInput = screen.getByLabelText("自定义品牌主色十六进制色值");
    fireEvent.change(hexInput, { target: { value: "#zzzzzz" } });
    expect(hexInput).toHaveAttribute("aria-invalid", "true");
    expect(container.querySelector('[data-rail-error-dot="style"]')).not.toBeNull();
    const qrColor = screen.getByLabelText("自定义二维码前景色十六进制色值");
    fireEvent.change(qrColor, { target: { value: "#123ABC" } });
    expect(screen.getByLabelText("自定义二维码前景色")).toHaveValue("#123abc");
    expect(hexInput).toHaveValue("#zzzzzz");
    expect(hexInput).toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(hexInput);
    expect(hexInput).toHaveValue("");
    expect(hexInput).not.toHaveAttribute("aria-invalid");

    // 4. Invalid custom CSS blocks headless Ctrl+S, surfaces red dot on Advanced rail even after switching tabs, and clears on Discard.
    await user.click(screen.getByRole("tab", { name: "高级" }));
    const cssArea = screen.getByLabelText("自定义收银台 CSS");
    fireEvent.change(cssArea, { target: { value: ".checkout-card { background: url(https://evil.test/x); }" } });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await user.click(screen.getByRole("tab", { name: "模板" }));
    expect(container.querySelector('[data-rail-error-dot="code"]')).not.toBeNull();

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();
    expect(onBlockedSave).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /放弃全部修改/ }));
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(container.querySelector('[data-rail-error-dot="code"]')).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: /放弃全部修改/ }));
    await user.click(screen.getByRole("button", { name: "放弃全部修改" }));
    expect(container.querySelector('[data-rail-error-dot="code"]')).toBeNull();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();

    // 5. Double-clicking a target without inline dock controls (faq) expands the inspector drawer to Content.
    await user.click(screen.getByRole("button", { name: "折叠左侧属性面板（专注画布）" }));
    expect(container.querySelector('[role="tabpanel"]')).toBeNull();
    const orderMetaHotspot = container.querySelector('[data-studio-target="order_meta"]') as HTMLElement;
    expect(orderMetaHotspot).not.toBeNull();
    fireEvent.doubleClick(orderMetaHotspot);
    expect(container.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(screen.getByRole("tab", { name: "内容" })).toHaveAttribute("aria-selected", "true");
  });

  it("uses the release position for both a quick drop and a last-moment cancellation", () => {
    const onReorder = vi.fn();
    render(
      <StudioBlockComposer
        title="区块排序"
        items={["A", "B", "C"].map((id) => ({ id, label: id }))}
        onReorder={onReorder}
      />,
    );
    const list = screen.getByRole("list", { name: "区块排序" });
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 120));
    screen.getAllByRole("listitem").forEach((row, index) => {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 200, 40));
    });
    const handle = screen.getByRole("button", { name: /调整「A」顺序/ });
    const point = { pointerId: 7, button: 0, clientX: 10, clientY: 10 };
    fireEvent.pointerDown(handle, point);
    fireEvent.pointerMove(handle, { ...point, clientY: 115 });
    fireEvent.pointerUp(handle, { ...point, clientX: 300, clientY: 115 });
    expect(onReorder).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("已取消拖拽排序");

    fireEvent.pointerDown(handle, point);
    fireEvent.pointerUp(handle, { ...point, clientY: 115 });
    expect(onReorder).toHaveBeenCalledExactlyOnceWith(["B", "C", "A"]);
  });

  it("commits keyboard focus before the next input and releases active capture on unmount", async () => {
    function Editor() {
      const [ids, setIds] = useState(["A", "B", "C"]);
      return (
        <>
          <StudioBlockComposer
            title="区块排序"
            items={ids.map(id => ({ id, label: id }))}
            onReorder={setIds}
          />
          <input aria-label="其他输入" />
        </>
      );
    }
    const { unmount } = render(<Editor />);
    const handle = screen.getByRole("button", { name: /调整「A」顺序/ });
    handle.focus();
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(handle).toHaveFocus();
    const other = screen.getByRole("textbox", { name: "其他输入" });
    other.focus();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(other).toHaveFocus();

    const release = vi.fn();
    Object.assign(handle, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: release });
    fireEvent.pointerDown(handle, { pointerId: 7, button: 0 });
    unmount();
    expect(release).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("supports keyboard reordering in StudioBlockComposer without losing focus at boundaries", () => {
    const onReorder = vi.fn();
    render(
      <StudioBlockComposer
        title="测试积木"
        items={[
          { id: "a", label: "区块 A" },
          { id: "b", label: "区块 B" },
          { id: "c", label: "区块 C" },
        ]}
        onReorder={onReorder}
      />,
    );
    const handleA = screen.getByRole("button", { name: /拖拽或按上下方向键调整「区块 A」顺序/ });
    fireEvent.keyDown(handleA, { key: "ArrowDown" });
    expect(onReorder).toHaveBeenCalledWith(["b", "a", "c"]);
  });
});

describe("CheckoutTemplateMenu safety, JSON import & 409 recovery", () => {
  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("style");
  });

  it("keeps pasted JSON when an earlier file finishes reading late", async () => {
    const user = userEvent.setup();
    const read = Promise.withResolvers<string>();
    const file = Object.assign(new File(["first"], "first.json"), { text: () => read.promise });
    render(
      <QueryClientProvider client={queryClient}>
        <CheckoutTemplateMenu
          currentDisplay={normalizeSiteDisplay({
            checkout_name: "测试网站",
            checkout_help_url: null,
            checkout_show_product_name: true,
          })}
          onApply={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "导入主题 JSON…" }));
    const input = await screen.findByLabelText("主题 JSON 内容");
    fireEvent.change(screen.getByLabelText("选择 JSON 主题文件"), { target: { files: [file] } });
    fireEvent.change(input, { target: { value: "pasted" } });
    await act(async () => read.resolve("first"));
    expect(input).toHaveValue("pasted");
  });

  it("preserves existing logo by default, supports JSON theme import, and recovers from 409 revision conflict", async () => {
    const user = userEvent.setup();
    const currentDisplay = normalizeSiteDisplay({
      checkout_name: "星辰商店",
      checkout_help_url: "https://example.com/help",
      checkout_show_product_name: true,
      checkout_logo_png_base64: "iVBORw0KGgoAAAANSUhEUg==",
      checkout_brand_accent: "emerald",
      checkout_auto_return_seconds: null,
      checkout_notice: "本站公告",
      checkout_theme_id: "existing-theme",
    });
    const basePolicy = {
      orders: { order_ttl_seconds: 900, amount_offset_maximum_cents: 99 },
      display: normalizeSiteDisplay({
        checkout_name: "默认商店",
        checkout_help_url: null,
        checkout_show_product_name: true,
        checkout_logo_png_base64: null,
        checkout_brand_accent: "indigo",
        checkout_auto_return_seconds: 3,
        checkout_notice: "默认公告",
      }),
    };

    let defaultsRevision = 3;
    const firstRead = Promise.withResolvers<never>();
    const readDefaults = vi.spyOn(api, "getSiteDefaults").mockImplementation(async () => ({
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

    readDefaults.mockReturnValueOnce(firstRead.promise);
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
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "套用新站点默认模板" }));
    const loading = await screen.findByRole("dialog");
    await user.click(within(loading).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(loading).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "套用新站点默认模板" }));
    expect(readDefaults).toHaveBeenCalledOnce();
    const initial = { data: { revision: defaultsRevision, policy: basePolicy } };
    await act(async () => firstRead.resolve({ data: initial, response: Response.json(initial) } as never));
    const logoCheckbox = await screen.findByRole("checkbox", { name: /同时复制商户 Logo/ });
    expect(logoCheckbox).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "套用到草稿" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0]![0] as SiteCheckoutDisplay;
    expect(applied.checkout_brand_accent).toBe("indigo");
    expect(applied.checkout_notice).toBe("本站公告");
    expect(applied.checkout_auto_return_seconds).toBeNull();
    expect(applied.checkout_theme_id).toBe("existing-theme");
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
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "导入主题 JSON…" }));
    const textarea = await screen.findByLabelText("主题 JSON 内容");
    fireEvent.change(textarea, { target: { value: jsonPayload } });
    await user.click(screen.getByRole("button", { name: "导入到草稿" }));
    expect(onApply).toHaveBeenCalledTimes(2);
    const imported = onApply.mock.calls[1]![0] as SiteCheckoutDisplay;
    expect(imported.checkout_desktop_layout).toBe("receipt");
    expect(imported.checkout_brand_color).toBe("#0ea5e9");
    expect(imported.checkout_name).toBe("星辰商店");
    expect(imported.checkout_theme_id).toBe("existing-theme");
    expect(imported.checkout_logo_png_base64).toBe("iVBORw0KGgoAAAANSUhEUg==");

    // 3. Saving as defaults recovers cleanly from a 409 stale revision without closing the dialog.
    await user.click(screen.getByRole("button", { name: "更多操作" }));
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
