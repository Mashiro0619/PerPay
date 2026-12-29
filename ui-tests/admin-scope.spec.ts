import type { Page } from "@playwright/test";
import { expect, login, test } from "./fixtures";

// Hold a real response until the intermediate UI has been checked, without timing sleeps.
async function holdRequest(page: Page, matches: (url: URL) => boolean) {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route(matches, async route => {
    await wait;
    await route.continue();
  });
  return { started: page.waitForRequest(request => matches(new URL(request.url()))), release };
}

test("a failed release refresh hides stale commands across navigation and channel changes", async ({ page, manifest }) => {
  let unavailable = false;
  await page.route("**/system/update?*", route => {
    if (unavailable) return route.fulfill({ status: 503, json: { error: { code: "update_check_unavailable" } } });
    return route.fulfill({ json: { data: {
      status: "update_available", current_version: "1.2.0", latest_version: "2.0.0",
      release_url: "https://github.com/Mashiro0619/PerPay/releases/tag/v2.0.0",
      checked_at: "2026-10-02T00:00:00Z", published_at: "2026-10-01T00:00:00Z",
      breaking_changes: "升级前请核对商户接口",
    } } });
  });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/system");
  const refresh = page.getByRole("button", { name: "刷新", exact: true }).first();
  const command = page.getByRole("button", { name: "Docker 升级命令" });
  const failure = page.getByText(/刷新版本信息失败.*上次检查结果/);
  await expect(command).toBeVisible();
  unavailable = true;
  await refresh.click();
  await expect(failure).toBeVisible();
  await expect(command).toHaveCount(0);
  await page.locator('a[href="/admin/ledger"]:visible').first().click();
  await page.waitForURL("**/admin/ledger");
  await page.goBack();
  await expect(failure).toBeVisible();
  await expect(command).toHaveCount(0);
  await page.getByText("预览版", { exact: true }).click();
  await expect(failure).toHaveCount(0);
  await page.getByText("稳定版", { exact: true }).click();
  await expect(failure).toBeVisible();
  await expect(command).toHaveCount(0);
  unavailable = false;
  await refresh.click();
  await expect(command).toBeVisible();
  await expect(failure).toHaveCount(0);
});

test("expanding release notes and upgrade commands leaves services and backups in place", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route("**/system/update?*", route => route.fulfill({ json: { data: {
    status: "update_available", current_version: "1.2.0", latest_version: "2.0.0",
    release_url: "https://github.com/Mashiro0619/PerPay/releases/tag/v2.0.0",
    checked_at: "2026-10-02T00:00:00Z", published_at: "2026-10-01T00:00:00Z",
    breaking_changes: "升级前请核对商户接口。", upgrade_notes: "备份数据库并保留原主密钥。",
    release_notes: "收银台、订单与通知的更新说明。\n".repeat(18),
  } } }));
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/system");
  const services = page.locator("section").filter({ has: page.getByRole("heading", { name: "后台服务状态" }) });
  const backups = page.getByRole("heading", { name: /^备份文件/ });
  const updates = page.getByRole("heading", { name: "版本与更新" });
  await expect(page.getByText("支付宝流水同步", { exact: true })).toBeVisible();
  await expect(page.getByText("此版本包含破坏性变更")).toBeVisible();
  const measure = async () => ({
    services: await services.evaluate(el => el.getBoundingClientRect().height),
    backups: await backups.evaluate(el => el.getBoundingClientRect().top + window.scrollY),
  });
  const initial = await measure();
  await page.getByRole("button", { name: "本次更新内容" }).click();
  await page.getByRole("button", { name: "Docker 升级命令" }).click();
  const review = page.getByRole("checkbox", { name: /我已核对/ });
  await expect(review).toBeVisible();
  await expect(page.getByText("Bash 升级脚本")).toHaveCount(0);
  await review.click();
  await expect(page.getByText("Bash 升级脚本")).toBeVisible();
  expect(await measure()).toEqual(initial);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await backups.boundingBox())!.y > (await updates.boundingBox())!.y).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("first collection guide stays after account setup until the first order", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const orders = (url: URL) => url.origin === manifest.origin && url.pathname === "/api/admin/v1/orders";
  await page.route(orders, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), data: [] } });
  });
  await login(page, manifest);
  await expect(page.getByText("3 步完成首次收款配置")).toBeVisible();
  await expect(page.getByText(/^已绑定「/)).toBeVisible();
  await page.unroute(orders);
  await page.reload();
  await expect(page.locator("main tbody tr").first()).toBeVisible();
  await expect(page.getByText("3 步完成首次收款配置")).toHaveCount(0);
});

