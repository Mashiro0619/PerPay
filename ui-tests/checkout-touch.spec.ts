import { test, expect, record } from "./fixtures";
import { screenshot } from "./audit";
import { expectTouchTarget } from "./touch-targets";

test.describe("touch and reduced motion", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 560 } });

  test("payment actions retain official shadcn targets, scrolling and readable content at 200 percent text zoom", async ({ page, manifest }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(manifest.origin + manifest.checkouts.open!);
    await expect(page.locator("[data-qr-image]")).toBeVisible();
    const targets = [];
    for (const button of await page.getByRole("button").all()) {
      if (!await button.isVisible() || !await button.isEnabled()) continue;
      await button.scrollIntoViewIfNeeded();
      const inlineCopy = await button.evaluate(element => element.classList.contains("checkout-copy-trigger"));
      targets.push(await expectTouchTarget(button, inlineCopy ? { minWidth: 16, minHeight: 16 } : undefined));
    }
    const query = page.getByRole("button", { name: "我已付款，查询状态", exact: true });
    const bounds = (await query.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(560);
    await record(page, info, { touch: true, targets, reducedMotion: true });

    await page.evaluate(() => document.documentElement.style.fontSize = "200%");
    await record(page, info, { zoom: "200% text", touch: true, reducedMotion: true });
    expect(await page.locator("[data-payable-amount]").evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
    await query.scrollIntoViewIfNeeded();
    await expect(query).toBeInViewport();
    const qrTrigger = page.locator("[data-qr-trigger]");
    await qrTrigger.click();
    const dialog = page.getByRole("dialog", { name: "付款二维码", exact: true });
    const close = dialog.getByRole("button", { name: "关闭二维码", exact: true });
    await expect(close).toBeInViewport();
    await dialog.locator("[data-qr-dialog-body]").evaluate(element => element.scrollTop = element.scrollHeight);
    await expect(close).toBeInViewport();
    await close.click();
    await expect(qrTrigger).toBeFocused();
    await screenshot(page, info, "touch-text-zoom");
  });
});
