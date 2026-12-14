import { selectSettingsSection } from "./settings-sections";
import { test, expect } from "@playwright/test";
import { createSettingsServer } from "./settings-server";

test("website required fields show custom feedback, suppress native bubbles and focus the first invalid control", async ({ page }) => {
  const fixture = await createSettingsServer(Date.now());
  try {
    const writes: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.origin === fixture.origin && ["POST", "PUT"].includes(request.method()) &&
        ["/api/admin/v1/sites", "/api/admin/v1/sites/default", "/api/admin/v1/settings/site-defaults"].includes(url.pathname)) {
        writes.push(url.pathname);
      }
    });
    await page.route("**/*", route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort("blockedbyclient"));
    await page.context().addCookies(fixture.cookies);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const form of [
        { path: "/sites/new", label: "业务网站名称", button: "添加网站" },
        { path: "/sites/default/settings/basic", label: "业务网站名称", button: "保存业务网站" },
        { path: "/sites/defaults", label: "收银台名称", button: "保存默认设置", tab: "收银台展示" },
      ]) {
        await page.goto(fixture.origin + "/admin" + form.path);
        if (form.tab) await selectSettingsSection(page, page, "默认设置分组", form.tab);
        const input = page.getByLabel(form.label, { exact: true });
        const original = await input.inputValue();
        await input.evaluate((element: HTMLInputElement) => {
          element.addEventListener("invalid", event => {
            queueMicrotask(() => element.setAttribute("data-test-invalid-handled", String(event.defaultPrevented)));
          });
        });
        for (const value of ["", " \u3000 "]) {
          await input.fill(value);
          await page.getByRole("button", { name: form.button, exact: true }).click();
          await expect(input).toHaveAttribute("aria-invalid", "true");
          await expect(input).toHaveAccessibleDescription(`请输入${form.label}。`);
          await expect(input).toHaveAttribute("data-test-invalid-handled", "true");
          await expect(input).toBeFocused();
          expect(writes).toEqual([]);
        }
        await input.fill("有效名称");
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        await expect(input).not.toHaveAttribute("aria-describedby");
        expect(await input.evaluate((element: HTMLInputElement) => element.validity.valid)).toBe(true);
        await input.fill(original);
      }

      await page.goto(fixture.origin + "/admin/sites/default/settings/orders");
      const ttl = page.getByLabel("收银台有效期（秒）", { exact: true });
      const offset = page.getByLabel("最大微调金额（分）", { exact: true });
      const originalTtl = await ttl.inputValue(), originalOffset = await offset.inputValue();
      await ttl.fill("");
      await offset.fill("");
      await page.getByRole("button", { name: "保存业务网站", exact: true }).click();
      await expect(ttl).toHaveAccessibleDescription("请输入收银台有效期（秒）。");
      await expect(offset).toHaveAccessibleDescription(/请输入最大微调金额（分）。/);
      await expect(ttl).toBeFocused();
      expect(writes).toEqual([]);
      await ttl.fill(originalTtl);
      await offset.fill(originalOffset);

      await page.goto(fixture.origin + "/admin/sites/default/settings/integration");
      const advanced = page.getByRole("button", { name: "通知超时与重试设置", exact: true });
      await advanced.click();
      const attempts = page.getByLabel("最多发送次数（次）", { exact: true });
      const originalAttempts = await attempts.inputValue();
      await attempts.fill("");
      await advanced.click();
      await page.getByRole("button", { name: "保存业务网站", exact: true }).click();
      await expect(attempts).toBeVisible();
      await expect(attempts).toHaveAccessibleDescription(/请输入最多发送次数（次）。/);
      await expect(attempts).toBeFocused();
      expect(writes).toEqual([]);
      await attempts.fill(originalAttempts);
    }
  } finally { await fixture.close(); }
});

test("a website operator can switch the amount direction and keep it after reload", async ({ page }) => {
  const now = Date.now();
  const healthy = () => ({ enabled: true, state: "healthy" as const, inFlight: false,
    lastAttemptAt: now, lastSuccessAt: now, lastErrorCode: null, consecutiveFailures: 0 });
  const fixture = await createSettingsServer(now, { runtime: () => ({
    ledgerHealth: healthy,
    reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }),
  }) });
  try {
    await page.route("**/*", route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
    await page.context().addCookies(fixture.cookies);
    await page.goto(fixture.origin + "/admin/sites/default/settings/orders");
    const direction = page.getByRole("combobox", { name: "金额微调方向", exact: true });
    await expect(direction).toContainText("加价");
    await direction.click();
    await page.getByRole("option", { name: "降价", exact: true }).click();
    const saving = page.waitForResponse(res => res.request().method() === "PUT" && res.url().endsWith("/sites/default"));
    await page.getByRole("button", { name: "保存业务网站", exact: true }).click();
    expect((await saving).status()).toBe(200);
    await page.reload();
    await expect(direction).toContainText("降价");

    await page.goto(fixture.origin + "/admin/sites/default/settings/display");
    const preview = page.locator("[data-checkout-studio-canvas]");
    await expect(preview.getByText("¥18.99", { exact: true }).first()).toBeVisible();
    await expect(preview.getByText("−¥0.01", { exact: true })).toBeVisible();
    await expect(preview.getByText("¥19.01", { exact: true })).toHaveCount(0);

    await page.goto(fixture.origin + "/admin/sites/default");
    await page.getByRole("button", { name: "测试收款", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "测试收款", exact: true });
    const amount = dialog.getByRole("textbox", { name: "测试金额（元）" });
    const create = () => {
      const response = page.waitForResponse(res => res.request().method() === "POST" &&
        res.url().endsWith("/sites/default/test-payments"));
      return dialog.getByRole("button", { name: "创建测试订单", exact: true }).click().then(() => response);
    };
    await expect(amount).toHaveValue("0.01");
    const rejected = await create();
    expect(rejected.status()).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: { code: "amount_too_small_for_decrease" } });
    await expect(dialog.getByText(/原价仅 1 分，无法继续降价/)).toBeVisible();
    await expect(dialog.getByText("创建结果待确认")).toHaveCount(0);
    await expect(amount).toBeEditable();
    await amount.fill("0.02");
    const accepted = await create();
    expect(accepted.status()).toBe(201);
    expect(await accepted.json()).toMatchObject({ data: { requested_amount_cents: 2, payable_amount_cents: 1 } });
    await expect(dialog.getByRole("heading", { name: "测试订单已创建" })).toBeVisible();
  } finally { await fixture.close(); }
});