test("settings labels and site controls fit narrow screens with enlarged text", async ({ page, manifest }) => {
  await login(page, manifest);
  const site = manifest.routes.find(path => /^\/sites\/[^/]+\/settings$/.test(path));
  expect(site).toBeTruthy();
  for (const [path, label] of [
    ["/settings/security", "管理员密码"],
    ["/settings/defaults", "自定义查账间隔"],
    [`${site}/policy`, "按权重分配"],
    [`${site}/integration`, "易支付 V2"],
  ] as const) {
    await page.goto(manifest.origin + "/admin" + path);
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, scale] of [[320, 125], [390, 200]] as const) {
      await page.setViewportSize({ width, height: 844 });
      const result = await page.evaluate(percent => {
        document.documentElement.style.fontSize = percent + "%";
        const labels = [...document.querySelectorAll('main [role="tab"]')].map(tab => {
          const range = document.createRange();
          range.selectNodeContents(tab);
          return range.getBoundingClientRect();
        });
        return {
          width: document.documentElement.scrollWidth,
          overlap: labels.some((a, i) => labels.slice(i + 1).some(b =>
            a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)),
        };
      }, scale);
      expect(result.width, path).toBeLessThanOrEqual(width + 1);
      expect(result.overlap, path).toBe(false);
    }
  }
});

test("daily amounts and totals fit narrow screens with enlarged text", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await page.route("**/system/analytics?*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.data.daily.at(-1), { confirmed_amount_cents: 9999999999, orders_created: 3000, confirmations: 2160 });
    await route.fulfill({ response, json });
  });
  await login(page, manifest);
  await page.getByRole("tab", { name: "每日明细" }).click();
  const table = page.getByRole("region", { name: "每日汇总明细" });
  await expect(table.locator("tbody tr").first()).toContainText("¥99,999,999.99");
  await page.evaluate(() => document.fonts.ready);
  for (const [width, scale] of [[320, 125], [390, 150]] as const) {
    await page.setViewportSize({ width, height: 812 });
    await page.evaluate(percent => { document.documentElement.style.fontSize = percent + "%"; }, scale);
    const fits = await table.evaluate(region => {
      const bounds = region.getBoundingClientRect();
      const amounts = region.querySelectorAll("tbody tr:first-child td:nth-child(4), tfoot td:nth-child(4)");
      return amounts.length === 2 && region.scrollWidth === region.clientWidth && Array.from(amounts).every(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const text = range.getBoundingClientRect();
        return text.width > 0 && text.left >= bounds.left && text.right <= bounds.right;
      });
    });
    expect(fits, `amount clipped at ${width}px / ${scale}%`).toBe(true);
  }
});

test("encoded route names keep the order request in the selected site", async ({ page, manifest }) => {
  // The overview starts its own order request after the shell mounts.
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/v1/orders" && response.ok()),
    login(page, manifest),
  ]);
  const site = manifest.routes.find(path => /^\/sites\/[^/]+\/settings$/.test(path))!.split("/")[2];
  const requests: string[] = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/admin/v1/") && pathname.endsWith("/orders")) requests.push(pathname);
  });
  await page.goto(manifest.origin + "/admin/%53it%65s/" + site + "/OrDers");
  await expect(page.getByRole("navigation", { name: "单站点导航" })).toBeVisible();
  await expect(page.locator("main tr[data-row-id]").first()).toBeVisible();
  expect(requests).toEqual(["/api/admin/v1/sites/" + site + "/orders"]);
});

