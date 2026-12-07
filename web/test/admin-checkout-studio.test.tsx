import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DirtyBar } from "../src/components/dirty-bar";
import { CheckoutStudio } from "../src/features/checkout-studio/checkout-studio";
import { normalizeSiteDisplay } from "../src/features/checkout-studio/checkout-preview";
import type { SiteCheckoutDisplay } from "../../src/shared/checkout-display";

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
