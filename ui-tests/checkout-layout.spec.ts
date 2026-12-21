import { test, expect, record } from "./fixtures";
test("checkout keeps one query before order information on phones and scales the desktop card and QR", async ({ page, manifest }, info) => {
  for (const [width, height] of [[360, 560], [390, 664], [320, 720], [390, 844], [430, 720], [768, 768], [1023, 768], [1024, 768], [1280, 800], [1920, 1080], [2560, 1440]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.goto(manifest.origin + manifest.checkouts.open!);
    const query = page.getByRole("button", { name: "我已付款，查询状态", exact: true });
    await expect(query).toBeVisible();
    await expect(query).toHaveCount(1);
    const bounds = await page.evaluate(() => {
      const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
      return { card: rect("[data-checkout-layout]"), amount: rect("[data-checkout-amount]"), qr: rect("[data-qr-image]"),
        actions: rect("[data-checkout-actions]"), summary: rect("[data-checkout-summary]") };
    });
    expect(bounds.qr.width).toBe(
      width! >= 1280
        ? 256
        : width! >= 1024
          ? 224
          : width! >= 768
            ? 200
            : Math.max(164, Math.min(height! - 368, 200)),
    );
    const alipayLaunch = page.locator("[data-alipay-launch]");
    await expect(page.locator("[data-checkout-qr-tools]")).toHaveCount(0);
    if (width! < 768) {
      await expect(alipayLaunch).toBeVisible();
      expect(bounds.amount.y).toBeLessThan(bounds.qr.y);
      expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.summary.y);
      if (width === 360 && height === 560 || width === 390 && height === 664) expect((await query.boundingBox())!.y + (await query.boundingBox())!.height).toBeLessThanOrEqual(height!);
    } else {
      await expect(alipayLaunch).toBeHidden();
      expect(bounds.summary.x).toBeLessThan(bounds.qr.x);
      expect(bounds.card.width).toBe(width!);
      expect(bounds.card.height).toBeGreaterThanOrEqual(height! - 1);
      expect(bounds.actions.y).toBeGreaterThanOrEqual(bounds.qr.bottom);
      expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.card.bottom + 1);
      expect(bounds.summary.y).toBeGreaterThanOrEqual(bounds.card.y - 1);
      expect(bounds.summary.bottom).toBeLessThanOrEqual(bounds.card.bottom + 1);
    }
    await record(page, info, bounds);
    await info.attach(`checkout-${width}-${height}`, { body: await page.screenshot(), contentType: "image/png" });
  }
  // Mobile receipt rows keep click-to-copy merchant order number flush with the right column without an extra copy icon button.
  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto(manifest.origin + manifest.checkouts.open!);
  await expect(page.getByRole("button", { name: "复制商家订单号" })).toHaveCount(0);
  const receipt = await page.evaluate(() => {
    const product = document.querySelector("[data-product-name]")!.getBoundingClientRect();
    const orderNo = document.querySelector("[data-merchant-order-no]")!.getBoundingClientRect();
    const orderRow = document.querySelector("[data-merchant-order-no]")!.closest(".checkout-receipt-row")!.getBoundingClientRect();
    const productRow = document.querySelector("[data-product-name]")!.closest(".checkout-receipt-row")!.getBoundingClientRect();
    const price = document.querySelector(".checkout-breakdown-row span:last-child")!.getBoundingClientRect();
    return {
      productRight: product.right,
      orderNoRight: orderNo.right,
      priceRight: price.right,
      productRowHeight: productRow.height,
      orderRowHeight: orderRow.height,
    };
  });
  expect(Math.abs(receipt.orderNoRight - receipt.productRight), JSON.stringify(receipt)).toBeLessThanOrEqual(1);
  expect(Math.abs(receipt.orderNoRight - receipt.priceRight), JSON.stringify(receipt)).toBeLessThanOrEqual(1);
  expect(Math.abs(receipt.orderRowHeight - receipt.productRowHeight), JSON.stringify(receipt)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 360, height: 560 });
  await page.goto(manifest.origin + manifest.checkouts.open!);
  const mobileQrTrigger = page.locator("[data-qr-trigger]");
  await mobileQrTrigger.click();
  const dialog = page.getByRole("dialog", { name: "付款二维码", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("p").filter({ hasText: "¥" })).toHaveCount(1);
  expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(528);
  const title = dialog.getByRole("heading", { name: "付款二维码", exact: true });
  const close = dialog.getByRole("button", { name: "关闭二维码", exact: true });
  const titleBox = (await title.boundingBox())!, closeBox = (await close.boundingBox())!;
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(closeBox.x);
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "保存二维码" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.png$/);
  await page.keyboard.press("Escape");
  await expect(mobileQrTrigger).toBeFocused();
});

