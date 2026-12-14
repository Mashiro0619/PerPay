import { createElement, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CheckoutAutoReturnField } from "../src/components/CheckoutAutoReturnField";
import { CheckoutDisplayPreview } from "../src/components/CheckoutDisplayPreview";
import { auditValue } from "../src/lib/audit";
import { mergeSitePolicy, siteFieldValue } from "../src/lib/site-configuration";
import { DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS } from "../../src/shared/checkout-display";
import { checkoutLogoVersion } from "../../src/shared/checkout-logo";
import type { SitePolicy } from "../src/api/client";

function makeDisplay(
  overrides: Partial<SitePolicy["display"]> = {},
): SitePolicy["display"] {
  return {
    ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
    checkout_name: "演示商户",
    checkout_help_url: "https://help.example.com",
    checkout_show_product_name: true,
    ...overrides,
  };
}

describe("CheckoutDisplayPreview upgrades", () => {
  it.each(["desktop", "mobile"] as const)("uses the configured decrease in the %s preview", (viewport) => {
    const display = makeDisplay({ checkout_adjustment_hint: "为对账已微调 -{offset}" });
    const props = {
      display, orderPolicy: { amount_offset_direction: "DECREASE" as const, amount_offset_maximum_cents: 99 },
      previewState: "UNPAID" as const, onPreviewStateChange: vi.fn(), viewport, onViewportChange: vi.fn(),
    };
    const view = render(createElement(CheckoutDisplayPreview, props));
    expect(screen.getAllByText("¥18.99").length).toBeGreaterThan(0);
    expect(screen.queryByText("¥19.01")).not.toBeInTheDocument();
    expect(screen.getByText("−¥0.01", { exact: true })).toBeVisible();
    expect(screen.getByText("为对账已微调 −¥0.01")).toBeVisible();
    view.rerender(createElement(CheckoutDisplayPreview, {
      ...props, display: { ...display, checkout_show_amount_adjustment: false },
    }));
    expect(screen.queryByText("−¥0.01", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText("为对账已微调 −¥0.01")).not.toBeInTheDocument();
    expect(screen.getAllByText("¥18.99").length).toBeGreaterThan(0);
    view.rerender(createElement(CheckoutDisplayPreview, {
      ...props, orderPolicy: { amount_offset_direction: "DECREASE", amount_offset_maximum_cents: 0 },
    }));
    expect(screen.queryByText("−¥0.01", { exact: true })).not.toBeInTheDocument();
    expect(screen.getAllByText("¥19.00").length).toBeGreaterThan(0);
  });

  it("toggles independent light/dark preview theme without mutating documentElement", () => {
    const hadDark = document.documentElement.classList.contains("dark");
    const { container } = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay({ checkout_brand_accent: "indigo" }),
        previewState: "UNPAID",
        onPreviewStateChange: vi.fn(),
        viewport: "desktop",
        onViewportChange: vi.fn(),
      }),
    );

    const stage = container.querySelector(".checkout-preview-stage")!;
    expect(stage).not.toHaveAttribute("data-preview-theme");
    expect(stage).toHaveAttribute("data-checkout-accent", "indigo");

    fireEvent.click(screen.getByRole("button", { name: "预览外观：深色" }));
    expect(stage).toHaveAttribute("data-preview-theme", "dark");
    expect(document.documentElement.classList.contains("dark")).toBe(hadDark);

    fireEvent.click(screen.getByRole("button", { name: "预览外观：浅色" }));
    expect(stage).toHaveAttribute("data-preview-theme", "light");
    expect(document.documentElement.classList.contains("dark")).toBe(hadDark);

    fireEvent.click(screen.getByRole("button", { name: "预览外观：跟随后台" }));
    expect(stage).not.toHaveAttribute("data-preview-theme");
  });

  it("renders English preview copy and confirmed auto-return countdown preview", () => {
    render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay({
          checkout_locale: "en",
          checkout_auto_return_seconds: 5,
        }),
        previewState: "CONFIRMED",
        onPreviewStateChange: vi.fn(),
        viewport: "desktop",
        onViewportChange: vi.fn(),
      }),
    );

    expect(screen.getByText("Payment confirmed")).toBeVisible();
    expect(screen.getByText("Return to merchant (5s)")).toBeVisible();
    expect(screen.getByText("Stay on this page")).toBeVisible();
    expect(screen.getByText("Order summary")).toBeVisible();
    expect(screen.getByText("Merchant help")).toBeVisible();
  });

  it("allows clearing and typing multi-digit custom seconds in CheckoutAutoReturnField and clamps on blur", () => {
    const changes: Array<number | null> = [];
    function Harness() {
      const [val, setVal] = useState<number | null>(5);
      return createElement(CheckoutAutoReturnField, {
        value: val,
        onChange: (next) => {
          changes.push(next);
          setVal(next);
        },
      });
    }
    render(createElement(Harness));
    const input = screen.getByLabelText("自定义") as HTMLInputElement;
    expect(input.value).toBe("5");

    // Clear and type "1" then "15" without premature clamping to 3.
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "1" } });
    expect(input.value).toBe("1");
    fireEvent.change(input, { target: { value: "15" } });
    expect(input.value).toBe("15");
    expect(changes.at(-1)).toBe(15);

    // Out-of-range values clamp cleanly on blur.
    fireEvent.change(input, { target: { value: "2" } });
    expect(input.value).toBe("2");
    fireEvent.blur(input);
    expect(input.value).toBe("3");
    expect(changes.at(-1)).toBe(3);

    // Non-numeric input is ignored without clearing the draft, and Enter on out-of-range prevents premature form submit.
    const submitSpy = vi.fn((event: Event) => event.preventDefault());
    const form = document.createElement("form");
    form.addEventListener("submit", submitSpy);
    input.value && fireEvent.change(input, { target: { value: "99" } });
    fireEvent.change(input, { target: { value: "99-" } });
    expect(input.value).toBe("99");
    const enterEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => {
      input.dispatchEvent(enterEvent);
    });
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(input.value).toBe("30");
    expect(changes.at(-1)).toBe(30);
    expect(submitSpy).not.toHaveBeenCalled();
  });

  it("matches live CONFIRMED badge, collapses hollow terminal splits, anchors topbar hotspots downward, omits QR toolbar, and formats enum/logo values cleanly", () => {
    const confirmedView = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay({
          checkout_show_product_name: false,
          checkout_show_merchant_order_no: false,
          checkout_notice: null,
        }),
        previewState: "CONFIRMED",
        onPreviewStateChange: vi.fn(),
        viewport: "desktop",
        onViewportChange: vi.fn(),
      }),
    );
    expect(screen.getByText("已付款")).toBeVisible();
    expect(screen.queryByText("已完成")).not.toBeInTheDocument();
    expect(
      confirmedView.container.querySelector(".checkout-preview-card"),
    ).not.toHaveAttribute("data-preview-two-column");
    confirmedView.unmount();

    const mobileUnpaid = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay(),
        previewState: "UNPAID",
        onPreviewStateChange: vi.fn(),
        viewport: "mobile",
        onViewportChange: vi.fn(),
        onSelectTarget: vi.fn(),
      }),
    );
    expect(
      mobileUnpaid.container.querySelector("[data-preview-qr-tools]"),
    ).toBeNull();
    // Topbar hotspots project downward so tags never clip against card overflow or toolbar.
    for (const target of ["checkout_name", "checkout_show_countdown", "checkout_show_theme_toggle"]) {
      expect(
        mobileUnpaid.container.querySelector(`[data-preview-target="${target}"]`),
      ).toHaveAttribute("data-tag-side", "bottom");
    }
    mobileUnpaid.unmount();

    expect(auditValue("split", "policy.display.checkout_desktop_layout")).toBe("全屏分屏");
    expect(auditValue("emerald", "policy.display.checkout_brand_accent")).toBe("翡翠绿");
    expect(auditValue("zh-TW", "policy.display.checkout_locale")).toBe("繁體中文");
    expect(auditValue(5, "policy.display.checkout_auto_return_seconds")).toBe("5 秒");
    expect(auditValue(null, "policy.display.checkout_auto_return_seconds")).toBe("关闭");
    expect(auditValue("png:a1b2c3d4e5f6", "policy.display.checkout_logo_png_base64")).toBe(
      "自定义 Logo（a1b2c3d4e5f6）",
    );
    expect(auditValue(null, "policy.display.checkout_logo_png_base64")).toBe("默认图标");

    // Global siteFieldValue must NOT falsely translate arbitrary strings like a site named "emerald".
    expect(siteFieldValue("emerald")).toBe("emerald");
    expect(siteFieldValue("zh-TW")).toBe("zh-TW");

    // Path-scoped conflict formatters translate enums and differentiate distinct custom logos by digest.
    const basePolicy: SitePolicy = {
      orders: {
        order_ttl_seconds: 300,
        allow_zero_amount_offset: false,
        amount_offset_maximum_cents: 10,
        amount_reuse_cooldown_seconds: 300,
        pending_order_limit: null,
      },
      notification_delivery: {
        timeout_milliseconds: 5000,
        maximum_attempts: 5,
        retry_base_seconds: 15,
        retry_maximum_seconds: 300,
      },
      display: makeDisplay({ checkout_brand_accent: "default", checkout_logo_png_base64: null }),
    };
    const localPolicy: SitePolicy = {
      ...basePolicy,
      display: makeDisplay({
        checkout_brand_accent: "emerald",
        checkout_locale: "zh-TW",
        checkout_logo_png_base64: "LOCAL_LOGO_BYTES",
      }),
    };
    const remotePolicy: SitePolicy = {
      ...basePolicy,
      display: makeDisplay({
        checkout_brand_accent: "indigo",
        checkout_locale: "en",
        checkout_logo_png_base64: "REMOTE_LOGO_BYTES",
      }),
    };
    const merged = mergeSitePolicy(basePolicy, localPolicy, remotePolicy);
    const accentConflict = merged.conflicts.find((c) => c.path === "policy.display.checkout_brand_accent")!;
    const localeConflict = merged.conflicts.find((c) => c.path === "policy.display.checkout_locale")!;
    const logoConflict = merged.conflicts.find((c) => c.path === "policy.display.checkout_logo_png_base64")!;
    expect(accentConflict.format!(accentConflict.local)).toBe("翡翠绿");
    expect(accentConflict.format!(accentConflict.remote)).toBe("靛青");
    expect(localeConflict.format!(localeConflict.local)).toBe("繁體中文");
    expect(localeConflict.format!(localeConflict.remote)).toBe("English");
    expect(logoConflict.format!(logoConflict.local)).toBe(
      `自定义 Logo（${checkoutLogoVersion("LOCAL_LOGO_BYTES")}）`,
    );
    expect(logoConflict.format!(logoConflict.remote)).toBe(
      `自定义 Logo（${checkoutLogoVersion("REMOTE_LOGO_BYTES")}）`,
    );
    expect(logoConflict.format!(logoConflict.local)).not.toBe(logoConflict.format!(logoConflict.remote));
  });

  it("supports hideToolbar and fullscreen seamless canvas mode while keeping card width bounded", () => {
    const { container } = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay({ checkout_desktop_layout: "card" }),
        previewState: "UNPAID",
        onPreviewStateChange: vi.fn(),
        viewport: "desktop",
        onViewportChange: vi.fn(),
        previewTheme: "dark",
        hideToolbar: true,
        fullscreen: true,
      }),
    );

    const preview = container.querySelector("[data-checkout-preview]") as HTMLElement;
    expect(preview).toHaveAttribute("data-preview-fullscreen", "true");
    expect(preview.querySelector(".checkout-preview-toolbar")).toBeNull();
    expect(preview.querySelector(".checkout-preview-stage")).toHaveAttribute(
      "data-preview-theme",
      "dark",
    );
    expect(preview.querySelector(".checkout-preview-card")).toHaveClass("max-w-[46rem]");
  });

  it("wraps mobile preview in a decorative smartphone device frame with aria-hidden hardware chrome", () => {
    const { container } = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay(),
        previewState: "EXPIRED",
        onPreviewStateChange: vi.fn(),
        viewport: "mobile",
        onViewportChange: vi.fn(),
        hideToolbar: true,
        fullscreen: true,
      }),
    );

    const frame = container.querySelector("[data-preview-mobile-device]") as HTMLElement;
    expect(frame).toHaveClass("checkout-preview-mobile-frame", "checkout-preview-mobile-frame-fullscreen");
    const chrome = container.querySelectorAll("[data-preview-phone-chrome]");
    expect(chrome).toHaveLength(2);
    for (const node of chrome) {
      expect(node).toHaveAttribute("aria-hidden", "true");
    }
    expect(container.querySelector(".checkout-preview-phone-viewport")).not.toBeNull();
    expect(container.querySelector("[data-preview-help-link]")).toBeVisible();
  });

  it("omits the unpaid status badge completely when checkout_show_countdown is disabled", () => {
    const { container } = render(
      createElement(CheckoutDisplayPreview, {
        display: makeDisplay({ checkout_show_countdown: false }),
        previewState: "UNPAID",
        onPreviewStateChange: vi.fn(),
        viewport: "mobile",
        onViewportChange: vi.fn(),
        onSelectTarget: vi.fn(),
      }),
    );

    expect(container.querySelector('[data-preview-target="checkout_show_countdown"]')).toBeNull();
    expect(container.querySelector(".checkout-preview-topbar")).not.toHaveTextContent("待付款");
    expect(container.querySelector(".checkout-preview-topbar")).not.toHaveTextContent("剩余");
  });
});
