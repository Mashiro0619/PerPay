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

test("switching sites clears previous orders and treats unavailable counts as unknown", async ({ page, manifest }) => {
  await login(page, manifest);
  const response = await page.request.get(manifest.origin + "/api/admin/v1/sites");
  const sites = (await response.json()).data as { client_id: string; configuration: { name: string } }[];
  const id = (name: string) => sites.find(s => s.configuration.name === name)!.client_id;
  const first = id("示例网站 A");
  const second = id("示例网站 B");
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
  await expect(switcher).toHaveAttribute("aria-label", /全部网站 · \d+\+/u);
  await switcher.click();
  await page.getByPlaceholder("搜索业务网站…").fill(target.configuration.name);
  await page.getByRole("option").filter({ hasText: target.configuration.name }).click();
  await expect(switcher).toHaveAttribute("aria-label", /示例网站 B 单站点/u);
  await page.goto(manifest.origin + "/admin/sites/" + target.client_id + "/settings");
  await expect(switcher).toHaveAttribute("aria-label", /示例网站 B 单站点/u);
});