test("short split checkouts keep payment actions reachable by page scrolling", async ({ page, manifest }) => {
  for (const [width, height] of [[768, 360], [844, 390], [1024, 460], [1280, 520]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(manifest.origin + manifest.checkouts.open!);
    const query = page.getByRole("button", { name: "我已付款，查询状态", exact: true });
    await expect(query).toBeVisible();
    // Programmatic focus can scroll a clipped panel that a buyer cannot scroll.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(query).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator("[data-qr-image]")).toBeInViewport({ ratio: 0.99 });
  }
});

test("the mobile receipt fits both sides of the old 32-character boundary", async ({ page, manifest }) => {
  const path = manifest.checkouts.open!;
  await page.setViewportSize({ width: 320, height: 568 });
  let number = "";
  await page.route("**" + path.replace("/checkout/", "/api/public/v1/checkouts/"), async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.merchant_order_no = number;
    await route.fulfill({ response, json: body });
  });
  for (const length of [28, 32, 33, 64]) {
    number = "W".repeat(length);
    await page.goto(manifest.origin + path);
    await page.clock.runFor(1_600);
    const copy = page.locator("[data-merchant-order-no]");
    await expect(copy).toHaveText(number);
    expect(await copy.evaluate((button) => {
      const row = button.closest(".checkout-receipt-row")!;
      const label = row.querySelector("dt")!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(button);
      const box = text.getBoundingClientRect();
      return (box.top >= label.bottom || box.left >= label.right) &&
        box.right <= row.getBoundingClientRect().right + 1;
    }), `receipt with ${length} characters`).toBe(true);
  }
});

test("checkout keeps one full-width Alipay action and the default checkout button height", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(manifest.origin + manifest.checkouts.open!);
  await expect(page.getByRole("button", { name: "复制应付金额" })).toHaveCount(0);
  const launch = page.locator("[data-alipay-launch]");
  const query = page.getByRole("button", { name: "我已付款，查询状态", exact: true });
  await expect(page.locator("[data-save-payment-qr]")).toBeHidden();
  await expect(launch).toBeVisible();
  await expect(query).toBeVisible();
  const alipayBox = (await launch.boundingBox())!;
  const queryBox = (await query.boundingBox())!;
  expect(alipayBox.width).toBe(queryBox.width);
  expect(alipayBox.height).toBe(36);
  expect(queryBox.height).toBe(36);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(launch).toBeHidden();
  await expect(query).toHaveCSS("height", "36px");
});

test("mobile checkout vertically centers not-found and terminal order states", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(manifest.origin + "/checkout/pct1_" + "A".repeat(43));
  await expect(page.getByRole("heading", { name: "找不到这个订单" })).toBeVisible();
  await expect(page.locator("header [data-checkout-status]")).toHaveText("订单不可用");
  const missingBox = (await page.locator("[data-checkout-layout]").boundingBox())!;
  const missingCenter = missingBox.y + missingBox.height / 2;
  expect(Math.abs(missingCenter - 844 / 2)).toBeLessThanOrEqual(16);

  const terminalPath = manifest.checkouts.expired ?? manifest.checkouts.confirmed;
  expect(terminalPath).toBeTruthy();
  await page.goto(manifest.origin + terminalPath!);
  await expect(page.locator('[data-checkout-layout][data-terminal-order="true"]')).toBeVisible();
  const paymentBox = (await page.locator("[data-checkout-payment]").boundingBox())!;
  const actionsBox = (await page.locator("[data-checkout-actions]").boundingBox())!;
  const noteLocator = page.locator("[data-checkout-terminal-note]");
  const summaryBox = (await page.locator("[data-checkout-summary]").boundingBox())!;
  const hasNote = await noteLocator.count() > 0;
  const heroBottom = hasNote
    ? (await noteLocator.boundingBox())!.y + (await noteLocator.boundingBox())!.height
    : actionsBox.y + actionsBox.height;
  const heroCenter = (paymentBox.y + heroBottom) / 2;
  expect(Math.abs(heroCenter - 844 / 2)).toBeLessThanOrEqual(16);
  if (hasNote) {
    const noteBox = (await noteLocator.boundingBox())!;
    expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(noteBox.y);
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(summaryBox.y);
  } else {
    expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(summaryBox.y);
  }
});

