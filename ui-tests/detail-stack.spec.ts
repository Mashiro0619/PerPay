import type { Page } from "@playwright/test";
import { expect, login, showEditableControls, test, type Manifest } from "./fixtures";

async function openPaidOrder(page: Page, manifest: Manifest, singleSite = false) {
  const paid = manifest.details.orderPaid!;
  const orderId = paid.split("/").at(-1)!;
  const orderPath = singleSite
    ? manifest.extendedRoutes.find((route) => route.startsWith("/sites/") && route.endsWith(paid))!
    : paid;
  const list = `${manifest.origin}/admin${orderPath.slice(0, orderPath.lastIndexOf("/"))}?tab=confirmed`;
  await page.setViewportSize({ width: 1440, height: 620 });
  await login(page, manifest);
  await page.goto(list);
  const row = page.locator(`tr[data-row-id="${orderId}"]`);
  await row.click();
  const sheets = page.locator('[data-detail-pane]');
  const top = sheets.last();
  const expand = top.getByRole("link", { name: "在独立页面打开" });
  const close = top.getByRole("button", { name: "关闭抽屉" });
  const depth = async (count: number) => {
    await expect(sheets).toHaveCount(count);
    await expect(page).toHaveURL(list);
    if (count > 0) await expect(row).toHaveAttribute("data-state", "selected");
  };
  await depth(1);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);
  return { orderId, orderPath, row, sheets, top, expand, close, depth };
}

test("related details stack over the selected order and restore its reading position", async ({ page, manifest }) => {
  const { orderPath, row, sheets, top, expand, close, depth } = await openPaidOrder(page, manifest);
  const match = top.getByText("匹配详情", { exact: true });
  await expect(match).toBeVisible();
  await match.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const scrollTop = () => sheets.first().locator(":scope > .overflow-y-auto").evaluate((node) => node.scrollTop);
  const offset = await scrollTop();
  expect(offset).toBeGreaterThan(0);
  await match.click();
  await depth(2);
  await expect(expand).toHaveAttribute("href", /^\/admin\/reconciliation\/matches\//);
  const ledger = top.locator("section").filter({ has: page.getByRole("heading", { name: "对应流水" }) });
  await ledger.getByText("打开", { exact: true }).click();
  await depth(3);
  await expect(expand).toHaveAttribute("href", /^\/admin\/ledger\//);
  // The ledger row links back to the original order, even when it is off screen.
  await expect(top.getByText("查看关联订单", { exact: true })).toHaveCount(0);
  await top.getByText("返回订单", { exact: true }).click();
  await depth(1);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);
  await expect(match).toBeFocused();
  await expect.poll(scrollTop).toBe(offset);

  await page.goForward();
  await depth(2);
  await expect(ledger).toBeVisible();
  await page.goForward();
  await depth(3);
  await page.setViewportSize({ width: 1920, height: 620 });
  await sheets.first().getByRole("button", { name: /^回到此栏/ }).click();
  await depth(1);
  await expect.poll(scrollTop).toBe(offset);

  await match.click();
  await depth(2);
  await ledger.getByText("打开", { exact: true }).click();
  await depth(3);
  await page.keyboard.press("Escape");
  await depth(2);
  await close.click();
  await depth(1);
  await expect.poll(scrollTop).toBe(offset);

  await top.getByText("详情", { exact: true }).click();
  await depth(2);
  await expect(expand).toHaveAttribute("href", /^\/admin\/notifications\//);
  await top.getByText("返回订单", { exact: true }).click();
  await depth(1);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);
  await close.click();
  await depth(0);
  await expect(row).toBeVisible();
  await expect(row).not.toHaveAttribute("data-state", "selected");
});

test("a site drawer keeps order-scoped ledger evidence on the site API", async ({ page, manifest }) => {
  const { orderId, orderPath, top, expand, close, depth } = await openPaidOrder(page, manifest, true);
  const site = orderPath.slice(0, orderPath.indexOf("/orders/"));
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes("/ledger/entries/") || url.pathname.includes("/reconciliation/ledger-entries/")) {
      requests.push(url);
    }
  });
  await top.getByText("流水", { exact: true }).click();
  await depth(2);
  await expect(top.getByText("外部流水号", { exact: true })).toBeVisible();
  const href = new URL((await expand.getAttribute("href"))!, manifest.origin);
  expect(href.pathname).toContain(`/admin${site}/reconciliation/ledger/`);
  expect(href.searchParams.get("order_id")).toBe(orderId);
  const entry = href.pathname.split("/").at(-1)!;
  const path = `/api/admin/v1${site}/reconciliation/ledger-entries/${entry}`;
  await expect.poll(() => requests.map((url) => url.pathname)).toEqual(
    expect.arrayContaining([path, `${path}/candidates`]),
  );
  for (const url of requests) {
    expect([path, `${path}/candidates`]).toContain(url.pathname);
    expect(url.searchParams.get("order_id")).toBe(orderId);
  }
  await close.click();
  await depth(1);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);

  await top.getByText("匹配详情", { exact: true }).click();
  await depth(2);
  const back = top.getByText("返回订单", { exact: true });
  await expect(back).toHaveAttribute("href", `/admin${orderPath}`);
  await back.click();
  await depth(1);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);
});

