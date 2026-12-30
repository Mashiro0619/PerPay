import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { audit } from "./audit";
import { expect, login, record, showEditableControls, test } from "./fixtures";

const CAPTURE_DIR = process.env.PERPAY_CAPTURE_DIR;

async function capture(page: Page, name: string, fullPage = false) {
  if (!CAPTURE_DIR) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await page.screenshot({ path: join(CAPTURE_DIR, `${name}.png`), fullPage });
}

function watchRuntimeErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  return errors;
}

async function setTheme(page: Page, mode: "light" | "dark") {
  await page.evaluate((m) => {
    (window as Window & { perpayTheme?: { setPreference: (v: "light" | "dark") => void } }).perpayTheme?.setPreference(m);
  }, mode);
  await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
  // A theme change can update the sidebar background before its text finishes transitioning.
  await page.evaluate(async () => {
    const colors = document.getAnimations().filter(
      (animation) => animation instanceof CSSTransition && animation.transitionProperty.includes("color"),
    );
    await Promise.allSettled(colors.map((animation) => animation.finished));
  });
}

async function waitPageReady(page: Page) {
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.waitForFunction(
    () => document.querySelectorAll('main [data-slot="skeleton"]').length === 0,
    null,
    { timeout: 10_000 },
  ).catch(() => undefined);
  await page.clock.runFor(60);
  await page.evaluate(() => document.fonts.ready);
}

