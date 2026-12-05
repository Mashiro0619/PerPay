import AxeBuilder from "@axe-core/playwright";
import { test, expect, login, record } from "./fixtures";
import { screenshot } from "./audit";
import {
  drainCspViolations,
  installCspMonitor,
  resolveAdminFixtureIds,
  setAdminTheme,
  waitForAdminRoute,
} from "./admin-route-readiness";

const MOBILE_CORE_ROUTES = [
  "/",
  "/work-items",
  "/orders",
  "/reconciliation",
  "/notifications",
  "/sites",
  "/settings/accounts",
  "/settings/backup",
  "/settings/security",
  "/system",
  "/audit",
] as const;

test.describe("admin mobile 390x844 responsive layout & interactions", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("core routes render without horizontal overflow and keep bottom nav visible", async ({
    page,
    manifest,
  }, info) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    const ids = await resolveAdminFixtureIds(page, manifest);
    const accountRoute = `/settings/accounts/${encodeURIComponent(ids.accountId)}`;
    const detailRoutes = new Set<string>([accountRoute, manifest.details.orderPaid!]);
    const routes = [...MOBILE_CORE_ROUTES, accountRoute, manifest.details.orderPaid!];

    const screenshotNames: Record<string, string> = {
      "/": "mobile-overview-390",
      "/orders": "mobile-orders-390",
      "/reconciliation": "mobile-ledger-390",
      "/work-items": "mobile-work-items-390",
      [accountRoute]: "mobile-account-detail-390",
      "/system": "mobile-system-390",
      "/audit": "mobile-audit-390",
    };

    const axeRoutes = new Set(["/", "/orders", "/work-items", "/settings/backup"]);

    for (const route of routes) {
      await test.step(`390px ${route}`, async () => {
        await page.goto(manifest.origin + "/admin" + route);
        await waitForAdminRoute(page, route);
        if (detailRoutes.has(route)) {
          await expect(page.locator("[data-mobile-bottom-nav]")).toHaveCount(0);
          await expect(page.locator("[data-mobile-header-back]")).toBeVisible();
        } else {
          await expect(page.locator("[data-mobile-bottom-nav]")).toBeVisible();
        }
        await record(page, info, { route, viewport: "390x844" });

        const snapName = screenshotNames[route];
        if (snapName) {
          const path = info.outputPath(snapName + ".png");
          await page.screenshot({ path, fullPage: false });
          await info.attach(snapName, { path, contentType: "image/png" });
        }
        if (axeRoutes.has(route)) {
          const axeResult = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
            .analyze();
          expect(axeResult.violations, `WCAG 2.2 AA violations on mobile ${route}`).toEqual([]);
        }

        const csp = await drainCspViolations(page, route);
        expect(csp, `no CSP violations on ${route}`).toEqual([]);
      });
    }

    // Fullscreen display studio hides mobile bottom nav
    await test.step("display studio hides bottom nav", async () => {
      const studioRoute = `/sites/${ids.siteId}/settings/display`;
      await page.goto(manifest.origin + "/admin" + studioRoute);
      await waitForAdminRoute(page, studioRoute);
      await expect(page.locator("[data-mobile-bottom-nav]")).toHaveCount(0);
    });

    expect(errors).toEqual([]);
  });

  test("mobile card lists, bottom-sheet filter, bottom nav drawer, and WorkItems triage roundtrip", async ({
    page,
    manifest,
  }, info) => {
    test.setTimeout(180_000);
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "light");

    // 1. Orders mobile cards visible, desktop table hidden, bottom-sheet filter opens/closes
    await page.goto(manifest.origin + "/admin/orders");
    await waitForAdminRoute(page, "/orders");
    await expect(page.locator("[data-mobile-orders]")).toBeVisible();
    await expect(page.locator("table:visible")).toHaveCount(0);

    const filterTrigger = page.locator("[data-mobile-filter-trigger]");
    await expect(filterTrigger).toBeVisible();
    await filterTrigger.click();
    const filterDialog = page.getByRole("dialog");
    await expect(filterDialog).toBeVisible();
    await expect(filterDialog.getByText("筛选交易订单")).toBeVisible();
    // Filters inside mobile bottom drawer are inline chip groups with zero nested popover overlays.
    await expect(filterDialog.getByRole("button", { name: "有效期内" })).toBeVisible();
    await filterDialog.getByRole("button", { name: "有效期内" }).click();
    await expect(page.locator('[data-slot="popover-content"]:visible')).toHaveCount(0);
    await filterDialog.getByRole("button", { name: "全部收银台状态" }).click();
    await screenshot(page, info, "mobile-filter-sheet-390");
    await filterDialog.getByRole("button", { name: "查看结果" }).click();
    await expect(filterDialog).toBeHidden();

    // 2. Ledger mobile cards visible, desktop table hidden
    await page.goto(manifest.origin + "/admin/reconciliation");
    await waitForAdminRoute(page, "/reconciliation");
    await expect(page.locator("[data-mobile-ledger]")).toBeVisible();
    await expect(page.locator("table:visible")).toHaveCount(0);

    // 3. Notifications mobile cards visible, desktop table hidden
    await page.goto(manifest.origin + "/admin/notifications");
    await waitForAdminRoute(page, "/notifications");
    await expect(page.locator("[data-mobile-notifications]")).toBeVisible();
    await expect(page.locator("table:visible")).toHaveCount(0);

    // 4. WorkItems mobile queue -> click item -> back to queue roundtrip
    await page.goto(manifest.origin + "/admin/work-items");
    await waitForAdminRoute(page, "/work-items");
    const queue = page.locator("[data-work-items-queue]");
    await expect(queue).toBeVisible();
    await queue.locator("[data-work-item-key]").first().getByRole("button").click();
    const backBtn = page.getByRole("button", { name: "返回待办队列" });
    await expect(backBtn).toBeVisible();
    await record(page, info, { route: "/work-items#detail", viewport: "390x844" });
    await backBtn.click();
    await expect(queue).toBeVisible();

    // 5. Bottom nav "更多" opens sidebar drawer and primary tab navigates
    const moreBtn = page
      .locator("[data-mobile-bottom-nav]")
      .getByRole("button", { name: "展开全部导航菜单" });
    await moreBtn.click();
    const mobileSidebar = page.getByRole("dialog");
    await expect(mobileSidebar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(mobileSidebar).toBeHidden();
    await page
      .locator("[data-mobile-bottom-nav]")
      .getByRole("link", { name: "订单" })
      .click();
    await expect(page).toHaveURL(/\/admin\/orders$/);

    // 6. Real-motion regressions: StickyDirtyBar stays fixed in viewport, AlertDialog full-width,
    // CommandDialog keeps margins + close button, Settings active tab scrolls into view, conflict pill label.
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // 6a. CommandDialog opens as full-screen mobile search sheet with visible close button
    await page.locator('[data-slot="site-header"]').getByRole("button", { name: /搜索/ }).click();
    const cmdContent = page.locator('[data-slot="dialog-content"]').first();
    await expect(cmdContent).toBeVisible();
    const cmdBox = await cmdContent.boundingBox();
    expect(cmdBox?.x ?? 99).toBeLessThanOrEqual(1);
    expect(cmdBox?.width ?? 0).toBeGreaterThanOrEqual(388);
    await expect(cmdContent.locator('[data-slot="dialog-close"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cmdContent).toBeHidden();

    // 6b. StickyDirtyBar remains fixed in viewport on private route (no lingering route-stage transform)
    await page.goto(manifest.origin + "/admin/settings/collection-policy");
    await waitForAdminRoute(page, "/settings/collection-policy");
    const firstInput = page.locator("main input").first();
    const origVal = await firstInput.inputValue();
    await firstInput.fill(origVal === "30" ? "35" : "30");
    const dirtyBar = page.locator("[data-sticky-dirty-bar]");
    await expect(dirtyBar).toBeVisible();
    await page.waitForTimeout(300);
    const dirtyBox = await dirtyBar.boundingBox();
    expect(dirtyBox?.y ?? 9999).toBeGreaterThanOrEqual(0);
    expect((dirtyBox?.y ?? 9999) + (dirtyBox?.height ?? 0)).toBeLessThanOrEqual(844);
    await dirtyBar.getByRole("button", { name: "撤销" }).click();
    await expect(dirtyBar).toBeHidden();

    // 6c. Settings mobile nav scrolls off-screen active tab into view
    await page.goto(manifest.origin + "/admin/settings/display");
    await waitForAdminRoute(page, "/settings/display");
    const activeSettingsTab = page.locator('nav[aria-label="系统设置分类"] [aria-current="page"]');
    await expect(activeSettingsTab).toBeVisible();
    const tabBox = await activeSettingsTab.boundingBox();
    expect(tabBox?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((tabBox?.x ?? 999) + (tabBox?.width ?? 0)).toBeLessThanOrEqual(390);

    // 6d. AlertDialog mobile bottom sheet spans full 390px width (not clamped to 320px)
    const ids = await resolveAdminFixtureIds(page, manifest);
    await page.goto(manifest.origin + `/admin/settings/accounts/${encodeURIComponent(ids.accountId)}`);
    await waitForAdminRoute(page, `/settings/accounts/${ids.accountId}`);
    await page.getByRole("button", { name: /更换应用密钥/ }).click();
    const alertDialog = page.getByRole("alertdialog");
    await expect(alertDialog).toBeVisible();
    const alertBox = await alertDialog.boundingBox();
    expect(alertBox?.x ?? -1).toBeLessThanOrEqual(1);
    expect(alertBox?.width ?? 0).toBeGreaterThanOrEqual(388);
    await page.keyboard.press("Escape");
    await expect(alertDialog).toBeHidden();

    // 6e. Ledger conflict detail displays 待处理 (not 收款中), hides bottom nav, and shows header back button
    if (manifest.details.conflictDuplicateOpen) {
      await page.goto(manifest.origin + "/admin" + manifest.details.conflictDuplicateOpen);
      await waitForAdminRoute(page, manifest.details.conflictDuplicateOpen);
      await expect(page.locator("#main-content").getByText("待处理").first()).toBeVisible();
      await expect(page.locator("#main-content").getByText("收款中")).toHaveCount(0);
      await expect(page.locator("[data-mobile-bottom-nav]")).toHaveCount(0);
      await expect(page.locator("[data-mobile-header-back]")).toBeVisible();
    }

    await page.emulateMedia({ reducedMotion: "reduce" });

    expect(await drainCspViolations(page, "mobile-interactions")).toEqual([]);
  });
});

test.describe("admin mobile 320x568 ultra-narrow zero overflow", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

  test("core routes stay within 320px width", async ({ page, manifest }, info) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await installCspMonitor(page);
    await login(page, manifest);

    for (const route of MOBILE_CORE_ROUTES) {
      await test.step(`320px ${route}`, async () => {
        await page.goto(manifest.origin + "/admin" + route);
        await waitForAdminRoute(page, route);
        await expect(page.locator("[data-mobile-bottom-nav]")).toBeVisible();
        await record(page, info, { route, viewport: "320x568" });
        expect(await drainCspViolations(page, route)).toEqual([]);
      });
    }

    expect(errors).toEqual([]);
  });
});

