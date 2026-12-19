import { test, expect, record } from "./fixtures";
for (const theme of ["light", "dark"] as const) test(`${theme}: checkout status keeps one heading and removes payment instructions at completion`, async ({ page, manifest }, info) => {
  await page.emulateMedia({ colorScheme: theme });
  for (const [scenario, title] of [["open", "支付宝付款"], ["fullEvidence", "付款成功"], ["disputed", "付款待商家核实"], ["expired", "付款时间已过"], ["closed", "订单已关闭"]] as const) {
    expect(manifest.checkouts[scenario!], `missing generated ${scenario} fixture`).toBeTruthy();
    await page.goto(manifest.origin + manifest.checkouts[scenario!]!);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title!);
    const badge = page.locator('[data-checkout-payment] [data-checkout-status] [data-slot="badge"]');
    if (scenario === "open") {
      await expect(badge.first()).toHaveAttribute("data-variant", "secondary");
    } else {
      await expect(badge).toHaveCount(0);
      await expect(page.locator("[data-qr-image]")).toHaveCount(0);
      await expect(page.locator("[data-merchant-order-no]").first()).toBeVisible();
      if (scenario === "fullEvidence") await expect(page.locator("[data-payable-amount]").first()).toContainText("129.01");
      else await expect(page.locator("[data-payable-amount]")).toHaveCount(0);
    }
    await record(page, info, { scenario });
  }
});
