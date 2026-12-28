// SPDX-License-Identifier: MIT
import type { Locator, TestInfo } from "@playwright/test";
import { expect, login, showEditableControls, test } from "./fixtures";

// Measure just the actionable labels. Truncated product names and scrollable tables
// are intentional and aren't covered by this assertion.
async function checkLabels(controls: Locator, info: TestInfo, name: string) {
  await expect(controls.first()).toBeVisible();
  const result = await controls.evaluateAll(async elements => {
    // Tab indicators and responsive toolbars react to font changes via ResizeObserver.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const labels = elements.filter(el => el.getClientRects().length).map(el => {
      const box = el.getBoundingClientRect();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const rects = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest(".sr-only")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        rects.push(...Array.from(range.getClientRects(), r => r.toJSON()));
      }
      return { label: el.textContent?.trim(), box: box.toJSON(), rects };
    });
    const problems = [];
    for (const { label, box, rects } of labels) {
      if (box.x < -1 || box.right > innerWidth + 1 ||
        rects.some(r => r.x < box.x - 1 || r.right > box.right + 1 ||
          r.top < box.top - 1 || r.bottom > box.bottom + 1)) problems.push(label);
    }
    const all = labels.flatMap(l => l.rects);
    const overlap = all.some((a, i) => all.slice(i + 1).some(b =>
      a.left + 1 < b.right && b.left + 1 < a.right && a.top + 1 < b.bottom && b.top + 1 < a.bottom));
    const overflow = document.documentElement.scrollWidth > innerWidth + 1;
    const outside = overflow ? [...document.querySelectorAll("main *")]
      .filter(el => el.getBoundingClientRect().right > innerWidth + 1)
      .filter(el => !el.children.length).slice(0, 16)
      .map(el => [el.nodeName, el.textContent?.slice(0, 32), el.getBoundingClientRect().right]) : [];
    return { labels, problems, overlap, overflow, outside };
  });
  if (result.problems.length || result.overlap || result.overflow) {
    await info.attach(name, { body: JSON.stringify(result), contentType: "application/json" });
    await controls.first().scrollIntoViewIfNeeded();
  }
  expect(result, name).toMatchObject({ problems: [], overlap: false, overflow: false });
}

test("mobile admin actions keep their text and counts visible with enlarged fonts", async ({ page, manifest }, info) => {
  await login(page, manifest);
  const site = manifest.routes.find(path => /^\/sites\/[^/]+\/settings$/.test(path))!;
  await showEditableControls(page, manifest.origin + "/admin/settings/admin-access");
  for (const [path, selector] of [
    ["/orders", 'main [role="tab"]'],
    ["/notifications", 'main [role="tab"]'],
    ["/work-items", 'main [role="tab"], main [aria-label="切换待处理与已忽略"] button'],
    ["/ledger", 'main [role="tab"], main a[href*="work-items?type="]'],
    ["/sites", 'main [role="tab"], main [aria-label="统计周期"] button, main button[aria-label="统计周期"]'],
    ["/settings/admin-access", "main button:text-is('加入当前 IP'), main form [data-slot=toggle-group] button"],
    [site + "/checkout", '[data-inspector-section="theme_mode"] button[aria-pressed]'],
  ] as const) {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(manifest.origin + "/admin" + path);
    const controls = page.locator(selector);
    await expect(controls.first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      for (const scale of [100, 200]) {
        await page.evaluate(percent => { document.documentElement.style.fontSize = percent + "%"; }, scale);
        await checkLabels(controls, info, `${path}-${width}-${scale}`);
      }
    }
    if (path === "/settings/admin-access") {
      await page.getByRole("button", { name: "加入当前 IP" }).click();
      await checkLabels(page.getByRole("button", { name: "已含当前 IP" }), info, "ip-selected");
    } else if (path === "/orders") {
      const next = page.getByRole("button", { name: "下一页" }).first();
      await next.click();
      await expect(next).toBeEnabled();
      await next.click();
      await expect(page.getByRole("button", { name: "首页", exact: true }).first()).toBeVisible();
      await page.setViewportSize({ width: 320, height: 568 });
      await checkLabels(page.getByRole("button", { name: /^(首页|上一页|下一页)$/ }), info, "page-three");
    }
  }
});