test.describe("admin 700x844 breakpoint consistency", () => {
  test.use({ viewport: { width: 700, height: 844 }, hasTouch: true });

  test("StickyDirtyBar clears MobileBottomNav cleanly between 640px and 767px", async ({
    page,
    manifest,
  }) => {
    await login(page, manifest);
    await page.goto(manifest.origin + "/admin/settings/collection-policy");
    await waitForAdminRoute(page, "/settings/collection-policy");

    const bottomNav = page.locator("[data-mobile-bottom-nav]");
    await expect(bottomNav).toBeVisible();
    const firstInput = page.locator("main input").first();
    const origVal = await firstInput.inputValue();
    await firstInput.fill(origVal === "30" ? "35" : "30");

    const dirtyBar = page.locator("[data-sticky-dirty-bar]");
    await expect(dirtyBar).toBeVisible();
    const navBox = await bottomNav.boundingBox();
    const dirtyBox = await dirtyBar.boundingBox();
    expect(navBox).not.toBeNull();
    expect(dirtyBox).not.toBeNull();
    expect(dirtyBox!.y + dirtyBox!.height).toBeLessThanOrEqual(navBox!.y + 2);

    await dirtyBar.getByRole("button", { name: "撤销" }).click();
    await expect(dirtyBar).toBeHidden();
  });
});
