import { useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, queryClient } from "../src/api/client";
import { DirtyBar } from "../src/components/dirty-bar";
import { CheckoutStudio } from "../src/features/checkout-studio/checkout-studio";
import { normalizeSiteDisplay } from "../src/features/checkout-studio/checkout-preview";
import { CheckoutTemplateMenu } from "../src/features/checkout-studio/checkout-template-menu";
import type { SiteCheckoutDisplay } from "../../src/shared/checkout-display";

vi.mock("../src/context/workspace", () => ({
  useWorkspace: () => ({
    sites: [],
  }),
}));

function StudioHarness() {
  const [display, setDisplay] = useState<SiteCheckoutDisplay>(() =>
    normalizeSiteDisplay({
      checkout_name: "星辰商店",
      checkout_help_url: "https://example.com/help",
      checkout_show_product_name: true,
    }),
  );
  return <CheckoutStudio value={display} onChange={setDisplay} />;
}

describe("CheckoutStudio live preview", () => {
  it("reflects brand name, accent, isolated preview theme, and template copy changes live", async () => {
    const user = userEvent.setup();
    render(<StudioHarness />);

    const frame = screen.getByLabelText("收银台实时效果预览");
    expect(frame).toHaveAttribute("data-preview-theme", "light");
    expect(frame).toHaveAttribute("data-preview-accent", "default");
    expect(frame).toHaveTextContent("星辰商店");

    await user.click(screen.getByRole("button", { name: "翡翠绿" }));
    expect(frame).toHaveAttribute("data-preview-accent", "emerald");

    await user.click(screen.getByRole("button", { name: "深色预览" }));
    expect(frame).toHaveAttribute("data-preview-theme", "dark");

    await user.click(screen.getByRole("tab", { name: "自定义文案" }));
    const instructions = screen.getByLabelText("扫码指引");
    await user.click(instructions);
    await user.paste("请严格转账 {amount}");
    expect(frame).toHaveTextContent("请严格转账 ¥29.01");

    const adjustmentHint = screen.getByLabelText("尾数微调说明");
    await user.click(adjustmentHint);
    await user.paste("自动加价 +{offset}");
    expect(frame).toHaveTextContent("自动加价 +¥0.01");
    expect(frame).not.toHaveTextContent("++¥0.01");
  });
});

describe("CheckoutTemplateMenu safety & 409 recovery", () => {
  afterEach(() => {
    queryClient.clear();
    document.documentElement.removeAttribute("style");
  });

  it("preserves existing logo by default when applying logo-less defaults and recovers from 409 revision conflict", async () => {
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
    await user.click(screen.getByRole("button", { name: "模板" }));
    await user.click(await screen.findByRole("menuitem", { name: "套用新站点默认模板" }));
    const logoCheckbox = await screen.findByRole("checkbox", { name: /同时复制商户 Logo/ });
    expect(logoCheckbox).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "套用到草稿" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0]![0] as SiteCheckoutDisplay;
    expect(applied.checkout_brand_accent).toBe("indigo");
    expect(applied.checkout_logo_png_base64).toBe("iVBORw0KGgoAAAANSUhEUg==");

    // 2. Saving as defaults recovers cleanly from a 409 stale revision without closing the dialog.
    await user.click(screen.getByRole("button", { name: "模板" }));
    await user.click(await screen.findByRole("menuitem", { name: "保存为新站点默认" }));
    const saveBtn = await screen.findByRole("button", { name: "保存为默认" });
    await user.click(saveBtn);

    // First call failed with 409 (rev 3); invalidation refetches rev 4 automatically.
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

describe("DirtyBar floating offset management", () => {
  it("sets and cleans up CSP-safe data-dirty-bar attribute without inline root style", async () => {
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

    unmount();
    expect(document.documentElement.dataset.dirtyBar).toBeUndefined();
  });
});