test("the ledger drawer survives an order round trip on a phone", async ({ page, manifest }) => {
  const { orderPath, top, sheets, close, expand } = await openPaidOrder(page, manifest);
  const ledgerPath = await top.getByRole("button", { name: "流水", exact: true }).getAttribute("href");
  const entryId = ledgerPath!.split("/").at(-1)!;
  await close.click();
  await expect(sheets).toHaveCount(0);
  await page.goto(manifest.origin + "/admin/ledger");
  const row = page.locator(`tr[data-row-id="${entryId}"]`);
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(sheets).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await top.getByText("查看关联订单", { exact: true }).click();
  await expect(sheets).toHaveCount(2);
  await expect(expand).toHaveAttribute("href", `/admin${orderPath}`);
  await top.getByText("返回流水", { exact: true }).click();
  await expect(sheets).toHaveCount(1);
  await expect(expand).toHaveAttribute("href", ledgerPath!);
  await expect(top.getByText("查看关联订单", { exact: true })).toBeFocused();
  await page.goBack();
  await expect(sheets).toHaveCount(0);
  await expect(page).toHaveURL(manifest.origin + "/admin/ledger");
});

test("related drawers open to the left, scroll independently and keep older records mounted", async ({ page, manifest }) => {
  const { sheets, top, close, depth } = await openPaidOrder(page, manifest);
  const columns = async (...leftToRight: number[]) => {
    await expect.poll(() => sheets.evaluateAll((panels) => {
      const visible = panels.flatMap((panel, index) => {
        const { left, right, width } = panel.getBoundingClientRect();
        const style = getComputedStyle(panel);
        if (!width || right <= 0 || left >= innerWidth || style.visibility === "hidden" || style.opacity === "0") return [];
        return [{ index, left, right }];
      }).sort((a, b) => a.left - b.left);
      return {
        order: visible.map(({ index }) => index),
        fits: visible.every(({ left, right }, i) =>
          left >= -1 && right <= innerWidth + 1 && (!i || visible[i - 1]!.right <= left + 1)),
      };
    })).toEqual({ order: leftToRight, fits: true });
  };
  const body = (index: number) => sheets.nth(index).locator(":scope > .overflow-y-auto");
  const offset = (index: number) => body(index).evaluate((node) => node.scrollTop);
  const wheel = async (index: number) => {
    const before = await offset(index);
    const box = (await body(index).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, Math.round(box.height / 4));
    await expect.poll(() => offset(index)).toBeGreaterThan(before);
  };

  const match = sheets.first().getByText("匹配详情", { exact: true });
  await match.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await match.click();
  await depth(2);
  await expect(top.getByRole("heading", { name: "对应流水" })).toBeVisible();
  await columns(1, 0);
  expect(await match.evaluate((node) => Boolean(node.closest("[inert]")))).toBe(true);
  const originalLeft = await offset(1);
  await wheel(0);
  expect(await offset(1)).toBe(originalLeft);
  const orderOffset = await offset(0);
  await wheel(1);
  expect(await offset(0)).toBe(orderOffset);

  const openLedger = top.locator('a[href^="/admin/ledger/"]');
  await openLedger.click();
  await depth(3);
  await columns(2, 1);
  await close.click();
  await depth(2);
  await columns(1, 0);
  await expect.poll(() => offset(0)).toBe(orderOffset);

  await openLedger.click();
  await depth(3);
  await page.setViewportSize({ width: 1920, height: 900 });
  await columns(2, 1, 0);
  await expect(match).toBeHidden();
  const inactiveLink = sheets.nth(1).locator('a[href^="/admin/ledger/"]');
  await expect(inactiveLink).toBeAttached();
  await expect(inactiveLink).toBeHidden();
  await expect(sheets.first().getByText("收款凭证", { exact: true })).toBeVisible();
  await expect(sheets.nth(1).getByText("撤销关联", { exact: true })).toBeHidden();
  await expect(sheets.nth(1).locator(".admin-copy-inline").first()).toBeVisible();
  await top.getByText("返回匹配", { exact: true }).click();
  await depth(2);
  await columns(1, 0);
  await expect(openLedger).toBeFocused();
  await page.goForward();
  await depth(3);
  await sheets.nth(1).getByRole("button", { name: /^回到此栏/ }).press("Enter");
  await depth(2);
  await expect(openLedger).toBeFocused();
  await page.goForward();
  await depth(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await columns(2);
  await expect(page.getByRole("button", { name: /^回到此栏/ })).toHaveCount(0);
  await page.goBack();
  await depth(2);
  await columns(1);
  await expect(top.getByRole("heading", { name: "对应流水" })).toBeVisible();
});

test("recent orders restore the opening row after a round trip across layouts", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/");
  const panel = page.getByRole("tabpanel", { name: "近期订单" });
  const rows = panel.locator("tbody tr:visible td:first-child button");
  await rows.nth(1).focus();
  await page.keyboard.press("Enter");
  const drawer = page.locator("[data-detail-pane]");
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("main [role=tabpanel] li > button:visible").first()).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(page.locator("main [role=tabpanel] tbody tr:visible").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(rows.nth(1)).toBeFocused();
});