test("old links stay disabled and disputed orders never offer a payment action", async ({ page, manifest }) => {
  await login(page, manifest);
  for (const key of ["orderArchivedCheckout", "orderDisputed"]) {
    await page.goto(manifest.origin + "/admin" + manifest.details[key]);
    const more = page.getByRole("button", { name: "更多操作", exact: true }).first();
    await expect(more).toBeVisible();
    await expect(page.getByText("打开收银台", { exact: true })).toHaveCount(0);
    if (key === "orderDisputed") await expect(page.getByText(/^原应付 ¥/).first()).toBeVisible();
    await more.click();
    if (key === "orderArchivedCheckout") {
      await expect(page.getByRole("menuitem", { name: "付款链接已失效" })).toBeDisabled();
      await expect(page.locator('a[href$="/checkout"]')).toHaveCount(0);
    } else {
      await expect(page.getByRole("menuitem", { name: /查看核实页|付款链接已失效/ })).toBeVisible();
    }
  }
});

test("list searches stay usable with a narrow desktop column", async ({ page, manifest }) => {
  await login(page, manifest);
  for (const path of ["/orders", "/work-items", "/sites", "/audit"]) {
    await page.setViewportSize({ width: 1280, height: 920 });
    await page.goto(manifest.origin + "/admin" + path);
    const search = page.locator("main [data-toolbar-search]");
    await expect(search).toBeVisible();
    await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute("data-state", "expanded");
    await page.setViewportSize({ width: 768, height: 920 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await search.focus();
    await expect(search).toBeFocused();
    const bounds = await search.evaluate(input => {
      const box = input.getBoundingClientRect();
      return { width: box.width, right: box.right, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(bounds.width, path).toBeGreaterThan(100);
    expect(bounds.right, path).toBeLessThanOrEqual(768);
    expect(bounds.overflow, path).toBeLessThanOrEqual(1);
  }
});

test("detail titles and actions fit beside the sidebar at double text size", async ({ page, manifest }, info) => {
  await login(page, manifest);
  for (const [key, action] of [
    ["notificationHttp", "关联订单"],
    ["ledgerAssociated", "查看关联订单"],
    ["orderLong", "人工确认收款"],
  ] as const) {
    const url = manifest.origin + "/admin" + manifest.details[key];
    await page.setViewportSize({ width: 1280, height: 930 });
    await showEditableControls(page, url);
    await page.goto(url);
    const header = page.locator("#main-content header");
    const title = header.locator("h1");
    await expect(title).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    for (const width of [1280, 768, 900]) {
      await page.setViewportSize({ width, height: 930 });
      await expect(title).toBeVisible();
      await expect(header.getByRole("button", { name: action, exact: true })).toBeVisible();
      await checkLabels(header.locator('[data-slot="button"]:visible'), info, `${key}-${width}`);
    }
  }
});

test("order details and recent orders reflow at double text size", async ({ page, manifest }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin" + manifest.details.orderPaid);
  await expect(page.getByText("收款凭证", { exact: true })).toBeVisible();
  const summary = page.locator("#main-content aside").first();
  await expect(summary).toHaveCSS("position", "sticky");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(summary).toHaveCSS("position", "static");
  await checkLabels(page.locator('[data-slot="breadcrumb"] [aria-current="page"]'), info, "detail-title");
  await info.attach("desktop-order", { body: await page.screenshot(), contentType: "image/png" });

  const pendingUrl = manifest.origin + "/admin" + manifest.details.orderLong;
  await showEditableControls(page, pendingUrl);
  await page.goto(pendingUrl);
  const settle = page.getByRole("button", { name: "人工确认收款", exact: true });
  await expect(settle).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  await checkLabels(settle, info, "pending-order-action");

  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(manifest.origin + "/admin/");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const name = page.locator('main ul li button span[title^="示例商品"]:visible').first();
  await expect(name).toBeVisible();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    const geometry = await name.evaluate(el => {
      const title = el.getBoundingClientRect();
      const amount = el.nextElementSibling!.getBoundingClientRect();
      return { characters: title.width / parseFloat(getComputedStyle(el).fontSize), gap: amount.top - title.bottom };
    });
    expect(geometry.characters).toBeGreaterThanOrEqual(4);
    expect(geometry.gap).toBeGreaterThanOrEqual(0);
  }
});