async function demoWorkspaces(page: Page, origin: string) {
  const response = await page.request.get(origin + "/api/admin/v1/sites");
  const sites = (await response.json()).data as { client_id: string; configuration: { name: string } }[];
  const id = (name: string) => sites.find(s => s.configuration.name === name)!.client_id;
  return { first: id("示例网站 A"), second: id("示例网站 B") };
}

test("switching sites clears previous orders and treats unavailable counts as unknown", async ({ page, manifest }) => {
  await login(page, manifest);
  const { first, second } = await demoWorkspaces(page, manifest.origin);
  await page.goto(manifest.origin + "/admin/sites/" + first);
  const metrics = page.getByLabel("核心收款指标");
  const row = page.locator("main tbody tr").first();
  await expect(row).toContainText("DEMO_ORDER");
  const orderNo = (await row.innerText()).match(/DEMO_ORDER_\w+/u)![0];
  const summary = "**/sites/" + second + "/work-items/summary";
  await page.route(summary, route => route.fulfill({ status: 503, json: { error: { code: "service_unavailable" } } }));
  const hold = await holdRequest(page, u => u.pathname.endsWith("/sites/" + second + "/orders"));
  try {
    await page.locator('[aria-description="切换工作区"]').first().click();
    await page.getByRole("option").filter({ hasText: "示例网站 B" }).click();
    await hold.started;
    await expect(page.locator("main")).not.toContainText(orderNo);
    await expect(metrics).toContainText("暂时无法获取");
    await expect(metrics).not.toContainText("暂无提醒");
  } finally {
    hold.release();
  }
  await expect(row).toContainText("DEMO_ORDER");
  await expect(row).not.toContainText(orderNo);
  await page.unroute(summary);
  const recovered = page.waitForResponse(r => r.url().endsWith("/work-items/summary") && r.ok());
  await metrics.getByRole("button", { name: "重试" }).click();
  await recovered;
  await expect(metrics).not.toContainText("暂时无法获取");
});

for (const [list, resource] of [
  ["notifications", "webhooks/deliveries"],
  ["work-items", "work-items"],
] as const) {
  test(`switching workspaces removes old ${list} rows before the next response`, async ({ page, manifest }) => {
    await login(page, manifest);
    const { first, second } = await demoWorkspaces(page, manifest.origin);
    await page.goto(`${manifest.origin}/admin/sites/${first}/${list}`);
    const main = page.locator("main");
    await expect(main).toContainText("DEMO_ORDER_");
    const next = `/sites/${second}/${resource}`;
    const hold = await holdRequest(page, url => url.pathname.endsWith(next));
    try {
      await page.locator('[aria-description="切换工作区"]').first().click();
      await page.getByRole("option").filter({ hasText: "示例网站 B" }).click();
      await hold.started;
      await expect(main).not.toContainText("DEMO_ORDER_");
    } finally {
      hold.release();
    }
    await expect(main).toContainText("DEMO_ORDER_");
  });
}

test("the first site status change keeps the tab counts and positions while clearing old cards", async ({ page, manifest }) => {
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/sites");
  const main = page.locator("main");
  const tabs = main.getByRole("tab");
  await expect(main).toContainText("近 30 天全部网站确认收款");
  await expect(main).toContainText("示例网站 A");
  await page.evaluate(() => document.fonts.ready);
  const measure = () => tabs.evaluateAll(items => items.map(tab => ({
    text: tab.textContent,
    left: tab.getBoundingClientRect().left,
    width: tab.getBoundingClientRect().width,
  })));
  const initial = await measure();
  expect(initial).toHaveLength(3);
  const paused = await holdRequest(page, u =>
    u.pathname.endsWith("/sites/overview") && u.searchParams.get("accepting_orders") === "false");
  try {
    await main.getByRole("tab", { name: /^已暂停/ }).click();
    await paused.started;
    await expect(main).not.toContainText("示例网站 A");
    await expect(main).not.toContainText("全部网站确认收款");
    expect(await measure()).toEqual(initial);
  } finally {
    paused.release();
  }
  await expect(main).toContainText("示例网站·已暂停");
  expect(await measure()).toEqual(initial);
});