test("the mobile inbox restores its trigger after resizing with a linked order open", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE");
  const row = page.locator("main button:visible").filter({ has: page.locator(".wrap-anywhere") }).nth(1);
  await row.focus();
  await page.keyboard.press("Enter");
  const panes = page.locator("[data-detail-pane]");
  await panes.getByText("关联订单", { exact: true }).click();
  await expect(panes).toHaveCount(2);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(page.locator("main .work-items-scroll").first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panes).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(panes).toHaveCount(0);
  await expect(row).toBeFocused();
});

test("the desktop inbox focuses the item reached by stepping in the mobile drawer", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE");
  const rows = page.locator("main [data-detail-trigger]");
  const second = await rows.nth(1).getAttribute("data-detail-trigger");
  await rows.first().press("Enter");
  const drawer = page.locator("[data-detail-pane]");
  const open = drawer.locator('a[aria-label="在独立页面打开"]');
  const first = await open.getAttribute("href");
  await page.keyboard.press("j");
  await expect(open).not.toHaveAttribute("href", first!);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(drawer).toHaveCount(0);
  const current = page.locator('main [data-detail-trigger][aria-current="true"]');
  await expect(current).toHaveAttribute("data-detail-trigger", second!);
  await expect(current).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(current).toHaveAttribute("data-detail-trigger", second!);
});

test("a cold mobile inbox keeps the same notification when widening to the desktop inspector", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, manifest);
  const list = manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE";
  await page.goto(list);
  const rows = page.locator("main button:visible").filter({ has: page.locator(".wrap-anywhere") });
  await rows.nth(1).click();
  const drawer = page.locator("[data-detail-pane]");
  const open = 'a[aria-label="在独立页面打开"][href^="/admin/notifications/"]';
  await expect(drawer.locator(open)).toBeVisible();
  const href = await drawer.locator(open).getAttribute("href");

  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(drawer).toHaveCount(0);
  await expect(page.locator("main").locator(open)).toHaveAttribute("href", href!);
  await expect(page).toHaveURL(list);
});

test("the inbox sends one request for simultaneous shortcuts and retries the same operation", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page, manifest);
  const url = manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE";
  await showEditableControls(page, url);
  const operations: string[] = [];
  await page.route("**/work-items/actions/ignore-selected", async route => {
    const body = route.request().postDataJSON();
    operations.push(body.operation_id);
    await route.fulfill({ status: 409, json: { error: { code: "conflict", message: "模拟冲突" } } });
  });
  await page.goto(url);
  await expect(page.getByRole("button", { name: "关联订单", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "待处理批量操作" }).click();
  const menu = page.getByRole("menuitem", { name: /忽略当前筛选/ });
  await expect(menu).toBeVisible();
  expect(await page.evaluate(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", cancelable: true })),
  )).toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(operations).toHaveLength(0);

  await page.evaluate(() => {
    for (let i = 0; i < 2; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", cancelable: true }));
  });
  await expect(page.getByText("忽略失败", { exact: true })).toBeVisible();
  expect(operations).toHaveLength(1);
  expect(operations[0]).toBeTruthy();
  await page.keyboard.press("i");
  await expect.poll(() => operations.slice()).toEqual([operations[0], operations[0]]);
});