test("mobile checkout pins transient refresh warnings below the topbar without shifting the payment hero", async ({ page, manifest }) => {
  const apiPath = manifest.checkouts.open!.replace("/checkout/", "/api/public/v1/checkouts/");
  await page.route("**" + apiPath, route => route.abort("failed"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(manifest.origin + manifest.checkouts.open!);
  const headerBox = (await page.locator("header").boundingBox())!;
  const beforeHeading = (await page.locator("[data-status-heading]").boundingBox())!;
  await page.clock.runFor(1_600);
  const notice = page.locator(".checkout-notice-banner");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-variant", "warning");
  // The first warning and the paused checkout can paint on separate frames.
  await (await page.locator("[data-status-heading]").elementHandle()).waitForElementState("stable");
  const noticeBox = (await notice.boundingBox())!;
  const afterHeading = (await page.locator("[data-status-heading]").boundingBox())!;
  const cardBox = (await page.locator("[data-checkout-layout]").boundingBox())!;
  expect(noticeBox.y - (headerBox.y + headerBox.height)).toBeLessThanOrEqual(20);
  expect(noticeBox.y + noticeBox.height).toBeLessThan(cardBox.y);
  expect(Math.abs(afterHeading.y - beforeHeading.y)).toBeLessThanOrEqual(12);
});

test("desktop two-column terminal split keeps full-height divider and bottom-aligned left note", async ({ page, manifest }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const terminalPath = manifest.checkouts.expired ?? manifest.checkouts.closed;
  expect(terminalPath).toBeTruthy();
  await page.goto(manifest.origin + terminalPath!);
  const cardBox = (await page.locator("[data-checkout-layout]").boundingBox())!;
  const separatorBox = (await page.locator('[data-checkout-layout] [data-slot="separator"]').boundingBox())!;
  const summaryBox = (await page.locator("[data-checkout-summary]").boundingBox())!;
  const noteBox = (await page.locator("[data-checkout-terminal-note]").boundingBox())!;
  expect(cardBox.width).toBe(1440);
  expect(Math.abs(separatorBox.y - cardBox.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(separatorBox.y + separatorBox.height - (cardBox.y + cardBox.height))).toBeLessThanOrEqual(2);
  expect(summaryBox.x + summaryBox.width).toBeLessThanOrEqual(separatorBox.x + 1);
  expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(separatorBox.x + 1);
  expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(noteBox.y + 1);
  expect(Math.abs(noteBox.y + noteBox.height - (cardBox.y + cardBox.height))).toBeLessThanOrEqual(2);
});

test("desktop checkout renders card and compact layouts cleanly when configured", async ({ page, manifest }, info) => {
  const openUrl = manifest.origin + manifest.checkouts.open!;
  const apiPath = manifest.checkouts.open!.replace("/checkout/", "/api/public/v1/checkouts/");
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const layout of ["card", "compact"] as const) {
    const rewriteApi = async (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
      const response = await route.fetch();
      const headers: Record<string, string> = { ...response.headers(), date: new Date(manifest.epoch).toUTCString() };
      delete headers["content-length"];
      const body = (await response.text()).replace(/"desktop_layout":"split"/g, `"desktop_layout":"${layout}"`);
      await route.fulfill({ status: response.status(), headers, body });
    };

    await page.route("**" + apiPath, rewriteApi);
    try {
      await page.goto(openUrl);
      await page.clock.runFor(1_600);
      await expect(page.locator("[data-checkout-page]")).toHaveAttribute("data-desktop-layout", layout);
      // Wait for the new box before comparing it with its divider and content.
      await (await page.locator("[data-checkout-layout]").elementHandle()).waitForElementState("stable");

      const headerBox = (await page.locator("header").boundingBox())!;
      const cardBox = (await page.locator("[data-checkout-layout]").boundingBox())!;
      const qrBox = (await page.locator("[data-qr-image]").boundingBox())!;
      const actionsBox = (await page.locator("[data-checkout-actions]").boundingBox())!;
      const summaryBox = (await page.locator("[data-checkout-summary]").boundingBox())!;

      if (layout === "card") {
        expect(Math.abs(headerBox.width - cardBox.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(cardBox.y - (headerBox.y + headerBox.height))).toBeLessThanOrEqual(1);
        expect(summaryBox.x).toBeLessThan(qrBox.x);
        const separatorBox = (await page.locator('[data-checkout-layout] [data-slot="separator"]').boundingBox())!;
        expect(Math.abs(separatorBox.y - cardBox.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(separatorBox.y + separatorBox.height - (cardBox.y + cardBox.height))).toBeLessThanOrEqual(2);
        const noteBox = (await page.locator("[data-checkout-payment-instructions]").boundingBox())!;
        expect(noteBox.x).toBeGreaterThanOrEqual(summaryBox.x + summaryBox.width - 2);
        expect(noteBox.y).toBeGreaterThanOrEqual(qrBox.y + qrBox.height - 2);
        expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(actionsBox.y + 2);
      } else {
        expect(cardBox.width).toBeLessThanOrEqual(442);
        expect(qrBox.width).toBe(208);
        expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(summaryBox.y + 1);
        const sideInset = summaryBox.x - cardBox.x;
        const bottomInset = (cardBox.y + cardBox.height) - (summaryBox.y + summaryBox.height);
        expect(Math.abs(bottomInset - sideInset)).toBeLessThanOrEqual(2);
      }
      await expect(page.locator("[data-checkout-qr-tools]")).toHaveCount(0);
      await info.attach(`checkout-desktop-${layout}`, { body: await page.screenshot(), contentType: "image/png" });
    } finally {
      await page.unroute("**" + apiPath, rewriteApi);
    }
  }

  // Desktop click-to-zoom dialog with copy/save actions and right-click context menu (zero QR layout shift).
  await page.goto(openUrl);
  const qrTrigger = page.locator("[data-qr-trigger]");
  await expect(qrTrigger).toBeVisible();
  const mainQrBefore = (await page.locator("[data-qr-image]").boundingBox())!;
  await qrTrigger.click();
  const dialog = page.getByRole("dialog", { name: "付款二维码", exact: true });
  await expect(dialog).toBeVisible();
  const dialogQrBefore = (await dialog.locator("[data-qr-dialog-image]").boundingBox())!;
  await expect(dialog.getByRole("button", { name: "复制二维码" })).toBeVisible();
  const dialogDownloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "保存二维码" }).click();
  expect((await dialogDownloadPromise).suggestedFilename()).toMatch(/\.png$/);
  const dialogQrAfter = (await dialog.locator("[data-qr-dialog-image]").boundingBox())!;
  expect(Math.abs(dialogQrAfter.y - dialogQrBefore.y)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(dialogQrAfter.height - dialogQrBefore.height)).toBeLessThanOrEqual(0.5);
  await page.keyboard.press("Escape");
  await expect(qrTrigger).toBeFocused();

  // Desktop QR tools stay in the zoom dialog.
  await expect(page.locator("[data-checkout-qr-actions]")).toHaveCount(0);
  const mainQrAfter = (await page.locator("[data-qr-image]").boundingBox())!;
  expect(Math.abs(mainQrAfter.y - mainQrBefore.y)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(mainQrAfter.height - mainQrBefore.height)).toBeLessThanOrEqual(0.5);
});

test("mobile checkout upgrades to a direct alipays:// scheme link after payload sync", async ({ page, manifest }) => {
  const apiPath = manifest.checkouts.open!.replace("/checkout/", "/api/public/v1/checkouts/");
  await page.route("**" + apiPath, async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers(), date: new Date(manifest.epoch).toUTCString() };
    await route.fulfill({ response, headers });
  });
  await page.setViewportSize({ width: 360, height: 560 });
  await page.goto(manifest.origin + manifest.checkouts.open!);
  await expect(page.locator("[data-alipay-launch]")).toBeVisible();
  await page.clock.runFor(1_600);
  const mobileLaunch = page.locator("a[data-alipay-launch]");
  await expect(mobileLaunch).toBeVisible();
  await expect(mobileLaunch).toHaveAttribute(
    "href",
    /^alipays:\/\/platformapi\/startapp\?saId=10000007&qrcode=https%3A%2F%2Fqr\.alipay\.com%2F/,
  );
});

test.describe("mobile browsers without Alipay launch", () => {
  test.use({ userAgent: "Mozilla/5.0 (iPhone) Mobile MicroMessenger/8.0", hasTouch: true, isMobile: true });

  test("saves a payment QR directly without opening the zoom dialog", async ({ page, manifest }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await page.goto(manifest.origin + manifest.checkouts.open!);
    await expect(page.locator("[data-alipay-launch]")).toHaveCount(0);
    const save = page.getByRole("button", { name: "保存二维码", exact: true });
    await expect(save).toBeInViewport();
    const download = page.waitForEvent("download");
    await save.click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