test("changing periods and searches removes stale amounts, cards and ledger rows", async ({ page, manifest }) => {
  await login(page, manifest);
  const main = page.locator("main");
  await page.goto(manifest.origin + "/admin/sites");
  await expect(main).toContainText("近 30 天全部网站确认收款");
  const range = await holdRequest(page, u => u.pathname.endsWith("/sites/overview") && u.searchParams.get("range") === "7");
  try {
    await main.getByText("近 7 天", { exact: true }).click();
    await range.started;
    await expect(main).not.toContainText("全部网站确认收款");
  } finally {
    range.release();
  }
  await expect(main).toContainText("近 7 天全部网站确认收款");
  const search = await holdRequest(page, u => u.pathname.endsWith("/sites/overview") && u.searchParams.has("q"));
  try {
    await page.getByLabel("搜索业务网站", { exact: true }).fill("示例网站 B");
    await search.started;
    await expect(main).not.toContainText("示例网站 A");
  } finally {
    search.release();
  }
  await expect(main).toContainText("示例网站 B");
  await page.goto(manifest.origin + "/admin/ledger");
  const rows = main.locator("tr[data-row-id]");
  await expect(rows.first()).toBeVisible();
  const ledger = await holdRequest(page, u => u.pathname.endsWith("/ledger/entries") && u.searchParams.has("q"));
  try {
    await page.getByLabel("搜索流水与收款关联", { exact: true }).fill("NO_SUCH_ENTRY_71");
    await ledger.started;
    await expect(rows).toHaveCount(0);
  } finally {
    ledger.release();
  }
  await expect(main).toContainText("没有匹配的流水记录");
});

test("a site beyond the first page remains searchable and keeps its own workspace label", async ({ page, manifest }) => {
  await login(page, manifest);
  const endpoint = manifest.origin + "/api/admin/v1/sites";
  const sites = (await (await page.request.get(endpoint)).json()).data as { client_id: string; configuration: { name: string } }[];
  const target = sites.find(s => s.configuration.name === "示例网站 B")!;
  const firstPage = sites.filter(s => s !== target);
  await page.route(u => u.pathname === "/api/admin/v1/sites" && !u.searchParams.has("q"),
    route => route.fulfill({ json: { data: firstPage, page: { next_cursor: firstPage.at(-1)!.client_id } } }));
  await page.goto(manifest.origin + "/admin/sites");
  const switcher = page.locator('[aria-description="切换工作区"]').first();
  await expect(switcher).toHaveAccessibleName(/全部网站 · \d+\+/u);
  await switcher.click();
  await page.getByPlaceholder("搜索业务网站…").fill(target.configuration.name);
  await page.getByRole("option").filter({ hasText: target.configuration.name }).click();
  const scopedName = /^示例网站 B \S+ · 单站点 · (?:接单中|已暂停)$/u;
  await expect(switcher).toHaveAccessibleName(scopedName);
  await page.goto(manifest.origin + "/admin/sites/" + target.client_id + "/settings");
  await expect(switcher).toHaveAccessibleName(scopedName);
});

test("searching orders for uppercase ALL sends q=ALL and preserves the query URL", async ({ page, manifest }) => {
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/orders");
  const main = page.locator("main");
  await expect(main.locator("tr[data-row-id]").first()).toBeVisible();
  const search = page.getByLabel("搜索订单", { exact: true });
  const queried = page.waitForResponse(
    res => {
      const url = new URL(res.url());
      return url.pathname === "/api/admin/v1/orders" && url.searchParams.get("q") === "ALL";
    },
    { timeout: 10_000 },
  );
  await search.fill("ALL");
  expect((await queried).ok()).toBe(true);
  await expect(page).toHaveURL(manifest.origin + "/admin/orders?q=ALL");
  await expect(search).toHaveValue("ALL");
});