test("Escape returns from a related order without clearing the inbox selection", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page, manifest);
  const list = manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE";
  await showEditableControls(page, list);
  await page.goto(list);
  const order = page.getByRole("button", { name: "关联订单", exact: true });
  const selected = page.getByText("已选 1 项", { exact: true }).first();
  await expect(order).toBeVisible();
  await page.keyboard.press("x");
  await expect(selected).toBeVisible();
  await order.focus();
  await page.keyboard.press("Enter");

  const pane = page.getByRole("dialog", { name: "订单详情" });
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await page.keyboard.press("x");
  await expect(selected).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(order).toBeFocused();
  await expect(selected).toBeVisible();
  await page.keyboard.press("x");
  await expect(selected).toBeHidden();
});

test("returning to a notification in the desktop inbox closes its linked order", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await login(page, manifest);
  const list = manifest.origin + "/admin/work-items?type=NOTIFICATION_FAILURE";
  await page.goto(list);
  const notification = page.locator('main a[aria-label="在独立页面打开"][href^="/admin/notifications/"]');
  await expect(notification).toBeVisible();
  const href = await notification.getAttribute("href");
  const drawers = page.locator("[data-detail-pane]");
  await page.getByText("关联订单", { exact: true }).click();
  await expect(drawers).toHaveCount(1);
  const back = drawers.getByText("返回通知", { exact: true });
  await expect(back).toHaveAttribute("href", href!);
  await back.click();
  await expect(drawers).toHaveCount(0);
  await expect(notification).toHaveAttribute("href", href!);
  await expect(page).toHaveURL(list);

  await page.getByText("关联订单", { exact: true }).click();
  await expect(back).toHaveAttribute("href", href!);
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(notification).toHaveCount(0);
  await expect(back).toHaveAttribute("href", href!);
  await back.click();
  await expect(drawers).toHaveCount(0);
  await expect(page).toHaveURL(list);
});

test("a deep order opens at the top and new pages do not inherit list scroll", async ({ page, manifest }) => {
  await login(page, manifest);
  await page.setViewportSize({ width: 1366, height: 740 });
  await page.goto(manifest.origin + "/admin/orders");
  const row = page.locator("tr[data-row-id]").nth(24);
  await row.evaluate(el => el.scrollIntoView({ block: "center" }));
  const y = () => page.evaluate(() => scrollY);
  const before = await y();
  expect(before).toBeGreaterThan(500);
  await row.click();
  const panel = page.locator("[data-detail-pane]");
  await panel.getByRole("link", { name: "在独立页面打开" }).click();
  await expect(page.locator("main h1")).toBeInViewport();
  await expect.poll(y).toBe(0);
  await page.goBack();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect.poll(y).toBe(before);
  await page.getByRole("link", { name: "总览", exact: true }).first().click();
  await expect(page.getByText("本期订单实收", { exact: true })).toBeInViewport();
  await expect.poll(y).toBe(0);
});

test("latest notification generation filters precede pagination and stay site scoped", async ({ page, manifest }) => {
  await login(page, manifest);
  const site = manifest.details.notificationSite!.split("/notifications/")[0]!;
  for (const prefix of ["", site]) {
    const endpoint = manifest.origin + "/api/admin/v1" + prefix + "/webhooks/deliveries?status=DEAD_LETTER";
    const all = await page.request.get(endpoint + "&limit=200");
    expect(all.ok()).toBe(true);
    const rows = (await all.json()).data as { delivery_id: string; is_latest: boolean }[];
    expect(rows.some(item => !item.is_latest)).toBe(true);
    const expected = rows.filter(item => item.is_latest).map(item => item.delivery_id);
    expect(expected.length).toBeGreaterThan(0);
    let cursor = "";
    const ids: string[] = [];
    do {
      const next = await page.request.get(endpoint + "&latest_only=true&limit=2" + cursor);
      expect(next.ok()).toBe(true);
      const body = await next.json();
      for (const item of body.data) ids.push(item.delivery_id);
      cursor = body.page.next_cursor ? "&cursor=" + encodeURIComponent(body.page.next_cursor) : "";
      expect(ids.length).toBeLessThanOrEqual(expected.length);
    } while (cursor);
    expect(ids).toEqual(expected);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(manifest.origin + "/admin" + site + "/notifications?status=DEAD_LETTER");
  await expect(page.locator('[data-slot="site-header"] [aria-current="page"]')).toHaveText("回调通知");
  await page.getByRole("button", { name: "仅看最新批次" }).click();
  await expect(page).toHaveURL(/latest=1/);
  await expect(page.getByText("旧批次", { exact: true }).first()).toBeHidden();
});
