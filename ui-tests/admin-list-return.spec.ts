import { test, expect, login } from "./fixtures";
import {
  resolveAdminFixtureIds,
  waitForAdminRoute,
} from "./admin-route-readiness";

const VIEWPORTS = [
  { name: "desktop-1440", viewport: { width: 1440, height: 900 }, hasTouch: false, mobile: false },
  { name: "mobile-390", viewport: { width: 390, height: 844 }, hasTouch: true, mobile: true },
] as const;

for (const profile of VIEWPORTS) {
  test.describe(`list -> detail -> return restoration (${profile.name})`, () => {
    test.use({ viewport: profile.viewport, hasTouch: profile.hasTouch });

    test("Orders preserves scroll, starts detail at top, flashes then settles highlight, and clears without ping-pong", async ({
      page,
      manifest,
    }) => {
      test.setTimeout(120_000);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await login(page, manifest);
      await page.goto(manifest.origin + "/admin/orders");
      await waitForAdminRoute(page, "/orders");

      const rowSelector = profile.mobile
        ? "[data-mobile-orders] [data-record-id]"
        : "table tbody tr[data-record-id]";
      const rows = page.locator(rowSelector);
      const count = await rows.count();
      expect(count).toBeGreaterThanOrEqual(5);

      const targetIndex = Math.min(6, count - 1);
      const targetRow = rows.nth(targetIndex);
      const targetId = await targetRow.getAttribute("data-record-id");
      expect(targetId).toBeTruthy();

      // Scroll down the list before entering the detail page.
      await page.evaluate(() => window.scrollTo(0, 720));
      await page.waitForTimeout(100);
      const beforeScrollY = await page.evaluate(() => window.scrollY);
      expect(beforeScrollY).toBeGreaterThan(200);

      await targetRow.scrollIntoViewIfNeeded();
      const clickScrollY = await page.evaluate(() => window.scrollY);

      if (profile.mobile) {
        await targetRow.click();
      } else {
        await targetRow.locator("a").first().click();
      }

      await expect(page).toHaveURL(new RegExp(`/admin/orders/${encodeURIComponent(targetId!)}`));
      await waitForAdminRoute(page, `/orders/${targetId!}`);
      const detailScrollY = await page.evaluate(() => window.scrollY);
      expect(detailScrollY).toBeLessThanOrEqual(4);

      // In-page back uses real history pop without ping-pong.
      if (profile.mobile) {
        await page.locator("[data-mobile-header-back]").click();
      } else {
        await page.locator("#main-content").getByRole("link", { name: /返回/ }).first().click();
      }

      await expect(page).toHaveURL(/\/admin\/orders$/);
      await waitForAdminRoute(page, "/orders");

      const restoredRow = page.locator(`${rowSelector}[data-record-id="${targetId!}"]`);
      await expect(restoredRow).toBeVisible();
      await expect(restoredRow).toHaveAttribute("data-return-state", /flash|recent/);

      const afterBackScrollY = await page.evaluate(() => window.scrollY);
      expect(Math.abs(afterBackScrollY - clickScrollY)).toBeLessThanOrEqual(420);
      if (clickScrollY > 150) {
        expect(afterBackScrollY).toBeGreaterThan(80);
      }

      // Flash transitions to persistent soft resting stripe ("recent").
      await expect(restoredRow).toHaveAttribute("data-return-state", "recent", { timeout: 5_000 });

      // Clicking a different row & coming back via browser Back highlights the new row cleanly.
      const altIndex = targetIndex > 0 ? targetIndex - 1 : targetIndex + 1;
      const altRow = rows.nth(altIndex);
      const altId = await altRow.getAttribute("data-record-id");
      expect(altId).toBeTruthy();
      expect(altId).not.toBe(targetId);

      if (profile.mobile) {
        await altRow.click();
      } else {
        await altRow.locator("a").first().click();
      }
      await expect(page).toHaveURL(new RegExp(`/admin/orders/${encodeURIComponent(altId!)}`));
      await page.goBack();
      await expect(page).toHaveURL(/\/admin\/orders$/);
      await waitForAdminRoute(page, "/orders");

      const restoredAlt = page.locator(`${rowSelector}[data-record-id="${altId!}"]`);
      await expect(restoredAlt).toHaveAttribute("data-return-state", /flash|recent/);
      await expect(restoredRow).not.toHaveAttribute("data-return-state", /flash|recent/);

      // Refresh clears the resting stripe.
      if (profile.mobile) {
        await page.locator('[data-slot="site-header"]').getByRole("button", { name: "刷新" }).click();
      } else {
        await page.locator("#main-content").getByRole("button", { name: "刷新" }).click();
      }
      await expect(restoredAlt).not.toHaveAttribute("data-return-state", /flash|recent/);
    });

    test("Sites preserves local tab & keyword, deep-link back stays inside /admin, Display Studio returns to section", async ({
      page,
      manifest,
    }) => {
      test.setTimeout(120_000);
      await login(page, manifest);
      const ids = await resolveAdminFixtureIds(page, manifest);

      // 1. Sites local state (statusTab + keyword) survives drill-down into site workspace -> back
      await page.goto(manifest.origin + "/admin/sites");
      await waitForAdminRoute(page, "/sites");
      await page.getByRole("tab", { name: "接单中" }).click();
      const searchBox = page.getByRole("textbox", { name: "筛选站点名或 Client ID" });
      await searchBox.fill(ids.siteId.slice(0, 4));
      const siteCard = page.locator(`[data-record-id="${ids.siteId}"]`).first();
      await expect(siteCard).toBeVisible();
      await siteCard.getByRole("link").first().click();
      await expect(page).toHaveURL(new RegExp(`/admin/sites/${encodeURIComponent(ids.siteId)}`));
      await page.goBack();
      await expect(page).toHaveURL(/\/admin\/sites$/);
      await waitForAdminRoute(page, "/sites");
      await expect(page.getByRole("tab", { name: "接单中" })).toHaveAttribute("aria-selected", "true");
      await expect(searchBox).toHaveValue(ids.siteId.slice(0, 4));
      await expect(page.locator(`[data-record-id="${ids.siteId}"]`).first()).toHaveAttribute(
        "data-return-state",
        /flash|recent/,
      );

      // 2. Display Studio returns to the exact site settings section we came from (/settings/orders)
      await page.goto(manifest.origin + `/admin/sites/${encodeURIComponent(ids.siteId)}/settings/orders`);
      await waitForAdminRoute(page, `/sites/${ids.siteId}/settings/orders`);
      if (profile.mobile) {
        await page.locator('[data-slot="site-header"]').getByRole("button", { name: "本站更多操作" }).click();
        await page.getByRole("menuitem", { name: /收银台设计室/ }).click();
      } else {
        await page.getByRole("link", { name: /收银台设计室/ }).first().click();
      }
      await expect(page).toHaveURL(new RegExp(`/admin/sites/${encodeURIComponent(ids.siteId)}/settings/display`));
      const studioBack = page.locator("[data-checkout-studio-topbar]").getByRole("link", { name: /返回/ });
      await studioBack.click();
      await expect(page).toHaveURL(new RegExp(`/admin/sites/${encodeURIComponent(ids.siteId)}/settings/orders`));

      // 3. Deep-link entry back button stays inside /admin (never navigates to about:blank)
      const freshContext = await page.context().browser()!.newContext({
        viewport: profile.viewport,
        hasTouch: profile.hasTouch,
        storageState: await page.context().storageState(),
      });
      const freshPage = await freshContext.newPage();
      try {
        await freshPage.goto(manifest.origin + "/admin" + manifest.details.orderPaid!);
        await waitForAdminRoute(freshPage, manifest.details.orderPaid!);
        if (profile.mobile) {
          await freshPage.locator("[data-mobile-header-back]").click();
        } else {
          await freshPage.locator("#main-content").getByRole("link", { name: /返回/ }).first().click();
        }
        await expect(freshPage).toHaveURL(/\/admin\/orders$/);
      } finally {
        await freshContext.close();
      }
    });

    test("WorkItems and Audit restore selection and highlight on return", async ({
      page,
      manifest,
    }) => {
      test.setTimeout(120_000);
      await login(page, manifest);

      // WorkItems roundtrip
      await page.goto(manifest.origin + "/admin/work-items");
      await waitForAdminRoute(page, "/work-items");
      const queue = page.locator("[data-work-items-queue]");
      await expect(queue).toBeVisible();
      const firstItem = queue.locator("[data-work-item-key]").first();
      const itemKey = await firstItem.getAttribute("data-work-item-key");
      if (itemKey) {
        await firstItem.getByRole("button").click();
        if (profile.mobile) {
          const backBtn = page.getByRole("button", { name: "返回待办队列" });
          await expect(backBtn).toBeVisible();
          await backBtn.click();
          await expect(queue).toBeVisible();
          await expect(queue.locator(`[data-record-id="${itemKey}"]`)).toHaveAttribute(
            "data-return-state",
            /flash|recent/,
          );
        } else {
          await expect(page).toHaveURL(new RegExp(`selected=${encodeURIComponent(itemKey)}`));
        }
      }

      // Audit expanded row survives drill-down -> back
      await page.goto(manifest.origin + "/admin/audit");
      await waitForAdminRoute(page, "/audit");
      const firstAuditRow = page.locator("[data-record-id]").first();
      const auditId = await firstAuditRow.getAttribute("data-record-id");
      if (auditId) {
        if (profile.mobile) {
          await firstAuditRow.click();
        } else {
          await firstAuditRow.getByRole("button").first().click();
        }
        const detailLink = page.getByRole("link", { name: /独立审计单据页/ }).first();
        await expect(detailLink).toBeVisible();
        await detailLink.click();
        await expect(page).toHaveURL(/\/admin\/audit\/(core|activity)\//);
        await page.goBack();
        await expect(page).toHaveURL(/\/admin\/audit/);
        await waitForAdminRoute(page, "/audit");
        await expect(page.locator(`[data-record-id="${auditId}"]`).first()).toHaveAttribute(
          "data-return-state",
          /flash|recent/,
        );
        await expect(page.getByRole("link", { name: /独立审计单据页/ }).first()).toBeVisible();
      }
    });
  });
}