test("narrow recent orders keep the full order number and show the offset only in details", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 335, height: 825 });
  await login(page, manifest);
  const tab = page.getByRole("tab", { name: "近期订单" });
  const all = page.getByText("全部订单", { exact: true });
  const row = page.getByRole("tabpanel").getByRole("button").filter({ has: page.getByTitle(/^DEMO_ORDER/) }).first();
  await expect(row).toBeVisible();
  await expect(page.locator('main [data-slot="skeleton"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const number = row.getByTitle(/^DEMO_ORDER/);
  await expect(row).toContainText(/(?:应付|实收) ¥[\d,.]+/);
  await expect(row).not.toContainText(/尾数|调价/);
  await expect(number).toBeVisible();
  const topDelta = await tab.evaluate((el, link) =>
    Math.abs(el.getBoundingClientRect().top - link.getBoundingClientRect().top), await all.elementHandle());
  expect(topDelta).toBeLessThan(5);
  expect(await number.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(90);
  const orderNo = await number.getAttribute("title");
  expect(await number.innerText()).toBe(orderNo);
  await row.click();
  await expect(page.getByRole("dialog")).toContainText(orderNo!);
  await expect(page.getByRole("dialog")).toContainText("调价金额");
  await expect(page.getByRole("dialog")).toContainText("+¥0.01");
});

test("ledger references fit a narrow desktop and matches keep both identifiers", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1100, height: 850 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/ledger");
  const first = page.locator("main tbody tr:visible").first();
  const reference = first.getByRole("button", { name: /^外部流水号 / });
  await expect(reference).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const full = (await reference.getAttribute("aria-label"))!.slice("外部流水号 ".length);
  expect(await reference.innerText()).toBe(full);
  expect(await reference.evaluate(el => [...el.querySelectorAll("span")].every(
    child => child.scrollWidth <= child.clientWidth + 1,
  ))).toBe(true);
  await page.getByRole("tab", { name: "收款关联" }).click();
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(first.getByRole("button", { name: /^商户单号 / })).toBeVisible();
    await expect(reference).toBeVisible();
  }
});

test("mobile site list preserves the selected range and bound sites expand in place", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 335, height: 825 });
  await login(page, manifest);
  await page.goto(manifest.origin + "/admin/sites?range=7");
  await page.getByRole("button", { name: "切换为列表视图" }).click();
  await expect(page).toHaveURL(/view=list/);
  await page.getByRole("button", { name: "切换为卡片视图" }).click();
  await expect(page).not.toHaveURL(/view=list/);
  expect(new URL(page.url()).searchParams.get("range")).toBe("7");
  await page.goto(manifest.origin + "/admin/accounts");
  const bindings = page.locator('main a[href$="/settings/collection"]');
  await expect(bindings).toHaveCount(2);
  await page.getByRole("button", { name: /^展开其余/ }).click();
  await expect(bindings).toHaveCount(8);
  await page.getByRole("button", { name: "收起", exact: true }).click();
  await expect(bindings).toHaveCount(2);
  await expect(page).toHaveURL(manifest.origin + "/admin/accounts");
});

test("switching to the overview sites tab keeps its viewport position on mobile", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, manifest);
  const main = page.locator("main");
  const panel = main.getByRole("tabpanel");
  await expect(main.getByLabel("核心收款指标")).toContainText("已确认");
  await expect(panel).toContainText("DEMO_ORDER");
  await expect(main.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);

  const sitesTab = main.getByRole("tab", { name: "业务网站", exact: true });
  const tabTop = () => sitesTab.evaluate(el => el.getBoundingClientRect().top);
  await sitesTab.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const initialTop = await tabTop();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  const overview = await holdRequest(page, u => u.pathname.endsWith("/sites/overview"));
  try {
    await sitesTab.click();
    await overview.started;
    await expect(sitesTab).toHaveAttribute("aria-selected", "true");
    await expect(panel).not.toContainText("DEMO_ORDER");
    await expect(panel).not.toContainText("示例网站 A");
    expect(Math.abs((await tabTop()) - initialTop)).toBeLessThanOrEqual(1);
  } finally {
    overview.release();
  }

  await expect(panel).toContainText("示例网站 A");
  expect(Math.abs((await tabTop()) - initialTop)).toBeLessThanOrEqual(1);
});