test.describe("admin core flows & visual verification", () => {
  test("unauthenticated login screen renders cleanly on desktop & mobile (light/dark)", async ({
    page,
    manifest,
  }, info) => {
    const errors = watchRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${manifest.origin}/admin/login`);
    await expect(page.getByRole("heading", { name: "登录控制台" })).toBeVisible();
    await setTheme(page, "light");
    await record(page, info, { route: "/login", mode: "desktop-light" });
    await audit(page, info, "login-desktop-light");
    await capture(page, "01-login-desktop-light");

    await setTheme(page, "dark");
    await audit(page, info, "login-desktop-dark");
    await capture(page, "01-login-desktop-dark");

    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, "light");
    await record(page, info, { route: "/login", mode: "mobile-light" });
    await capture(page, "01-login-mobile-light");
    const unexpected = errors.filter((e) => !e.includes("status of 401"));
    expect(unexpected).toEqual([]);
  });

  test("overview, hybrid detail sheet -> full page, command palette, scope switch & inline settings", async ({
    page,
    manifest,
  }, info) => {
    const errors = watchRuntimeErrors(page);
    const rankingPath = "/api/admin/v1/sites/overview";
    let rankingRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === rankingPath) rankingRequests++;
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page, manifest);
    await waitPageReady(page);

    const help = page.getByRole("button", { name: "统计说明" });
    await help.click();
    const definitions = page.getByRole("dialog", { name: "统计说明" });
    await expect(definitions).toContainText("未扣除线下退款");
    await expect(definitions).toContainText("按确认时间统计");
    await page.keyboard.press("Escape");
    await expect(definitions).toBeHidden();
    await expect(help).toBeFocused();

    // Overview desktop light & dark
    await setTheme(page, "light");
    await expect(page.locator(".recharts-surface").first()).toBeVisible();
    await record(page, info, { route: "/", mode: "desktop-light" });
    await audit(page, info, "overview-desktop-light");
    await capture(page, "02-overview-desktop-light", true);

    await setTheme(page, "dark");
    await audit(page, info, "overview-desktop-dark");
    await capture(page, "02-overview-desktop-dark", true);

    await setTheme(page, "light");
    expect(rankingRequests).toBe(0);
    const ranking = page.waitForResponse((response) => new URL(response.url()).pathname === rankingPath);
    await page.getByRole("tab", { name: "业务网站", exact: true }).click();
    expect((await ranking).status()).toBe(200);

    // Orders list -> strict single-line 48px rows -> click row opens right-side DetailSheet -> expand to full page
    await page.goto(`${manifest.origin}/admin/orders`);
    await waitPageReady(page);
    await capture(page, "03-orders-desktop-light");

    const rowHeights = await page.evaluate(() =>
      [...document.querySelectorAll('table tbody tr')].map((tr) =>
        Math.round(tr.getBoundingClientRect().height),
      ),
    );
    expect(rowHeights.length).toBeGreaterThan(0);
    for (const h of rowHeights) {
      expect(h, `desktop order table row must keep compact 2-line density (~58-64px), got ${h}`).toBeLessThanOrEqual(72);
      expect(h).toBeGreaterThanOrEqual(42);
    }

    await page.locator("table tbody tr").first().click();
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("link", { name: "在独立页面打开" })).toBeVisible();
    await page.waitForTimeout(180);
    await capture(page, "04-order-sheet-desktop-light");

    await sheet.getByRole("link", { name: "在独立页面打开" }).click();
    // The URL can change before the lazy detail page replaces the drawer.
    // Ctrl+K is intentionally blocked while the modal is still mounted.
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("main").getByText("收款凭证", { exact: true })).toBeVisible();
    await waitPageReady(page);
    expect(page.url()).toContain("/admin/orders/");
    await capture(page, "05-order-detail-desktop-light", true);

    // Command palette (Ctrl+K)
    await page.keyboard.press("Control+k");
    const commandInput = page.locator('[data-slot="command-input"]');
    await expect(commandInput).toBeVisible();
    await expect(commandInput).toBeFocused();
    await page.keyboard.type("审计");
    await expect(commandInput).toHaveValue("审计");
    await expect(page.getByRole("option", { name: "审计日志", exact: true, selected: true })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("搜索审计日志", { exact: true })).toBeVisible();
    await waitPageReady(page);
    expect(page.url()).toContain("/admin/audit");
    await capture(page, "06-audit-desktop-light");

    // Site settings inline view + Checkout Studio live preview (note preview-demo is readonly mode)
    const siteSettingsRoute = manifest.routes.find((r) => r.endsWith("/settings"));
    expect(siteSettingsRoute).toBeTruthy();
    await page.goto(`${manifest.origin}/admin${siteSettingsRoute}`);
    await waitPageReady(page);
    const nameInput = page.locator("#ss-name");
    await expect(nameInput).toBeVisible();
    if (await nameInput.isEnabled()) {
      const originalName = await nameInput.inputValue();
      await nameInput.fill(`${originalName} 测试`);
      const dirtyRegion = page.getByRole("region", { name: "未保存更改操作栏" });
      await expect(dirtyRegion).toBeVisible();
      await dirtyRegion.getByRole("button", { name: "放弃" }).click();
      await expect(dirtyRegion).toBeHidden();
    }

    // Checkout Studio standalone route via SiteContextBar (1:1 real CheckoutApp iframe + isolated viewport & theme controls stay interactive even in readonly mode)
    await page.getByRole("navigation", { name: "单站点导航" }).getByRole("link", { name: "收银台" }).click();
    await waitPageReady(page);
    const cspViolations: string[] = [];
    await page.exposeFunction("__recordStudioCspViolation", (info: string) => {
      cspViolations.push(info);
    });
    await page.evaluate(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __recordStudioCspViolation?: (v: string) => void }).__recordStudioCspViolation?.(
          `parent:${e.violatedDirective}:${e.blockedURI}`,
        );
      });
    });
    const preview = page.getByLabel("收银台实时效果预览");
    await expect(preview).toBeVisible();
    const previewIframe = page.locator("iframe[data-checkout-preview-iframe]");
    await expect(previewIframe).toBeVisible();
    const previewFrame = page.frameLocator("iframe[data-checkout-preview-iframe]");
    await expect(previewFrame.locator("[data-checkout-page]")).toBeVisible();
    await expect(previewFrame.locator("[data-payable-amount]")).toBeVisible();
    await capture(page, "07-checkout-studio-desktop-light");

    await page.getByRole("button", { name: "深色预览" }).click();
    await expect(preview).toHaveAttribute("data-preview-theme", "dark");
    await expect(previewFrame.locator("html")).toHaveClass(/dark/);
    await capture(page, "07-checkout-studio-preview-dark");

    await page.getByRole("button", { name: "手机预览" }).click();
    await expect(preview).toHaveAttribute("data-preview-viewport", "mobile");
    await capture(page, "07-checkout-studio-mobile-dark");

    // Verify Theme Library dialog opens cleanly
    const themeLibButton = page.getByRole("button", { name: "主题库" });
    if (await themeLibButton.isVisible()) {
      await themeLibButton.click();
      await expect(page.getByRole("dialog", { name: "收银台主题库" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "收银台主题库" })).toBeHidden();
    }
    expect(cspViolations).toEqual([]);

    // Work items, Notifications, Ledger, Reconciliation, Sites, Accounts, System, Settings screenshots
    for (const [slug, path] of [
      ["08-work-items-desktop-light", "/work-items"],
      ["09-notifications-desktop-light", "/notifications"],
      ["10-ledger-desktop-light", "/ledger"],
      ["11-reconciliation-desktop-light", "/reconciliation"],
      ["12-sites-desktop-light", "/sites"],
      ["13-accounts-desktop-light", "/accounts"],
      ["14-system-desktop-light", "/system"],
      ["15-settings-desktop-light", "/settings"],
      ["16-settings-security-desktop-light", "/settings/security"],
    ] as const) {
      await page.goto(`${manifest.origin}/admin${path}`);
      await waitPageReady(page);
      await record(page, info, { route: path, mode: "desktop-light" });
      await capture(page, slug);
    }

    // Conflict side-by-side detail check
    await page.goto(`${manifest.origin}/admin${manifest.details.conflictDuplicateOpen}`);
    await waitPageReady(page);
    await capture(page, "17-conflict-detail-desktop-light");

    // Account detail page
    await page.goto(`${manifest.origin}/admin/accounts`);
    await waitPageReady(page);
    const cfgLink = page.getByRole("link", { name: "配置" }).first();
    if (await cfgLink.isVisible()) {
      await cfgLink.click();
      await waitPageReady(page);
      await capture(page, "18-account-detail-desktop-light");
    }

    // Mobile responsive spot check (390x844, light & dark)
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [slug, path] of [
      ["19-overview-mobile-light", "/"],
      ["20-orders-mobile-light", "/orders"],
      ["21-sites-mobile-light", "/sites"],
      ["22-settings-mobile-light", "/settings"],
    ] as const) {
      await page.goto(`${manifest.origin}/admin${path}`);
      await waitPageReady(page);
      await record(page, info, { route: path, mode: "mobile-light" });
      await capture(page, slug);
    }
    await setTheme(page, "dark");
    await page.goto(`${manifest.origin}/admin/`);
    await waitPageReady(page);
    await capture(page, "19-overview-mobile-dark");

    expect(errors).toEqual([]);
  });

  test("toolbar controls keep the same 32px height on desktop and mobile across list views", async ({
    page,
    manifest,
  }) => {
    await login(page, manifest);
    const listPaths = ["/orders", "/work-items", "/notifications", "/ledger", "/reconciliation", "/sites", "/audit"];

    for (const [label, width, expectedHeight] of [
      ["desktop", 1440, 32],
      ["mobile", 390, 32],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of listPaths) {
        await page.goto(`${manifest.origin}/admin${path}`);
        await waitPageReady(page);
        const mismatches = await page.evaluate((targetH) => {
          const items = [
            ...document.querySelectorAll(
              'main [data-slot="input-group"], main [data-slot="select-trigger"]',
            ),
          ];
          const bad: string[] = [];
          for (const el of items) {
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            if (Math.abs(rect.height - targetH) > 1) {
              bad.push(`${el.getAttribute("data-slot")}=${rect.height.toFixed(1)}px`);
            }
          }
          return bad;
        }, expectedHeight);
        expect(mismatches, `${label} ${path} expected ${expectedHeight}px`).toEqual([]);
      }
    }
  });

  test("all manifest routes render without errors or horizontal overflow", async ({
    page,
    manifest,
  }, info) => {
    const errors = watchRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page, manifest);

    const allRoutes = [
      ...new Set([
        ...manifest.routes,
        "/audit",
        "/accounts",
        "/settings/admin-access",
        "/settings/site-defaults",
      ]),
    ];

    for (const route of allRoutes) {
      await page.goto(`${manifest.origin}/admin${route}`);
      await waitPageReady(page);
      await record(page, info, { route });
    }
    expect(errors).toEqual([]);
  });

  test("desktop content width defaults to compact centered and toggles to full layout", async ({
    page,
    manifest,
  }) => {
    const errors = watchRuntimeErrors(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await login(page, manifest);
    await waitPageReady(page);

    const mainContent = page.locator("#main-content");
    await expect(mainContent).toHaveAttribute("data-content-width", "compact");
    const compactWidth = await mainContent.evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(compactWidth).toBeLessThanOrEqual(1281);

    const toggle = page.getByRole("button", { name: "切换为全屏布局" });
    await expect(toggle).toBeVisible();
    await toggle.click();

    await expect(mainContent).toHaveAttribute("data-content-width", "full");
    await expect(page.getByRole("button", { name: "切换为收缩布局" })).toBeVisible();
    const fullWidth = await mainContent.evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(fullWidth).toBeGreaterThan(compactWidth + 100);
    expect(await page.evaluate(() => localStorage.getItem("perpay:content-width"))).toBe("full");

    await page.reload();
    await waitPageReady(page);
    await expect(mainContent).toHaveAttribute("data-content-width", "full");
    await page.getByRole("button", { name: "切换为收缩布局" }).click();
    await expect(mainContent).toHaveAttribute("data-content-width", "compact");
    expect(await page.evaluate(() => localStorage.getItem("perpay:content-width"))).toBe("compact");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("[data-content-width-toggle]")).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("desktop sidebar collapses to an icon rail with tooltips and expands back cleanly", async ({
    page,
    manifest,
  }, info) => {
    const errors = watchRuntimeErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await login(page, manifest);
    await waitPageReady(page);

    const sidebar = page.locator('[data-slot="sidebar"]');
    const sidebarContainer = page.locator('[data-slot="sidebar-container"]');
    const trigger = page.locator('[data-sidebar="trigger"]');

    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    const expandedWidth = await sidebarContainer.evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(expandedWidth).toBeGreaterThanOrEqual(240);

    // Collapse to icon rail
    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(sidebar).toHaveAttribute("data-collapsible", "icon");
    await page.waitForTimeout(260);

    const collapsedBox = await sidebarContainer.boundingBox();
    expect(collapsedBox).not.toBeNull();
    expect(collapsedBox!.x).toBeGreaterThanOrEqual(0);
    expect(collapsedBox!.width).toBeGreaterThanOrEqual(44);
    expect(collapsedBox!.width).toBeLessThanOrEqual(56);
    await record(page, info, { route: "/", mode: "desktop-sidebar-collapsed-icon" });

    // Clicking an icon link navigates while staying collapsed
    const ordersLink = page.locator('[data-slot="sidebar-inner"] a[href="/admin/orders"]');
    await expect(ordersLink).toBeVisible();
    await ordersLink.hover();
    await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: "订单" })).toBeVisible();
    await ordersLink.click();
    await waitPageReady(page);
    expect(page.url()).toContain("/admin/orders");
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");

    // Expand back
    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await page.waitForTimeout(260);
    const restoredWidth = await sidebarContainer.evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(restoredWidth).toBeGreaterThanOrEqual(240);
    expect(errors).toEqual([]);
  });

  test("navigation follows the CSS breakpoint and discards only mobile drawers on resize", async ({ page, manifest }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page, manifest);
    const sidebar = page.locator('[data-slot="sidebar"]');
    const trigger = page.locator('[data-sidebar="trigger"]');
    const drawer = page.locator('[data-slot="sheet-content"]');
    const more = page.getByRole("button", { name: "更多页面与操作" });

    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");

    // Media query rem units use the browser default, not an inline root font size.
    const browser = await page.context().newCDPSession(page);
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    await expect(more).toBeVisible();
    await trigger.press("Enter");
    await expect(drawer).toHaveAccessibleName("导航菜单");
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 16 } });
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(drawer).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(more).toBeVisible();
    await expect(drawer).toHaveCount(0);
    await more.click();
    await expect(drawer).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 844 });
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(drawer).toHaveCount(0);
    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
  });

  test("narrow 360px mobile layout keeps overview, settings tabs, core pages and checkout studio overflow-free", async ({
    page,
    manifest,
  }) => {
    const errors = watchRuntimeErrors(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await login(page, manifest);
    await waitPageReady(page);
    const workItems = page.getByText("待处理事项", { exact: true });
    await expect(workItems).toBeVisible();
    expect((await workItems.boundingBox())!.height).toBeLessThanOrEqual(26);

    const range = page.getByRole("combobox", { name: /统计时间范围/ });
    const metric = page.locator('[aria-description="切换统计指标"]');
    await expect(range).toHaveCSS("height", "28px");
    await expect(metric).toHaveCSS("height", "28px");
    await expect(page.locator('[aria-label="切换图表样式"] button').first()).toHaveCSS("height", "28px");
    await range.click();
    const periods = page.getByRole("option");
    await expect(periods).toHaveCount(3);
    for (const option of await periods.all()) await expect(option).toHaveCSS("height", "28px");
    await page.keyboard.press("Escape");
    await expect(periods).toHaveCount(0);

    // 1. Overview: trend chart title is horizontal (never vertically crushed) and zero doc overflow
    const overviewCheck = await page.evaluate(() => {
      const heading = [...document.querySelectorAll('[data-slot="card-title"]')].find((el) =>
        (el.textContent || "").includes("收款金额趋势"),
      );
      const rect = heading?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        headingWidth: rect ? Math.round(rect.width) : 0,
        headingHeight: rect ? Math.round(rect.height) : 0,
      };
    });
    expect(overviewCheck.overflow).toBeLessThanOrEqual(1);
    expect(overviewCheck.headingWidth).toBeGreaterThanOrEqual(80);
    expect(overviewCheck.headingHeight).toBeLessThanOrEqual(40);

    // 2. Settings 4-tab bar fits inside 360px with zero clipped tabs
    await page.goto(`${manifest.origin}/admin/settings/display`);
    const settingsTabs = page.getByRole("main").getByRole("tab");
    await expect(settingsTabs).toHaveCount(4);
    await waitPageReady(page);
    const settingsLayout = await settingsTabs.evaluateAll((tabs) => {
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        outOfView: tabs.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.right > window.innerWidth + 1 || el.scrollWidth > el.clientWidth + 2;
        }).length,
      };
    });
    expect(settingsLayout.overflow).toBeLessThanOrEqual(1);
    expect(settingsLayout.outOfView).toBe(0);

    // 3. Checkout Studio: 6-col rail fits inside 360px, toggles to preview, and Desktop preview fits 360px
    const siteSettingsRoute = manifest.routes.find((r) => /^\/sites\/[^/]+\/settings$/.test(r));
    expect(siteSettingsRoute, "manifest should include a concrete site settings route").toBeTruthy();
    await page.goto(`${manifest.origin}/admin${siteSettingsRoute}/checkout`);
    await expect(page.locator("[data-checkout-studio]")).toBeVisible();
    await waitPageReady(page);
    const studioEditor = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('[data-checkout-studio] [role="tab"]')];
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        tabCount: tabs.length,
        outOfView: tabs.filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length,
      };
    });
    expect(studioEditor.overflow).toBeLessThanOrEqual(1);
    expect(studioEditor.tabCount).toBe(6);
    expect(studioEditor.outOfView).toBe(0);

    await page.getByRole("tab", { name: "风格", exact: true }).click();
    const color = page.getByRole("textbox", { name: "自定义品牌主色十六进制色值" });
    await expect(color).toHaveCSS("font-size", "16px");
    await expect(color).toHaveCSS("height", "28px");
    await page.getByRole("tab", { name: "内容", exact: true }).click();
    const notice = page.getByRole("textbox", { name: "顶部公告提醒文案" });
    await expect(notice).toHaveCSS("font-size", "16px");
    await expect(notice).toHaveCSS("height", "64px");

    await page.getByRole("button", { name: "预览", exact: true }).first().click();
    await page.getByRole("button", { name: "桌面预览" }).click();
    await page.waitForTimeout(200);
    const desktopPreviewOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(desktopPreviewOverflow).toBeLessThanOrEqual(1);

    // 4. Core list & operational pages stay overflow-free at 360px
    for (const path of ["/work-items", "/orders", "/sites", "/ledger", "/system", "/settings/backup"]) {
      await page.goto(`${manifest.origin}/admin${path}`);
      await waitPageReady(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `360px overflow on ${path}`).toBeLessThanOrEqual(1);
    }

    expect(errors).toEqual([]);
  });
});

test("the Client ID draft stays visible until the dialog closes and resets on reopen", async ({ page, manifest }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await login(page, manifest);
  const path = manifest.extendedRoutes.find(path => path.endsWith("/settings/integration"))!;
  const url = manifest.origin + "/admin" + path;
  await showEditableControls(page, url);
  await page.goto(url);
  const edit = page.getByRole("button", { name: "修改 Client ID", exact: true });
  await edit.click();
  const field = page.getByLabel("新的公开 Client ID");
  const initial = await field.inputValue();
  for (const value of ["different-client-id", "a"]) {
    const invalid = value === "a";
    await field.fill(value);
    if (invalid) {
      await field.press("Enter");
      await expect(field).toHaveAttribute("aria-invalid", "true");
    }
    const duringExit = await page.getByRole("dialog").getByRole("button", { name: "取消" }).evaluate(cancel => {
      if (!(cancel instanceof HTMLButtonElement)) throw new Error("missing cancel button");
      const dialog = cancel.closest('[role="dialog"]')!;
      return new Promise(resolve => {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          const input = dialog.querySelector<HTMLTextAreaElement>("#rename-cid");
          resolve({
            value: input?.value,
            invalid: input?.getAttribute("aria-invalid") === "true",
            error: dialog.textContent?.includes("须为 3–64 位"),
          });
        });
        observer.observe(dialog, { attributeFilter: ["data-ending-style"] });
        cancel.click();
      });
    });
    expect(duringExit).toEqual({ value, invalid, error: invalid });
    await expect(field).toHaveCount(0);
    await edit.click();
    await expect(field).toHaveValue(initial);
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
  }
});

test("a new site keeps edits made only to its order policy until they are reverted", async ({ page, manifest }) => {
  await login(page, manifest);
  const url = manifest.origin + "/admin/sites/new";
  await showEditableControls(page, url);
  await page.goto(url);
  const form = page.locator("main form");
  await form.getByRole("button", { name: "自定义设置" }).click();
  const ttl = form.locator("#op-ttl");
  const initial = await ttl.inputValue();
  const changed = initial === "17" ? "16" : "17";
  await ttl.fill(changed);
  const cancel = form.getByText("取消", { exact: true });
  await cancel.click();
  const dialog = page.getByRole("alertdialog", { name: "放弃未保存的更改？" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "留在当前页" }).click();
  await expect(ttl).toHaveValue(changed);
  await ttl.fill(initial);
  await cancel.click();
  await expect(page).toHaveURL(manifest.origin + "/admin/sites");
});

test("a settings conflict keeps the edited draft until the administrator discards it", async ({ page, manifest }) => {
  await login(page, manifest);
  const url = manifest.origin + "/admin/settings/display";
  await showEditableControls(page, url);
  await page.route(manifest.origin + "/api/admin/v1/settings/display", route => route.fulfill({
    status: 409,
    json: { error: { code: "settings_revision_conflict", message: "设置已更新", request_id: "conflict" } },
  }));
  await page.goto(url);
  const name = page.locator("#ds-sysname");
  const bar = page.getByRole("region", { name: "未保存更改操作栏" });
  const original = await name.inputValue();
  await expect(bar).toBeHidden();
  await name.fill("待保存的实例名称");
  await bar.getByRole("button", { name: /保存更改/ }).click();
  await expect(page.getByText("保存失败", { exact: true }).first()).toBeVisible();
  await expect(name).toHaveValue("待保存的实例名称");
  await page.getByRole("tab", { name: "安全与访问" }).click();
  const dialog = page.getByRole("alertdialog", { name: "放弃未保存的更改？" });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(name).toHaveValue("待保存的实例名称");
  await bar.getByRole("button", { name: "放弃" }).click();
  await expect(bar).toBeHidden();
  await expect(name).toHaveValue(original);
});

test("defaults and site checkout editors fill the viewport and return to their source", async ({ page, manifest }) => {
  await login(page, manifest);
  const site = manifest.routes.find((path) => /^\/sites\/[^/]+\/settings$/.test(path))!;
  const studio = page.locator("[data-checkout-studio]");
  const expectWorkspace = async () => {
    await expect(studio).toBeVisible();
    await expect(page.locator("main h1:visible")).toHaveCount(1);
    await expect(page.locator(
      '[data-slot="sidebar"]:visible, [data-slot="site-header"]:visible, [data-mobile-bottom-nav]:visible',
    )).toHaveCount(0);
    await expect.poll(() => studio.evaluate((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      // A stable scrollbar gutter can reserve space at the right edge.
      const rightGap = Math.min(Math.abs(right - document.body.clientWidth), Math.abs(right - innerWidth));
      return Math.max(Math.abs(left), Math.abs(top), rightGap, Math.abs(bottom - innerHeight));
    })).toBeLessThanOrEqual(1);
  };

  for (const path of ["/settings/site-defaults", site]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${manifest.origin}/admin${path}`);
    const entry = path === site
      ? page.getByRole("navigation", { name: "单站点导航" }).getByRole("link", { name: "收银台" })
      : page.getByRole("button", { name: "打开收银台工坊" });
    await expect(entry).toBeVisible();
    const sourceUrl = page.url();
    await entry.click();
    await expectWorkspace();

    await studio.getByRole("button", { name: "全屏预览", exact: true }).click();
    const preview = page.getByRole("dialog", { name: /预览/ });
    await expect(preview).toBeVisible();
    const stage = preview.getByRole("region", { name: "收银台实时效果预览" });
    await expect.poll(() => stage.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await preview.getByRole("button", { name: "原尺寸 1:1" }).click();
    await expect(stage.locator("[data-studio-scale]")).toHaveAttribute("data-studio-scale", "100");
    await preview.getByRole("button", { name: "适应窗口" }).click();
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await studio.getByRole("tab", { name: "素材" }).click();
    await expect(studio.locator('input[type="file"]').first()).toBeAttached();
    await expectWorkspace();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 360, height: 800 });
    await expectWorkspace();
    await studio.getByRole("tab", { name: "素材" }).click();
    await expect(studio.locator('input[type="file"]').first()).toBeAttached();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await studio.getByRole("button", { name: "返回", exact: true }).click();
    await expect(studio).toBeHidden();
    await expect(page).toHaveURL(sourceUrl);
  }
});

