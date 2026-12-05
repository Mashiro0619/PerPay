import AxeBuilder from "@axe-core/playwright";
import { test, expect, login } from "./fixtures";
import {
  drainCspViolations,
  installCspMonitor,
  resolveAdminFixtureIds,
  setAdminTheme,
  waitForAdminRoute,
} from "./admin-route-readiness";

test.describe("admin core interactive flows", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Ctrl+K command menu jumps straight to /settings/backup/edit", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await waitForAdminRoute(page, "/");

    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "全局速查与命令面板" });
    await expect(dialog).toBeVisible();
    await dialog
      .getByPlaceholder("输入单号、流水号、商户网站或功能名称…")
      .fill("编辑自动备份策略");
    await dialog.getByRole("option", { name: "编辑自动备份策略", exact: true }).click();

    await expect(page).toHaveURL(/\/admin\/settings\/backup\/edit$/);
    await waitForAdminRoute(page, "/settings/backup/edit");
    expect(await drainCspViolations(page, "command-menu")).toEqual([]);
  });

  test("4 dedicated settings sub-routes and legacy redirects resolve directly without overlays", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    const ids = await resolveAdminFixtureIds(page, manifest);

    const directRoutes = [
      "/settings/backup/edit",
      "/settings/security/password",
      "/settings/security/access",
      `/settings/security/sessions/${encodeURIComponent(ids.sessionId)}`,
    ];

    for (const route of directRoutes) {
      await page.goto(manifest.origin + "/admin" + route);
      await waitForAdminRoute(page, route);
      expect(new URL(page.url()).pathname).toBe("/admin" + route);
      expect(new URL(page.url()).searchParams.get("overlay")).toBeNull();
    }

    // Legacy /ledger -> /reconciliation
    await page.goto(manifest.origin + "/admin/ledger");
    await waitForAdminRoute(page, "/reconciliation");
    expect(new URL(page.url()).pathname).toBe("/admin/reconciliation");

    // Legacy /reconciliation/ledger/:id -> /reconciliation/transactions/:id
    const legacyLedgerRoute = manifest.routes.find((route) =>
      route.startsWith("/reconciliation/ledger/"),
    );
    expect(legacyLedgerRoute).toBeDefined();
    const entryId = legacyLedgerRoute!.split("/").at(-1)!;
    await page.goto(manifest.origin + "/admin" + legacyLedgerRoute);
    await waitForAdminRoute(page, `/reconciliation/transactions/${entryId}`);
    expect(new URL(page.url()).pathname).toBe(
      `/admin/reconciliation/transactions/${entryId}`,
    );

    expect(await drainCspViolations(page, "settings-sub-routes")).toEqual([]);
  });

  test("Orders connected filter pill clears in one click and whole-row click opens detail", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await page.goto(manifest.origin + "/admin/orders");
    await waitForAdminRoute(page, "/orders");

    // Apply checkout facet filter ("收银台")
    await page.getByRole("button", { name: /^收银台/ }).click();
    const firstNonEmptyOption = page
      .locator('[role="dialog"], [data-slot="popover-content"]')
      .getByRole("option")
      .nth(1);
    await firstNonEmptyOption.click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("checkout"))
      .not.toBeNull();

    // Clear with connected one-click × button
    await page.getByRole("button", { name: "清除收银台筛选" }).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("checkout"))
      .toBeNull();

    await waitForAdminRoute(page, "/orders");

    // Whole-row click on a non-link table cell opens order detail
    const firstRow = page.locator("tbody tr").first();
    await expect(firstRow).toBeVisible();
    await firstRow.locator("td").nth(1).click();
    await expect(page).toHaveURL(/\/admin\/orders\/[^/]+$/);
    await waitForAdminRoute(page, new URL(page.url()).pathname.replace(/^\/admin/, ""));

    expect(await drainCspViolations(page, "orders-flow")).toEqual([]);
  });

  test("WorkItems J/K keyboard stepping and triage footer navigate queue", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await page.goto(manifest.origin + "/admin/work-items");
    await waitForAdminRoute(page, "/work-items");

    const rows = page
      .locator("[data-work-items-queue] [data-work-item-key]");
    const count = await rows.count();
    expect(count).toBeGreaterThanOrEqual(2);

    await expect(rows.nth(0)).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("j");
    await expect(rows.nth(1)).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("k");
    await expect(rows.nth(0)).toHaveAttribute("data-selected", "true");

    const nextBtn = page.getByRole("button", { name: "下一条", exact: true });
    const prevBtn = page.getByRole("button", { name: "上一条", exact: true });
    await nextBtn.click();
    await expect(rows.nth(1)).toHaveAttribute("data-selected", "true");
    await prevBtn.click();
    await expect(rows.nth(0)).toHaveAttribute("data-selected", "true");

    expect(await drainCspViolations(page, "work-items-jk")).toEqual([]);
  });

  test("Audit log inline row expands and collapses cleanly", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await page.goto(manifest.origin + "/admin/audit");
    await waitForAdminRoute(page, "/audit");

    const expandBtn = page
      .getByRole("button", { name: "展开日志详情" })
      .first();
    await expect(expandBtn).toBeVisible();
    await expandBtn.click();

    const collapseBtn = page
      .getByRole("button", { name: "收起日志详情" })
      .first();
    await expect(collapseBtn).toBeVisible();
    await expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    await collapseBtn.click();
    await expect(page.getByRole("button", { name: "收起日志详情" })).toHaveCount(0);

    expect(await drainCspViolations(page, "audit-expand")).toEqual([]);
  });

  test("Collection policy StickyDirtyBar supports undo reset and Ctrl+S save", async ({
    page,
    manifest,
  }) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await page.goto(manifest.origin + "/admin/settings/collection-policy");
    await waitForAdminRoute(page, "/settings/collection-policy");

    const input = page.locator('#main-content input[name="maximum_success_age_seconds"]');
    await expect(input).toBeVisible();
    const originalValue = await input.inputValue();
    const minVal = Number((await input.getAttribute("min")) ?? "1");
    const maxVal = Number((await input.getAttribute("max")) ?? "3600");
    const stepVal = Number((await input.getAttribute("step")) ?? "1") || 1;
    const currentNum = Number(originalValue);
    const nextNum =
      currentNum + stepVal <= maxVal
        ? currentNum + stepVal
        : Math.max(minVal, currentNum - stepVal);
    const updatedValue = String(nextNum);
    expect(updatedValue).not.toBe(originalValue);

    const dirtyBar = page.locator("[data-sticky-dirty-bar]");
    await expect(dirtyBar).toHaveCount(0);

    // Edit -> sticky dirty bar appears + root data-dirty-bar synced
    await input.fill(updatedValue);
    await expect(dirtyBar).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.dirtyBar))
      .toBe("true");

    // Undo resets input value and hides bar
    await dirtyBar.getByRole("button", { name: "撤销" }).click();
    await expect(dirtyBar).toHaveCount(0);
    await expect(input).toHaveValue(originalValue);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.dirtyBar))
      .toBeUndefined();

    // Re-edit to the exact same value after reset (regression guard for React 19
    // uncontrolled input value tracking), then verify Ctrl+S dispatches submit
    // and retains unsaved state when the read-only preview fixture rejects writes.
    await input.fill(updatedValue);
    await expect(dirtyBar).toBeVisible();
    await page.keyboard.press("Control+s");
    await expect(
      page.locator("#main-content").getByRole("alert").filter({ hasText: "当前操作不可用。" }),
    ).toBeVisible();
    await expect(dirtyBar).toBeVisible();
    await expect(input).toHaveValue(updatedValue);

    // Undo cleanly clears the bar and restores original value
    await dirtyBar.getByRole("button", { name: "撤销" }).click();
    await expect(dirtyBar).toHaveCount(0);
    await expect(input).toHaveValue(originalValue);

    expect(await drainCspViolations(page, "sticky-dirty-bar")).toEqual([]);
  });

  test("WorkspaceSwitcher displays clean monochrome brand, compact site list, pinned footer, and switches scopes", async ({
    page,
    manifest,
  }, info) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");
    await page.goto(manifest.origin + "/admin/system");
    await waitForAdminRoute(page, "/system");

    const trigger = page.getByRole("button", { name: /当前空间：全局控制台/ });
    await trigger.click();

    const popover = page.locator('[data-slot="popover-content"]');
    await expect(popover).toBeVisible();
    await expect(popover.getByText(/商户网站 · \d+/)).toBeVisible();
    await expect(popover.getByRole("button", { name: "新建网站" })).toBeVisible();
    await expect(popover.getByRole("button", { name: "全部网站" })).toBeVisible();

    const axeDark = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeDark.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("workspace-switcher-dark.png"),
      clip: { x: 0, y: 0, width: 640, height: 640 },
    });

    // Switch to a merchant site workspace via switcher
    const firstSite = popover
      .locator('[data-slot="command-item"][data-checked="false"]')
      .first();
    await firstSite.click();
    await expect(page).toHaveURL(/\/admin\/sites\/[^/]+$/);
    await waitForAdminRoute(page, new URL(page.url()).pathname.replace(/^\/admin/, ""));

    // Open in light mode scoped to site workspace
    await setAdminTheme(page, "light");
    const scopedTrigger = page.getByRole("button", { name: /当前空间：/ });
    await scopedTrigger.click();
    await expect(popover).toBeVisible();
    await page.screenshot({
      path: info.outputPath("workspace-switcher-light-scoped.png"),
      clip: { x: 0, y: 0, width: 640, height: 640 },
    });

    const axeLight = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeLight.violations).toEqual([]);

    // Return to global console
    await popover.getByRole("option", { name: /全局控制台/ }).click();
    await expect(page).toHaveURL(/\/admin\/$/);
    expect(await drainCspViolations(page, "workspace-switcher")).toEqual([]);
  });

  test("OrderDetail handles long product names and long notes cleanly in dark, light, and paid states", async ({
    page,
    manifest,
  }, info) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    // 1. Long product name + long note pending order (matches wide screenshot scenario)
    const longOrder = manifest.details.orderLong!;
    await page.goto(manifest.origin + "/admin" + longOrder);
    await waitForAdminRoute(page, longOrder);

    // Amount H1 and StatusPill remain vertically aligned on the same row
    const h1Box = await page.locator("#main-content h1").boundingBox();
    const pillBox = await page
      .locator("#main-content header")
      .getByText(/待买家付款|已确认收款|已关闭|超时未付|人工核对中/)
      .first()
      .boundingBox();
    expect(h1Box).not.toBeNull();
    expect(pillBox).not.toBeNull();
    expect(Math.abs(h1Box!.y + h1Box!.height / 2 - (pillBox!.y + pillBox!.height / 2))).toBeLessThan(12);

    // Note is rendered in the left main column, not crammed in the right aside rail
    await expect(page.locator("#main-content aside").getByText("订单备注")).toHaveCount(0);
    await expect(page.getByText("订单备注与说明")).toBeVisible();

    // Unpaid orders hide webhook delivery section & stage 3 until payment is confirmed
    await expect(page.getByRole("heading", { name: "回调投递" })).toHaveCount(0);
    await expect(page.getByText("3. 网站回调")).toHaveCount(0);

    const axeDark = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeDark.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("order-detail-long-dark.png"),
      fullPage: true,
    });

    // Expand long note toggle if present
    const expandBtn = page.getByRole("button", { name: /展开完整备注/ });
    if ((await expandBtn.count()) > 0) {
      await expandBtn.click();
      await expect(page.getByRole("button", { name: "收起备注" })).toBeVisible();
    }

    // 2. Light mode check on long order
    await setAdminTheme(page, "light");
    await page.evaluate(() => window.scrollTo(0, 0));
    const axeLight = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeLight.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("order-detail-long-light.png"),
      fullPage: true,
    });

    // 3. Paid order with match card & timeline duration delta
    await setAdminTheme(page, "dark");
    const paidOrder = manifest.details.orderPaid!;
    await page.goto(manifest.origin + "/admin" + paidOrder);
    await waitForAdminRoute(page, paidOrder);
    await expect(page.getByRole("heading", { name: "回调投递" })).toBeVisible();
    await expect(page.locator("#main-content aside").getByText("收银台状态")).toHaveCount(0);
    await expect(page.locator("#main-content aside").getByText("确认时间")).toBeVisible();
    await page.screenshot({
      path: info.outputPath("order-detail-paid-dark.png"),
      fullPage: true,
    });

    const axePaid = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axePaid.violations).toEqual([]);

    // 4. Open technical JSON snapshot sheet from inspector footer
    await page.getByRole("button", { name: "查看 JSON 快照" }).click();
    const jsonDialog = page.getByRole("dialog", { name: "订单技术快照" });
    await expect(jsonDialog).toBeVisible();
    await expect(jsonDialog.getByRole("button", { name: "复制完整 JSON" })).toBeVisible();
    const axeJson = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeJson.violations).toEqual([]);
    await page.getByRole("button", { name: "关闭技术快照" }).click();
    await expect(jsonDialog).toHaveCount(0);

    // 5. Expired order (compact above-the-fold layout check)
    const expiredOrder = manifest.details.orderExpired!;
    await page.goto(manifest.origin + "/admin" + expiredOrder);
    await waitForAdminRoute(page, expiredOrder);
    await expect(page.getByRole("heading", { name: "回调投递" })).toHaveCount(0);
    await expect(page.getByText("3. 网站回调")).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("order-detail-expired-dark.png"),
      fullPage: true,
    });
    const axeExpired = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeExpired.violations).toEqual([]);

    // 6. Disputed order (alert banner + exception / reversed matches)
    const disputedOrder = manifest.details.orderDisputed!;
    await page.goto(manifest.origin + "/admin" + disputedOrder);
    await waitForAdminRoute(page, disputedOrder);
    await expect(page.getByRole("heading", { name: "回调投递" })).toBeVisible();
    await expect(page.locator("#main-content aside").getByText(/争议核对中/)).toBeVisible();
    await expect(page.locator("#main-content aside").getByText("收银台状态")).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("order-detail-disputed-dark.png"),
      fullPage: true,
    });
    const axeDisputed = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeDisputed.violations).toEqual([]);

    expect(await drainCspViolations(page, "order-detail")).toEqual([]);
  });

  test("Manual settlement dialog walks cleanly through candidate selection, side-by-side diff, quick reasons, and back navigation", async ({
    page,
    manifest,
  }, info) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    await page.goto(manifest.origin + "/admin" + manifest.details.orderLong!);
    await waitForAdminRoute(page, manifest.details.orderLong!);

    await page.getByRole("button", { name: "人工关联收款" }).click();
    const dialog = page.getByRole("dialog", { name: "人工关联收款" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("当前待关联订单")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "智能推荐" })).toBeVisible();

    // Wait for initial recommended query to settle
    await expect(dialog.locator('[data-slot="skeleton"]:visible')).toHaveCount(0);

    // Switch to all associable ledger entries so candidate cards are shown
    const allToggle = dialog.getByRole("button", { name: "全部可关联", exact: true });
    await allToggle.click();
    await expect(dialog.locator('[data-slot="skeleton"]:visible')).toHaveCount(0);
    const candidates = dialog.locator("[data-manual-candidate-list] > button");
    await expect(candidates.first()).toBeVisible();

    const axeStep1 = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeStep1.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("manual-settlement-step1-dark.png"),
      fullPage: false,
    });

    // Pick first ledger entry -> Step 2 side-by-side diff view
    await candidates.first().click();
    await expect(dialog.locator('[data-slot="skeleton"]:visible')).toHaveCount(0);
    await expect(dialog.getByLabel("业务订单信息")).toBeVisible();
    await expect(dialog.getByLabel("支付宝流水信息")).toBeVisible();

    // Quick reason chip fills textarea
    await dialog.getByRole("button", { name: "超时迟付人工补录确认" }).click();
    await expect(dialog.locator("#financial-reason")).toHaveValue("超时迟付人工补录确认");

    const axeStep2Dark = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeStep2Dark.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("manual-settlement-step2-dark.png"),
      fullPage: false,
    });

    // Light mode verification on Step 2
    await setAdminTheme(page, "light");
    const axeStep2Light = await new AxeBuilder({ page })
      .include('[role="dialog"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeStep2Light.violations).toEqual([]);

    await page.screenshot({
      path: info.outputPath("manual-settlement-step2-light.png"),
      fullPage: false,
    });

    // Back returns to Step 1
    await dialog.getByRole("button", { name: "返回重选" }).click();
    await expect(dialog.getByRole("button", { name: "智能推荐" })).toBeVisible();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();

    expect(await drainCspViolations(page, "manual-settlement")).toEqual([]);
  });

  test("UX remediation regressions: Orders tabs, Ledger defaults, disabled notifications, account creation CTA, System checks, and WorkItems selection", async ({
    page,
    manifest,
  }, info) => {
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    // 1. Orders: EXPIRED and CLOSED tabs exclude paid/disputed orders
    await page.goto(manifest.origin + "/admin/orders");
    await waitForAdminRoute(page, "/orders");
    await page.getByRole("tab", { name: "超时未付" }).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("payment"))
      .toBe("UNPAID");
    await expect
      .poll(() => new URL(page.url()).searchParams.get("checkout"))
      .toBe("EXPIRED");
    await waitForAdminRoute(page, "/orders");
    await expect(page.locator("tbody").getByText("已确认收款")).toHaveCount(0);
    await expect(page.locator("tbody").getByText("人工核对中")).toHaveCount(0);

    await page.getByRole("tab", { name: "已关闭" }).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("payment"))
      .toBe("UNPAID");
    await expect
      .poll(() => new URL(page.url()).searchParams.get("checkout"))
      .toBe("CLOSED");
    await waitForAdminRoute(page, "/orders");
    await expect(page.locator("tbody").getByText("已确认收款")).toHaveCount(0);
    await expect(page.locator("tbody").getByText("人工核对中")).toHaveCount(0);

    // 2. Ledger: explicit default tab 全部收入, no Reset button, DEBIT shows 无需关联
    await page.goto(manifest.origin + "/admin/reconciliation");
    await waitForAdminRoute(page, "/reconciliation");
    const tabsIndicator = page.locator('[data-slot="tabs-indicator"]').first();
    await expect(tabsIndicator).toBeVisible();
    const initialIndicatorBox = await tabsIndicator.boundingBox();
    expect(initialIndicatorBox?.width ?? 0).toBeGreaterThan(20);
    await expect(page.getByRole("tab", { name: "全部收入" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("button", { name: "重置" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "刷新列表" })).toBeVisible();
    await page.screenshot({
      path: info.outputPath("ledger-default-dark.png"),
      fullPage: false,
    });
    const axeLedger = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeLedger.violations).toEqual([]);

    await page.getByRole("tab", { name: /支出/ }).click();
    await waitForAdminRoute(page, "/reconciliation");
    await expect
      .poll(async () => (await tabsIndicator.boundingBox())?.x ?? 0)
      .toBeGreaterThan((initialIndicatorBox?.x ?? 0) + 40);
    await expect(page.locator("tbody").getByText("未分配")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "重置" })).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("ledger-debit-dark.png"),
      fullPage: false,
    });

    // 3. AlipayAccounts: blank /settings/accounts/new shows 创建账号 (not 保存并测试连接)
    await page.goto(manifest.origin + "/admin/settings/accounts/new");
    await waitForAdminRoute(page, "/settings/accounts/new");
    await expect(
      page.getByRole("button", { name: /^创建账号$/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "保存并测试连接" }),
    ).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("account-new-dark.png"),
      fullPage: false,
    });
    const axeAccountNew = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeAccountNew.violations).toEqual([]);

    // 4. Site with notifications disabled hides 通知域名 and displays 已关 + info banner
    const sitesRes = await page.request.get(manifest.origin + "/api/admin/v1/sites");
    if (sitesRes.ok()) {
      const payload = (await sitesRes.json()) as {
        data?: Array<{
          client_id: string;
          configuration?: { notifications_enabled?: boolean };
        }>;
      };
      const noNotifySite = payload.data?.find(
        (site) => site.configuration?.notifications_enabled === false,
      );
      if (noNotifySite) {
        const integrationRoute = `/sites/${encodeURIComponent(noNotifySite.client_id)}/settings/integration`;
        await page.goto(manifest.origin + "/admin" + integrationRoute);
        await waitForAdminRoute(page, integrationRoute);
        await expect(page.getByLabel("通知域名")).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath("site-no-notify-dark.png"),
          fullPage: false,
        });

        const notifyRoute = `/sites/${encodeURIComponent(noNotifySite.client_id)}/notifications`;
        await page.goto(manifest.origin + "/admin" + notifyRoute);
        await waitForAdminRoute(page, notifyRoute);
        await expect(page.getByText("本站当前已关闭异步回调通知")).toBeVisible();
      }
    }

    // 5. System page enabled-only health count + screenshot
    await page.goto(manifest.origin + "/admin/system");
    await waitForAdminRoute(page, "/system");
    await page.screenshot({
      path: info.outputPath("system-status-dark.png"),
      fullPage: true,
    });
    const axeSystem = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axeSystem.violations).toEqual([]);

    // 6. WorkItems: ?selected= allows switching to another row without snapping back
    await page.goto(manifest.origin + "/admin/work-items");
    await waitForAdminRoute(page, "/work-items");
    const firstKey = await page
      .locator("[data-work-items-queue] [data-work-item-key]")
      .first()
      .getAttribute("data-work-item-key");
    if (firstKey) {
      await page.goto(
        `${manifest.origin}/admin/work-items?selected=${encodeURIComponent(firstKey)}`,
      );
      await waitForAdminRoute(page, "/work-items");
      const queueRows = page.locator("[data-work-items-queue] [data-work-item-key]");
      if ((await queueRows.count()) >= 2) {
        const secondKey = await queueRows.nth(1).getAttribute("data-work-item-key");
        await queueRows.nth(1).click();
        await expect(queueRows.nth(1)).toHaveAttribute("data-selected", "true");
        await expect
          .poll(() => new URL(page.url()).searchParams.get("selected"))
          .toBe(secondKey);
      }
    }

    // Check DEAD_LETTER redeliver dialog on WorkItems notification tab
    await page.getByRole("tab", { name: /通知失败/ }).click();
    await waitForAdminRoute(page, "/work-items");
    const notifQueueRows = page.locator("[data-work-items-queue] [data-work-item-key]");
    const notifCount = Math.min(await notifQueueRows.count(), 10);
    let openedRedeliver = false;
    for (let i = 0; i < notifCount; i += 1) {
      await notifQueueRows.nth(i).click();
      await expect(page.locator('#main-content [data-slot="skeleton"]:visible')).toHaveCount(0);
      const resendBtn = page.getByRole("button", { name: "重新发送通知" });
      if ((await resendBtn.count()) > 0 && (await resendBtn.first().isVisible())) {
        await resendBtn.first().click();
        await expect(page.getByRole("dialog", { name: "重新发送通知" })).toBeVisible();
        await page.getByRole("button", { name: "取消" }).click();
        openedRedeliver = true;
        break;
      }
    }
    expect(openedRedeliver).toBe(true);

    // 7. LedgerDetail: inline IDs are click-text-to-copy with a subtle decorative copy icon
    const ledgerRoute = manifest.routes.find((r) =>
      /^\/reconciliation\/transactions\/[^/]+$/.test(r),
    ) ?? manifest.routes.find((r) => /^\/ledger\/[^/]+$/.test(r));
    if (ledgerRoute) {
      await page.goto(manifest.origin + "/admin" + ledgerRoute);
      await waitForAdminRoute(page, new URL(page.url()).pathname.replace(/^\/admin/, ""));
      const copyTexts = page.locator("#main-content [data-copy-text]");
      expect(await copyTexts.count()).toBeGreaterThanOrEqual(2);
      expect(await copyTexts.first().locator('svg[aria-hidden="true"]').count()).toBe(1);
      const truncatedShortIds = await copyTexts.evaluateAll((buttons) =>
        buttons
          .map((btn) => {
            const span = btn.querySelector("span");
            if (!span) return null;
            const text = (span.textContent ?? "").trim();
            if (!text || text.length > 26) return null;
            const truncated = span.scrollWidth > span.clientWidth + 1;
            return truncated ? `${text} (${span.scrollWidth}>${span.clientWidth})` : null;
          })
          .filter(Boolean),
      );
      expect(truncatedShortIds).toEqual([]);
      await copyTexts.first().hover();
      await expect(page.locator('[data-slot="tooltip-content"]').first()).toBeVisible();
      await page.screenshot({
        path: info.outputPath("ledger-detail-copyable-dark.png"),
        fullPage: false,
      });
      const axeLedgerDetail = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(axeLedgerDetail.violations).toEqual([]);
    }

    // 8. Capture NotificationDetail screenshot if available in manifest
    const notifRoute = manifest.routes.find((r) => /^\/notifications\/[^/]+$/.test(r));
    if (notifRoute) {
      await page.goto(manifest.origin + "/admin" + notifRoute);
      await waitForAdminRoute(page, notifRoute);
      const notifAlert = page.locator('#main-content [data-slot="alert"]').first();
      if ((await notifAlert.count()) > 0 && (await notifAlert.isVisible())) {
        const alertBox = await notifAlert.boundingBox();
        const cardBox = await page.locator('#main-content [data-slot="card"]').first().boundingBox();
        if (alertBox && cardBox) {
          expect(alertBox.width).toBeLessThanOrEqual(cardBox.width + 2);
        }
      }
      await page.screenshot({
        path: info.outputPath("notification-detail-dark.png"),
        fullPage: false,
      });
      const axeNotif = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(axeNotif.violations).toEqual([]);
    }

    // 9. Motion regression checks: transition duration active, Select animated, reduced-motion respected
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.keyboard.press("Control+k");
    const cmdDialog = page.locator('[data-slot="dialog-content"]').first();
    await expect(cmdDialog).toBeVisible();
    const dialogMotion = await cmdDialog.evaluate((el) => {
      const style = getComputedStyle(el);
      const raw = style.transitionDuration.split(",")[0]?.trim() ?? "0s";
      return {
        ms: raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000,
        prop: style.transitionProperty,
      };
    });
    expect(dialogMotion.ms).toBeGreaterThanOrEqual(140);
    expect(dialogMotion.prop).toContain("opacity");
    await page.keyboard.press("Escape");
    await expect(cmdDialog).toBeHidden();

    await page.goto(manifest.origin + "/admin/system");
    await waitForAdminRoute(page, "/system");
    const selectTrigger = page.locator('[data-slot="select-trigger"]').first();
    if ((await selectTrigger.count()) > 0 && (await selectTrigger.isVisible())) {
      await selectTrigger.click();
      const selectPopup = page.locator('[data-slot="select-content"]').first();
      await expect(selectPopup).toBeVisible();
      const selectMotion = await selectPopup.evaluate((el) => {
        const style = getComputedStyle(el);
        const raw = style.transitionDuration.split(",")[0]?.trim() ?? "0s";
        return {
          ms: raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000,
          prop: style.transitionProperty,
        };
      });
      expect(selectMotion.ms).toBeGreaterThanOrEqual(140);
      expect(selectMotion.prop).toContain("opacity");
      await page.keyboard.press("Escape");
    }

    const baseButtonMs = await page.locator("#main-content button").first().evaluate((el) => {
      const raw = getComputedStyle(el).transitionDuration.split(",")[0]?.trim() ?? "0s";
      return raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
    });
    expect(baseButtonMs).toBeGreaterThan(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedTransitionMs = await page.locator("#main-content button").first().evaluate((el) => {
      const raw = getComputedStyle(el).transitionDuration.split(",")[0]?.trim() ?? "0s";
      return raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
    });
    expect(reducedTransitionMs).toBeLessThanOrEqual(1);
    const spinAnim = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.className = "animate-spin";
      document.body.appendChild(probe);
      const name = getComputedStyle(probe).animationName;
      probe.remove();
      return name;
    });
    expect(spinAnim).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    expect(await drainCspViolations(page, "ux-remediation")).toEqual([]);
  });
});