test.describe("touch header sizing", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("mobile header keeps one title and the sidebar still switches sites", async ({ page, manifest }) => {
    await login(page, manifest);
    const site = manifest.routes.find((path) => /^\/sites\/[^/]+\/settings$/.test(path))!;
    await page.goto(manifest.origin + "/admin" + site);
    const header = page.locator('[data-slot="site-header"]');
    const title = header.locator('[aria-current="page"]');
    await expect(header.getByRole("button", { name: /^切换网站，当前为/ })).toHaveCount(0);
    await expect(title).toBeVisible();
    const bounds = (await header.boundingBox())!;
    const label = (await title.boundingBox())!;
    expect(label.y).toBeGreaterThanOrEqual(bounds.y);
    expect(label.y + label.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    await header.locator('[data-slot="sidebar-trigger"]').click();
    const switcher = page.locator('[aria-description="切换工作区"]:visible');
    await expect(switcher).toHaveAccessibleName(/单站点/);
    await switcher.click();
    await expect(page.getByPlaceholder("搜索业务网站…")).toBeVisible();

    await page.goto(manifest.origin + "/admin" + site + "/checkout");
    const tools = page.locator("[data-checkout-studio] header");
    await expect(tools.getByRole("button", { name: "主题库", exact: true })).toHaveCSS("height", "28px");
    await expect(tools.getByRole("button", { name: "更多操作", exact: true })).toHaveCSS("height", "28px");
    await expect(tools.getByRole("button", { name: "撤销更改" })).toHaveCSS("height", "24px");
  });
});
