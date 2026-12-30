import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCheckoutController,
  retryDelay,
} from "../src/checkout/controller";
import { checkoutNotices } from "../src/checkout/payment-view";
import { getCheckoutMessages } from "../../src/shared/checkout-i18n";
import { useQrDownload } from "../src/checkout/use-qr-download";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import { resolveCheckoutDisplay } from "../../src/shared/checkout-display";
import * as alipayLaunch from "../src/checkout/alipay-launch";
import {
  checkoutMoney,
  checkoutCopy,
  parseCheckoutPayload,
  type CheckoutInitial,
  type CheckoutViewOrder,
} from "../../src/shared/checkout-view";
import { checkoutFixture } from "./checkout-fixture";

const epoch = Date.UTC(2026, 8, 16, 6);
let hidden = false,
  online = true;
const cleanups: Array<() => void> = [];

type InitialError = NonNullable<CheckoutInitial["initialError"]>;
type CheckoutDisplay = NonNullable<CheckoutViewOrder["display"]>;
type CheckoutVerification = NonNullable<CheckoutViewOrder["verification"]>;
type TerminalOrderStatus = "CONFIRMED" | "DISPUTED" | "CLOSED" | "EXPIRED";

function initial(overrides: Partial<CheckoutInitial> = {}): CheckoutInitial {
  const checkout = checkoutFixture(epoch, "pct1_test", {
    merchant_order_no: "preview-order",
    product_name: "测试商品",
    requested_amount_cents: 1000,
    payable_amount_cents: 1001,
    return_url: "https://shop.example.com/done",
  });
  return { ...checkout, ...overrides };
}

function initialWithExpiry(expiresInMs: number): CheckoutInitial {
  const value = initial();
  value.checkout!.checkout.expires_at = new Date(epoch + expiresInMs).toISOString();
  return value;
}

function errorInitial(
  status: InitialError["status"],
  error: Partial<Omit<InitialError, "status">> = {},
  overrides: Partial<CheckoutInitial> = {},
): CheckoutInitial {
  return initial({
    checkout: null,
    qrAvailable: false,
    initialError: {
      status,
      code: "unavailable",
      message: "unavailable",
      retryAfterSeconds: status === 404 ? null : 5,
      ...error,
    },
    ...overrides,
  });
}

function orderDisplay(overrides: Partial<CheckoutDisplay> = {}): CheckoutDisplay {
  return {
    name: "站点",
    help_url: null,
    show_product_name: true,
    ...overrides,
  };
}

function terminalOrder(
  status: TerminalOrderStatus,
  overrides: Partial<CheckoutViewOrder> = {},
): CheckoutViewOrder {
  const order = initial().checkout!;
  order.payment_instructions = null;
  if (status === "CONFIRMED" || status === "DISPUTED") {
    order.payment = { status, basis: "INFERRED", received_amount_cents: 1001 };
  } else {
    order.checkout = { ...order.checkout, status };
  }
  return { ...order, ...overrides };
}

function paidOrder(autoReturnSeconds?: number) {
  return terminalOrder(
    "CONFIRMED",
    autoReturnSeconds === undefined
      ? {}
      : { display: orderDisplay({ name: "星辰商店", auto_return_seconds: autoReturnSeconds }) },
  );
}

function alipayOrder() {
  const order = initial().checkout!;
  order.payment_instructions!.collection_code_payload = "https://qr.alipay.com/fkx12345";
  return order;
}

function renderCheckout(value = initial()) {
  return render(createElement(CheckoutApp, { initial: value }));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function trackSpy<T extends { mockRestore(): void }>(spy: T): T {
  cleanups.push(() => spy.mockRestore());
  return spy;
}

function mockReturnNavigation() {
  return trackSpy(
    vi.spyOn(alipayLaunch, "navigateToReturnUrl").mockImplementation(() => undefined),
  );
}

function mockClipboard(value: Partial<Clipboard>) {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value, configurable: true });
  cleanups.push(() => {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  });
}

function mockTextClipboard(writeText: Clipboard["writeText"] = vi.fn(async () => undefined)) {
  mockClipboard({ writeText });
  return writeText;
}

function mockExecCommand(implementation: Document["execCommand"] = () => true) {
  const original = Object.getOwnPropertyDescriptor(document, "execCommand");
  const execCommand = vi.fn<Document["execCommand"]>(implementation);
  Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
  cleanups.push(() => {
    if (original) Object.defineProperty(document, "execCommand", original);
    else Reflect.deleteProperty(document, "execCommand");
  });
  return execCommand;
}

function returnToCheckout(cause: "BFCache restore" | "tab switch") {
  if (cause === "BFCache restore") {
    act(dispatchPageHide);
    act(restorePage);
  } else {
    act(() => setHidden(true));
    act(() => setHidden(false));
  }
}

function mockQrCanvas(imageSmoothingEnabled: boolean, toBlob: HTMLCanvasElement["toBlob"]) {
  const context = {
    imageSmoothingEnabled,
    fillStyle: "",
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
  trackSpy(
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    ),
  );
  trackSpy(vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(toBlob));
  return context;
}

function setOnline(next: boolean) {
  online = next;
  window.dispatchEvent(new Event(next ? "online" : "offline"));
}

function setHidden(next: boolean) {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function dispatchPageHide() {
  window.dispatchEvent(new Event("pagehide"));
}

function restorePage() {
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
}

function response(order: CheckoutViewOrder = initial().checkout!) {
  return new Response(JSON.stringify({ data: order }), {
    headers: {
      "content-type": "application/json",
      date: new Date(Date.now()).toUTCString(),
    },
  });
}

function statusResponse(status: number, retryAfter?: string) {
  return new Response("", {
    status,
    ...(retryAfter === undefined ? {} : { headers: { "retry-after": retryAfter } }),
  });
}

function verificationResponse(
  state: CheckoutVerification["state"],
  retryAfterSeconds: number,
  extra: Partial<Omit<CheckoutVerification, "state" | "retry_after_seconds">> = {},
) {
  return response({
    ...initial().checkout!,
    verification: {
      id: "test-check",
      state,
      requested_at: new Date(epoch).toISOString(),
      retry_after_seconds: retryAfterSeconds,
      ...extra,
    },
  });
}

function stubFetch(factory?: () => Response | Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  if (factory) fetch.mockImplementation(async () => factory());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function stubFetchSequence(
  queued: Array<Response | Promise<Response>>,
  fallback?: () => Response | Promise<Response>,
) {
  const fetch = stubFetch(fallback);
  for (const next of queued) {
    fetch.mockImplementationOnce(() => Promise.resolve(next));
  }
  return fetch;
}

function controller(value = initial()) {
  const result = createCheckoutController(value);
  cleanups.push(result.start());
  return result;
}

function notices(view: ReturnType<typeof controller>) {
  return checkoutNotices(view.getSnapshot(), getCheckoutMessages("zh-CN"));
}

function pendingFetch() {
  let finish!: (response: Response) => void;
  const fetch = vi.fn(
    (_url: URL, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return {
    fetch,
    finish: (res: Response) => finish(res),
    settle: async (res: Response) => {
      await act(async () => {
        finish(res);
        await Promise.resolve();
      });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "performance",
    ],
  });
  vi.setSystemTime(epoch);
  hidden = false;
  online = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  stubFetch(() => response());
});
afterEach(() => {
  cleanups.splice(0).reverse().forEach((dispose) => dispose());
});
describe("checkout payment layout", () => {
  it("keeps click-to-zoom QR trigger without the removed inline toolbar, album guide or repeated payment warning", () => {
    const { container } = renderCheckout();
    expect(container.querySelector("[data-checkout-qr-tools]")).toBeNull();
    const trigger = container.querySelector("[data-qr-trigger]") as HTMLElement;
    expect(trigger).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "保存二维码" })).toBeVisible();
    expect(
      screen.queryByText(/请支付准确金额，勿修改尾数|含订单识别加价金额/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("保存二维码 → 支付宝扫一扫 → 相册识别"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("已付款请勿重复支付。")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /返回商家/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "商家帮助" }),
    ).not.toBeInTheDocument();
  });

  it("renders no payment controls or frozen timer without running client effects", () => {
    const html = renderToString(
      createElement(CheckoutApp, { initial: initial() }),
    );
    expect(html).not.toMatch(
      /data-qr-image|data-countdown|放大二维码|保存二维码/,
    );
    expect(html).toContain("正在加载收银台…");
    expect(html).toContain("页面正在准备中，请稍候；如长时间未显示二维码，请刷新页面或更换浏览器打开");
    expect(html).toContain('href="/checkout/pct1_test"');
    expect(html).toContain("data-checkout-reload");
    expect(html).toContain("刷新页面");
  });

  it("never publishes an unguarded payable snapshot during a delayed startup", () => {
    const value = initialWithExpiry(1000);
    vi.spyOn(performance, "now").mockReturnValue(5000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { responseStart: 0 },
    ] as unknown as PerformanceNavigationTiming[]);
    const controller = createCheckoutController(value);
    const states: Array<{ initialized: boolean; suspended: boolean }> = [];
    const unsubscribe = controller.subscribe(() =>
      states.push(controller.getSnapshot()),
    );
    expect(controller.getServerSnapshot().initialized).toBe(false);
    const stop = controller.start();
    expect(controller.getSnapshot().initialized).toBe(true);
    expect(controller.getSnapshot().suspended).toBe(true);
    expect(states.some((state) => state.initialized && !state.suspended)).toBe(
      false,
    );
    stop();
    expect(controller.getSnapshot().initialized).toBe(false);
    unsubscribe();
  });

  it("keeps the page stable on identical polls but publishes fresh payment instructions", async () => {
    const value = initialWithExpiry(90_000);
    const order = value.checkout!;
    stubFetch(() => response(order));
    const view = controller(value);
    await view.refresh();
    const first = view.getViewSnapshot();
    const original = view.getSnapshot();

    await vi.advanceTimersByTimeAsync(1000);
    await view.refresh();
    expect(view.getSnapshot().now).toBeGreaterThan(original.now);
    expect(view.getViewSnapshot()).toBe(first);

    stubFetch(() => response({
      ...order,
      payment_instructions: { ...order.payment_instructions!, payable_amount_cents: 1050 },
    }));
    await view.refresh();
    expect(view.currentPayment()?.payable_amount_cents).toBe(1050);
    expect(view.getViewSnapshot().order?.payment_instructions).toEqual(view.currentPayment());

    const beforeUrgency = view.getViewSnapshot();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(view.getViewSnapshot()).not.toBe(beforeUrgency);
    expect(view.getViewSnapshot().suspended).toBe(false);
  });

  it("places the heading and amount before the QR, with breakpoint-specific status countdowns", () => {
    const { container } = renderCheckout();
    const brand = container.querySelector("[data-brand=alipay]")!;
    const amount = container.querySelector<HTMLElement>(
      "[data-payable-amount]",
    )!;
    const qr = container.querySelector("[data-qr-image]")!;
    expect(
      brand.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      amount.compareDocumentPosition(qr) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(container.querySelector("[data-amount-label]")).toHaveTextContent(
      /^应付金额$/,
    );
    const amountRow = container.querySelector("[data-checkout-amount]");
    expect(amountRow).toContainElement(amount);
    expect(amountRow).toContainElement(
      container.querySelector("[data-amount-label]"),
    );
    expect(amountRow).toHaveClass(
      "flex", "flex-wrap", "items-baseline", "justify-center",
    );
    expect(amountRow).not.toHaveClass("flex-col");
    expect(screen.queryByText(/请勿修改|扫码付款/)).not.toBeInTheDocument();
    const payment = container.querySelector("[data-checkout-payment]") as HTMLElement;
    const summary = screen.getByRole("region", { name: "订单信息" });
    const timer = within(payment).getByRole("timer");
    expect(timer.closest("[data-checkout-status]")).not.toBeNull();
    expect(within(summary).queryByRole("timer")).toBeNull();
    expect(container.querySelectorAll("[data-countdown]")).toHaveLength(1);
    expect(timer).toHaveTextContent("剩余 01:00");
    expect(timer).toHaveAttribute(
      "dateTime",
      initial().checkout!.checkout.expires_at,
    );
    expect(timer.closest('[data-slot="badge"]')).toHaveTextContent("待付款");
    expect(timer).toHaveAttribute("aria-live", "off");
  });
  it("updates the header countdown without announcing each second or replacing its badge", async () => {
    renderCheckout();
    const timer = screen.getByRole("timer");
    const badge = timer.closest('[data-slot="badge"]');
    await advance(1000);
    const updatedTimer = screen.getByRole("timer");
    expect(updatedTimer).toBe(timer);
    expect(timer.closest('[data-slot="badge"]')).toBe(badge);
    expect(timer).toHaveTextContent("剩余 00:59");
    expect(timer).toHaveAttribute("aria-live", "off");
    expect(
      screen.getAllByRole("status").some((status) => status.contains(timer)),
    ).toBe(false);
  });
  it("keeps the header and enlarged QR on the same clock across the warning threshold", async () => {
    pendingFetch();
    const { container } = renderCheckout(initialWithExpiry(62000));
    const timer = screen.getByRole("timer");
    const badge = timer.closest('[data-slot="badge"]');
    fireEvent.click(container.querySelector("[data-qr-trigger]")!);
    const enlarged = within(screen.getByRole("dialog")).getByRole("timer");
    for (const next of ["01:01", "01:00", "00:59", "00:58"]) {
      await advance(1000);
      expect(timer).toHaveTextContent("剩余 " + next);
      expect(enlarged).toHaveTextContent(timer.textContent!);
      expect(badge?.hasAttribute("data-countdown-urgent")).toBe(next.startsWith("00:"));
    }
  });
  it("keeps the hour segment for payment windows longer than one hour", () => {
    renderCheckout(initialWithExpiry(3661000));
    expect(screen.getByRole("timer")).toHaveTextContent("剩余 01:01:01");
  });
  it("replaces the countdown with state confirmation and removes the QR at local expiry", async () => {
    pendingFetch();
    const { container } = renderCheckout(initialWithExpiry(1000));
    expect(screen.getByRole("timer")).toHaveTextContent("剩余 00:01");
    await advance(1000);
    expect(screen.queryAllByRole("timer")).toHaveLength(0);
    expect(container.querySelectorAll("[data-countdown]")).toHaveLength(0);
    const badges = container.querySelectorAll(
      '[data-checkout-status] [data-slot="badge"]',
    );
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("等待状态确认");
    expect(container.querySelector("[data-qr-image]")).toBeNull();
  });
  it.each(["CONFIRMED", "DISPUTED", "CLOSED", "EXPIRED"] as const)(
    "does not retain a payment countdown after a %s response",
    async (status) => {
      const { finish } = pendingFetch();
      const { container } = renderCheckout();
      expect(screen.getAllByRole("timer")).toHaveLength(1);
      const order = terminalOrder(status);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
        finish(response(order));
      });
      expect(screen.queryAllByRole("timer")).toHaveLength(0);
      expect(container.querySelectorAll("[data-countdown]")).toHaveLength(0);
      expect(container.querySelector("[data-qr-image]")).toBeNull();
      const badges = container.querySelectorAll(
        '[data-checkout-status] [data-slot="badge"]',
      );
      expect(badges).toHaveLength(0);
      expect(container.querySelector("[data-status-heading]")).toHaveTextContent(checkoutCopy[status].heading);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000);
        finish(statusResponse(503));
      });
      expect(container.querySelector("[data-status-heading]")).toHaveTextContent(checkoutCopy.UNAVAILABLE.heading);
      expect(container.querySelector("[data-qr-image]")).toBeNull();
      const amount = container.querySelector("[data-payable-amount]");
      if (status === "CONFIRMED") {
        expect(amount).toHaveTextContent("¥10.01");
        expect(container.querySelector("[data-amount-label]")).toHaveTextContent("实付金额");
      } else {
        expect(amount).toBeNull();
      }
    },
  );
});

describe("checkout desktop composition", () => {
  it("separates the payment area from one order summary and its actions", () => {
    const { container } = renderCheckout();
    const payment = container.querySelector("[data-checkout-payment]")!;
    const summary = screen.getByRole("region", { name: "订单信息" });
    expect(payment).toContainElement(
      container.querySelector("[data-qr-image]"),
    );
    expect(payment).toContainElement(
      container.querySelector("[data-payable-amount]"),
    );
    expect(within(summary).getByText("测试商品")).toBeInTheDocument();
    expect(payment.querySelector("[data-checkout-mobile-order]")).toHaveTextContent("测试商品#preview-order");
    expect(summary).toContainElement(screen.getByText("preview-order"));
    expect(
      screen.queryByRole("button", { name: "复制商家订单号" }),
    ).not.toBeInTheDocument();
    expect(container.querySelector("[data-checkout-actions]")).toContainElement(
      screen.getByRole("button", { name: "我已付款，查询状态" }),
    );
    expect(payment).not.toContainElement(summary);
    expect(container.querySelectorAll("[data-qr-image]")).toHaveLength(1);
    expect(container.querySelectorAll("[data-payable-amount]")).toHaveLength(1);
    expect(payment.querySelectorAll("[data-countdown]")).toHaveLength(1);
    expect(summary.querySelectorAll("[data-countdown]")).toHaveLength(0);
    expect(container.querySelectorAll("[data-countdown]")).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "我已付款，查询状态" }),
    ).toHaveLength(1);
  });
  it("keeps one request across resizes and lets a buyer return to the QR after a mistaken click", async () => {
    const { fetch: read, settle } = pendingFetch();
    const { container } = renderCheckout();
    const qr = container.querySelector("[data-qr-image]");
    const query = screen.getByRole("button", { name: "我已付款，查询状态" });
    fireEvent(window, new Event("resize"));
    expect(container.querySelector("[data-qr-image]")).toBe(qr);
    fireEvent.click(query);
    fireEvent(window, new Event("resize"));
    expect(container.querySelector("[data-qr-image]")).toBeNull();
    expect(screen.getByRole("button", { name: "刷新付款状态" })).toBe(query);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await settle(response());
    expect(container.querySelector("[data-checkout-actions]")).toContainElement(
      screen.getByText("付款结果同步中，页面会自动刷新，请勿重复付款。"),
    );
    fireEvent.click(screen.getByRole("button", { name: "还没付款，返回付款码" }));
    expect(container.querySelector("[data-qr-image]")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("shows the confirmed return action and removes the QR and countdown", async () => {
    const { finish } = pendingFetch();
    const { container } = renderCheckout();
    const paid = paidOrder();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
      finish(response(paid));
    });
    expect(container.querySelector("[data-checkout-actions]")).toContainElement(
      screen.getByRole("link", { name: "返回商家" }),
    );
    expect(container.querySelector("[data-qr-image]")).toBeNull();
    expect(container.querySelector("[data-countdown]")).toBeNull();
  });
  it.each([404, 429, 503] as const)(
    "uses a compact error view without an empty summary for a %i response",
    (status) => {
      const { container } = renderCheckout(errorInitial(status));
      expect(
        screen.queryByRole("region", { name: "订单信息" }),
      ).not.toBeInTheDocument();
      expect(container.querySelector("[data-checkout-layout]")).toHaveAttribute(
        "data-has-order",
        "false",
      );
      expect(container.querySelector("[data-qr-image]")).toBeNull();
      expect(container.querySelector("[data-payable-amount]")).toBeNull();
    },
  );
});

describe("checkout compact QR and page shell", () => {
  it("uses the complete server QR without a second padded border in either view", async () => {
    const { container } = renderCheckout();
    const image = container.querySelector("[data-qr-image]")!;
    const extraPadding = /(?:^|\s)(?:[\w-]+:)*p(?:[xytrblse])?-\S+/;
    expect(image.getAttribute("class")).not.toMatch(extraPadding);
    fireEvent.click(container.querySelector("[data-qr-trigger]")!);
    await act(async () => {
      await import("../src/checkout/CheckoutQrDialog");
    });
    const dialog = screen.getByRole("dialog");
    const expanded = document.querySelector("[data-qr-dialog-image]")!;
    expect(expanded.getAttribute("class")).not.toMatch(extraPadding);
    expect(expanded).toHaveAttribute("src", image.getAttribute("src"));
    expect(dialog).toHaveTextContent("¥10.01");
  });
  it("centers an intrinsic-height checkout between flexible page tracks without fixing its position", () => {
    const { container } = renderCheckout();
    const page = container.querySelector("[data-checkout-page]");
    expect(page).toHaveClass(
      "grid",
      "min-h-svh",
      "grid-rows-[1fr_auto_1fr]",
    );
    expect(page).not.toHaveClass("h-svh");
    expect(container.querySelector("[data-checkout-layout]")).toHaveClass("shrink-0");
    expect(screen.getByRole("banner")).toHaveClass("self-start");
    expect(screen.getByRole("main")).not.toHaveClass("flex-1");
    expect(container.querySelector("[data-checkout-layout]")).not.toHaveClass(
      "fixed",
      "absolute",
    );
  });
});

describe("checkout compact order summary", () => {
  it.each([true, false])(
    "keeps one natural-flow action group when product visibility is %s",
    (showProductName) => {
      const { container } = renderCheckout(initial({ showProductName }));
      const summary = screen.getByRole("region", { name: "订单信息" });
      const actions = container.querySelector("[data-checkout-actions]");
      expect(actions).not.toHaveClass("mt-auto");
      expect(actions).toHaveClass("md:col-start-3", "md:row-start-3");
      expect(
        container.querySelectorAll("[data-checkout-actions]"),
      ).toHaveLength(1);
      expect(actions!.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(actions).toContainElement(
        screen.getByRole("button", { name: "我已付款，查询状态" }),
      );
      expect(summary.querySelectorAll("dt")).toHaveLength(
        showProductName ? 2 : 1,
      );
      expect(container.querySelectorAll("[data-product-name]")).toHaveLength(
        showProductName ? 1 : 0,
      );
      expect(container.querySelectorAll("[data-brand=alipay]")).toHaveLength(1);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    },
  );
});

describe("checkout controller", () => {
  it.each([429, 503] as const)(
    "preserves hidden product names when the initial %i page recovers",
    async (status) => {
      const { container } = renderCheckout(
        errorInitial(
          status,
          { code: "temporarily_unavailable", message: "wait", retryAfterSeconds: 1 },
          { showProductName: false },
        ),
      );
      expect(container.querySelector("[data-qr-image]")).toBeNull();
      await advance(2500);
      expect(fetch).toHaveBeenCalled();
      expect(container.querySelector("[data-qr-image]")).not.toBeNull();
      expect(
        container.querySelector("[data-payable-amount]"),
      ).toHaveTextContent("¥10.01");
      expect(container.querySelector("[data-product-name]")).toBeNull();
      expect(screen.queryByText("测试商品")).not.toBeInTheDocument();
    },
  );
  it("keeps the product name hidden after a public polling response and retains the payment amount", async () => {
    const { container } = renderCheckout(initial({ showProductName: false }));
    expect(container.querySelector("[data-product-name]")).toBeNull();
    expect(container.querySelector("[data-brand=alipay]")).not.toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(fetch).toHaveBeenCalled();
    expect(container.querySelector("[data-product-name]")).toBeNull();
    expect(screen.queryByText("测试商品")).not.toBeInTheDocument();
    expect(container.querySelector("[data-payable-amount]")).toHaveTextContent(
      "¥10.01",
    );
    expect(container.querySelector("footer")).toBeNull();
  });
  it("does not extend a payment window while the client bundle loads", () => {
    vi.advanceTimersByTime(61000);
    const view = controller();
    expect(view.getSnapshot().suspended).toBe(true);
    expect(view.getSnapshot().now).toBeGreaterThanOrEqual(epoch + 61000);
  });
  it.each([-86400000, 86400000])(
    "uses server time despite a client clock offset of %i",
    (offset) => {
      vi.setSystemTime(epoch + offset);
      const view = controller();
      expect(view.getSnapshot().now).toBe(epoch);
      expect(view.getSnapshot().suspended).toBe(false);
    },
  );
  it("expires after OS suspension even when the performance clock stops", () => {
    const view = controller();
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.setSystemTime(epoch + 61000);
    vi.advanceTimersByTime(1000);
    expect(view.getSnapshot().suspended).toBe(true);
  });
  it("coalesces repeated manual checks into one request", async () => {
    const pending = pendingFetch();
    const view = controller();
    const first = view.refresh(true);
    await view.refresh(true);
    await view.refresh();
    expect(pending.fetch).toHaveBeenCalledOnce();
    pending.finish(response());
    await first;
    expect(notices(view).feedback).toBe(
      "付款结果同步中，页面会自动刷新，请勿重复付款。",
    );
  });
  it("requires a fresh order before starting payment in a background tab", async () => {
    hidden = true;
    const pending = pendingFetch();
    const view = controller();
    setHidden(false);
    expect(pending.fetch).toHaveBeenCalledOnce();
    expect(view.getSnapshot().qrAvailable).toBe(false);
    pending.finish(response());
    await view.ensureLatest();
    expect(view.getSnapshot().qrAvailable).toBe(true);
  });
  it.each(["offline", "hidden", "pagehide"])(
    "aborts an active request and rejects its late result on %s",
    async (event) => {
      const pending = pendingFetch();
      const view = controller();
      const request = view.refresh();
      const signal = pending.fetch.mock.calls[0]![1]!.signal!;
      if (event === "offline") setOnline(false);
      else if (event === "hidden") setHidden(true);
      else dispatchPageHide();
      expect(signal.aborted).toBe(true);
      pending.finish(
        response({ ...initial().checkout!, product_name: "stale" }),
      );
      await request;
      expect(view.getSnapshot().order?.product_name).toBe("测试商品");
    },
  );
  it("counts time spent in BFCache before showing any payment entry", async () => {
    pendingFetch();
    const view = controller();
    dispatchPageHide();
    expect(view.getSnapshot().initialized).toBe(false);
    const states: Array<{ initialized: boolean; suspended: boolean }> = [];
    const unsubscribe = view.subscribe(() => states.push(view.getSnapshot()));
    await vi.advanceTimersByTimeAsync(61000);
    restorePage();
    expect(view.getSnapshot().suspended).toBe(true);
    expect(view.getSnapshot().initialized).toBe(true);
    expect(states.some((state) => state.initialized && !state.suspended)).toBe(
      false,
    );
    unsubscribe();
  });
  it("keeps a single polling lifetime and ignores disposal from an earlier mount", async () => {
    const view = createCheckoutController(initial());
    const first = view.start();
    const stop = view.start();
    stop();
    restorePage();
    await vi.advanceTimersByTimeAsync(3000);
    expect(view.getSnapshot().initialized).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    cleanups.push(view.start());
    first();
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps the rate limit notice and deadline while restoring a cached page", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(statusResponse(429, "30"));
    const view = controller();
    await view.refresh();
    const { message, retryAt } = view.getSnapshot();
    expect(message).toBe("rateLimited");
    expect(notices(view).message).toContain("过于频繁");
    dispatchPageHide();
    await vi.advanceTimersByTimeAsync(1000);
    restorePage();
    expect(view.getSnapshot()).toMatchObject({ message, retryAt, qrAvailable: false });
    await vi.advanceTimersByTimeAsync(28_999);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.getSnapshot()).toMatchObject({ message: "", retryAt: 0, qrAvailable: true });
  });
  it("slows recurring 429s on a shared connection and resumes normal polling after success", async () => {
    const fetch = stubFetchSequence(
      [statusResponse(429, "1"), statusResponse(429, "1")],
      () => response(),
    );
    const view = controller();
    await view.refresh();
    const first = view.getSnapshot().retryAt - epoch;
    expect(first).toBeGreaterThanOrEqual(2500);
    expect(first).toBeLessThan(3250);
    await vi.advanceTimersByTimeAsync(1000);
    await view.refresh(true);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(first - 1000);
    const second = view.getSnapshot().retryAt - Date.now();
    expect(second).toBeGreaterThanOrEqual(5000);
    await vi.advanceTimersByTimeAsync(second);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(view.getSnapshot().retryAt).toBe(0);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it("publishes the retry boundary without invalidating the page on every clock tick", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = stubFetchSequence([statusResponse(429, "10"), pending.promise]);
    const view = controller(initialWithExpiry(90_000));
    await view.refresh();
    const waiting = view.getViewSnapshot();
    await vi.advanceTimersByTimeAsync(9999);
    expect(fetch).toHaveBeenCalledOnce();
    expect(view.getSnapshot().now).toBeGreaterThan(waiting.now);
    expect(view.getViewSnapshot()).toBe(waiting);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(waiting.retryPending).toBe(true);
    expect(view.getViewSnapshot().retryPending).toBe(false);
    pending.resolve(response());
    await view.ensureLatest();
    expect(view.getViewSnapshot().qrAvailable).toBe(true);
  });

  it("keeps rate-limit notice and backoff across offline, hidden-online and BFCache restore", async () => {
    const fetch = stubFetchSequence([statusResponse(429, "1"), statusResponse(429, "1")]);
    const view = controller();
    await view.refresh();
    const first = view.getSnapshot().retryAt;
    setOnline(false);
    setOnline(true);
    expect(view.getSnapshot()).toMatchObject({ message: "rateLimited", retryAt: first });
    setHidden(true);
    setOnline(true);
    setHidden(false);
    expect(view.getSnapshot()).toMatchObject({ message: "rateLimited", retryAt: first });
    setOnline(false);
    dispatchPageHide();
    online = true;
    restorePage();
    expect(view.getSnapshot()).toMatchObject({ message: "rateLimited", retryAt: first });
    await vi.advanceTimersByTimeAsync(first - Date.now());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.getSnapshot().retryAt - Date.now()).toBeGreaterThanOrEqual(5000);
  });

  it("retains a retry-after deadline across offline/online transitions", async () => {
    const fetch = stubFetch(() => statusResponse(429, "10"));
    const view = controller();
    await view.refresh();
    setOnline(false);
    setOnline(true);
    await vi.advanceTimersByTimeAsync(9999);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["manual", "visibility", "online", "bfcache"] as const)(
    "keeps a 503 Retry-After deadline across %s refreshes",
    async (cause) => {
      const fetch = stubFetchSequence([statusResponse(503, "10")], () => response());
      const view = controller();
      await view.refresh();
      if (cause === "manual") await view.refresh(true);
      if (cause === "visibility") {
        setHidden(true);
        setHidden(false);
      }
      if (cause === "online") {
        setOnline(false);
        setOnline(true);
      }
      if (cause === "bfcache") {
        dispatchPageHide();
        restorePage();
      }
      await vi.advanceTimersByTimeAsync(9999);
      expect(fetch).toHaveBeenCalledOnce();
      expect(view.getSnapshot()).toMatchObject({
        visual: "UNAVAILABLE",
        qrAvailable: false,
        retryAt: epoch + 10000,
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(view.getSnapshot()).toMatchObject({
        visual: "UNPAID",
        retryAt: 0,
      });
    },
  );
  it("waits before retrying an initial route-level rate limit", async () => {
    const fetch = vi.mocked(globalThis.fetch);
    const view = controller(
      errorInitial(429, { code: "limited", message: "wait" }),
    );
    await view.refresh(true);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("closes payment on a service failure and only restores it from a fresh server response", async () => {
    stubFetchSequence([statusResponse(503), response()]);
    const view = controller();
    await view.refresh();
    expect(view.getSnapshot()).toMatchObject({
      visual: "UNAVAILABLE",
      qrAvailable: false,
    });
    await view.refresh();
    expect(view.getSnapshot()).toMatchObject({
      visual: "UNPAID",
      qrAvailable: true,
      suspended: false,
    });
  });
  it("clears stale retry feedback when the next automatic status check succeeds", async () => {
    const fetch = stubFetchSequence([statusResponse(500), statusResponse(500), response()]);
    const view = controller();
    await view.refresh();
    await view.refresh(true);
    expect(fetch.mock.calls[1]?.[1]?.method).toBe("GET");
    expect(view.getSnapshot().qrAvailable).toBe(false);
    await view.refresh();
    expect(view.getSnapshot()).toMatchObject({ qrAvailable: true, reviewing: false, feedback: "", message: "" });
  });
  it("can show a late confirmed payment without reopening payment instructions", async () => {
    const value = initial();
    stubFetch(() => response(paidOrder()));
    const view = controller(value);
    await vi.advanceTimersByTimeAsync(61000);
    await view.refresh(true);
    expect(view.getSnapshot()).toMatchObject({
      visual: "CONFIRMED",
      order: { payment_instructions: null },
    });
  });
  it.each([false, true])(
    "makes a final 404 inert across browser events (initial=%s)",
    async (fromStart) => {
      const fetch = stubFetch(() => statusResponse(404));
      const view = controller(
        fromStart
          ? errorInitial(404, { code: "missing", message: "missing" }, { apiUrl: "", qrUrl: "" })
          : initial(),
      );
      if (!fromStart) await view.refresh();
      const count = fetch.mock.calls.length;
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
      restorePage();
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(120000);
      await view.refresh(true);
      expect(fetch).toHaveBeenCalledTimes(count);
      expect(view.getSnapshot()).toMatchObject({
        visual: "NOT_FOUND",
        order: null,
        qrAvailable: false,
        message: "",
      });
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("drops requests after unmount and aborts their signal", async () => {
    const pending = pendingFetch();
    const view = createCheckoutController(initial());
    const dispose = view.start();
    const request = view.refresh();
    dispose();
    expect(pending.fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    pending.finish(response());
    await request;
    expect(view.getSnapshot().busy).toBe(false);
  });
  it("rejects malformed currency data and strips all admin-only properties", () => {
    const order = initial().checkout!;
    expect(
      parseCheckoutPayload({
        data: { ...order, refund_mark: { note: "private" }, note: "private" },
      }),
    ).toEqual(order);
    expect(() =>
      parseCheckoutPayload({ data: { ...order, requested_amount_cents: 1.5 } }),
    ).toThrow();
    expect(checkoutMoney(1)).toBe("¥0.01");
    expect(checkoutMoney(100000001)).toBe("¥1,000,000.01");
  });
  it("parses both forms of Retry-After without unbounded retry loops", () => {
    expect(retryDelay("5", 1000)).toBe(5000);
    expect(retryDelay(new Date(epoch + 10000).toUTCString(), 1000, epoch)).toBe(
      10000,
    );
    expect(retryDelay("invalid", 2000)).toBe(2000);
    expect(retryDelay("99999", 1000)).toBe(60000);
  });
});
function prepareDownload(value = initial()) {
  const callbacks: BlobCallback[] = [];
  const context = mockQrCanvas(true, (callback) => {
    callbacks.push(callback);
  });
  const create = vi.fn(() => "blob:" + location.origin + "/synthetic"),
    revoke = vi.fn();
  const ActualURL = globalThis.URL;
  vi.stubGlobal(
    "URL",
    class extends ActualURL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const click = trackSpy(
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}),
  );
  const view = renderCheckout(value);
  const image = screen.getByAltText("用于支付此订单的支付宝付款二维码");
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    naturalWidth: { configurable: true, value: 256 },
  });
  function openDialog() {
    fireEvent.click(document.querySelector("[data-qr-trigger]")!);
  }
  function startSave() {
    openDialog();
    fireEvent.click(screen.getByRole("button", { name: "保存二维码" }));
  }
  function resolvePng(blob: Blob | null = new Blob(["png"], { type: "image/png" })) {
    act(() => callbacks[0]!(blob));
  }
  return { ...view, callbacks, context, create, revoke, click, image, openDialog, startSave, resolvePng };
}
describe("checkout shadcn view and PNG lifecycle", () => {
  it.each([
    ["UNPAID", "secondary"], ["CONFIRMED", null], ["DISPUTED", null],
    ["CLOSED", null], ["EXPIRED", null], ["NOT_FOUND", "destructive"],
    ["RATE_LIMITED", "secondary"], ["UNAVAILABLE", "secondary"],
  ] as const)("shows a single terminal status or the appropriate live badge for %s", (visual, variant) => {
    const value = initial();
    if (["NOT_FOUND", "RATE_LIMITED", "UNAVAILABLE"].includes(visual)) {
      value.checkout = null;
      value.initialError = { status: visual === "NOT_FOUND" ? 404 : visual === "RATE_LIMITED" ? 429 : 503, code: visual, message: "测试状态", retryAfterSeconds: 60 };
    } else if (visual === "CONFIRMED" || visual === "DISPUTED") {
      value.checkout!.payment.status = visual;
      value.checkout!.payment.received_amount_cents = 1001;
      value.checkout!.payment_instructions = null;
    } else if (visual === "CLOSED" || visual === "EXPIRED") value.checkout!.checkout.status = visual;
    const { container } = renderCheckout(value);
    const badge = container.querySelector('[data-slot="badge"]');
    if (variant) {
      expect(badge).toHaveAttribute("data-variant", variant);
      expect(badge).toHaveTextContent(checkoutCopy[visual].badge);
    } else {
      expect(badge).toBeNull();
      expect(container.querySelector("[data-status-heading]")).toHaveTextContent(checkoutCopy[visual].heading);
      expect(container.querySelector(".checkout-state-icon")).toBeVisible();
    }
    expect(Boolean(container.querySelector("[data-qr-image]"))).toBe(visual === "UNPAID");
  });
  it("exports the displayed same-origin QR as a white-backed PNG without another request", () => {
    const view = prepareDownload();
    view.startSave();
    expect(view.context.fillStyle).toBe("#ffffff");
    expect(view.context.fillRect).toHaveBeenCalledWith(0, 0, 1024, 1024);
    expect(view.context.imageSmoothingEnabled).toBe(false);
    expect(view.context.drawImage).toHaveBeenCalledWith(
      view.image,
      0,
      0,
      1024,
      1024,
    );
    view.resolvePng();
    expect(view.create).toHaveBeenCalledOnce();
    expect(view.click).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["hidden", "pagehide", "expired", "unmount"])(
    "discards a late PNG result after %s",
    async (cause) => {
      const view = prepareDownload();
      view.startSave();
      if (cause === "hidden") act(() => setHidden(true));
      else if (cause === "pagehide") act(() => dispatchPageHide());
      else if (cause === "unmount") view.unmount();
      else {
        stubFetch(() => new Promise<Response>(() => {}));
        await advance(61000);
        expect(
          screen.queryByAltText("用于支付此订单的支付宝付款二维码"),
        ).not.toBeInTheDocument();
      }
      view.resolvePng();
      expect(view.create).not.toHaveBeenCalled();
      expect(view.click).not.toHaveBeenCalled();
    },
  );
  it("keeps the QR failure visible across polling and mounts a new image on retry", async () => {
    const view = prepareDownload();
    fireEvent.error(view.image);
    expect(screen.getByText("二维码加载失败")).toBeVisible();
    await advance(1500);
    expect(screen.getByText("二维码加载失败")).toBeVisible();
    expect(view.image).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载二维码" }));
    const retriedImage = screen.getByAltText("用于支付此订单的支付宝付款二维码");
    expect(retriedImage).not.toBe(view.image);
    expect(retriedImage.getAttribute("src")).toContain("retry=");
    fireEvent.load(retriedImage);
    expect(screen.queryByText("二维码加载失败")).not.toBeInTheDocument();
    expect(document.querySelector("[data-qr-trigger]")).toBeEnabled();
  });
  it("discards an encoder result after switching the QR image while payment stays available", () => {
    const job = prepareDownload();
    job.startSave();
    expect(job.callbacks).toHaveLength(1);
    const changed = initial({ qrUrl: "/api/public/v1/checkouts/pct1_test/qr.svg?v=2" });
    job.rerender(createElement(CheckoutApp, { initial: changed }));
    job.resolvePng();
    expect(job.create).not.toHaveBeenCalled();
    expect(job.click).not.toHaveBeenCalled();
  });

  it("cannot restart a QR transfer through a saved callback after unmount", () => {
    const image = new Image();
    image.src = initial().qrUrl;
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 256 } });
    const encode = vi.fn();
    mockQrCanvas(true, encode);
    const { result, unmount } = renderHook(() => useQrDownload({ current: image }, true));
    const { save } = result.current;
    act(save);
    expect(encode).toHaveBeenCalledOnce();
    unmount();
    save();
    expect(encode).toHaveBeenCalledOnce();
  });

  it.each(["copy", "save"])("keeps a newer amount copy ahead of a pending QR %s", async mode => {
    let png: Promise<Blob> | undefined;
    vi.stubGlobal("ClipboardItem", class {
      constructor(data: Record<string, Promise<Blob>>) { png = data["image/png"]; }
    });
    mockClipboard({ write: vi.fn(async () => {}), writeText: vi.fn(async () => {}) });
    const view = prepareDownload();
    view.openDialog();
    fireEvent.click(screen.getByRole("button", { name: mode === "copy" ? "复制二维码" : "保存二维码" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭二维码" }));
    await act(async () => { fireEvent.click(view.container.querySelector("[data-payable-amount]")!); });
    view.resolvePng();
    if (mode === "copy") await expect(png).rejects.toThrow("qr_render_cancelled");
    else expect(view.click).toHaveBeenCalledOnce();
    expect(view.container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制应付金额 ¥10.01");
  });

  it("lets the user retry a PNG conversion without hiding the QR", () => {
    const view = prepareDownload();
    view.startSave();
    view.resolvePng(null);
    expect(screen.getByText(/二维码图片保存失败/)).toBeVisible();
    expect(view.image).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "保存二维码" }));
    expect(view.callbacks).toHaveLength(2);
  });
  it.each(["pagehide", "blocked"])("cleans up if the browser interrupts the download click with %s", (cause) => {
    const view = prepareDownload();
    view.click.mockImplementationOnce(() => {
      if (cause === "blocked") throw new Error("download blocked");
      dispatchPageHide();
    });
    view.startSave();
    view.resolvePng();
    expect(view.revoke).toHaveBeenCalledOnce();
    expect(document.querySelector("a[download]")).toBeNull();
    expect(screen.queryByText(/二维码已开始下载/)).toBeNull();
    if (cause === "blocked") expect(screen.getByText(/二维码图片保存失败/)).toBeVisible();
  });

  it("prevents duplicate conversions and revokes an existing object URL when hidden", () => {
    const view = prepareDownload();
    view.openDialog();
    const button = screen.getByRole("button", { name: "保存二维码" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(view.callbacks).toHaveLength(1);
    view.resolvePng();
    act(() => setHidden(true));
    expect(view.revoke).toHaveBeenCalledExactlyOnceWith(
      "blob:" + location.origin + "/synthetic",
    );
  });
  it("updates main and expanded amounts from the same public response", async () => {
    const view = prepareDownload();
    view.openDialog();
    await act(async () => {
      await import("../src/checkout/CheckoutQrDialog");
    });
    expect(
      screen.getByRole("dialog", { name: "付款二维码" }),
    ).toHaveTextContent("¥10.01");
    stubFetch(() =>
      response({
        ...initial().checkout!,
        payment_instructions: { payable_amount_cents: 1002, currency: "CNY" },
      }),
    );
    await advance(1500);
    expect(screen.getByRole("dialog")).toHaveTextContent("¥10.02");
    expect(document.querySelector("[data-payable-amount]")).toHaveTextContent(
      "¥10.02",
    );
  });
});

describe("checkout merchant actions", () => {
  it("shows help as a separate small text link, not a payment action", () => {
    const { container } = renderCheckout(
      initial({
        helpUrl: "https://help.example.com/guide",
      }),
    );
    const help = screen.getByRole("link", { name: "商家帮助" });
    expect(help).toHaveAttribute("href", "https://help.example.com/guide");
    expect(help).toHaveAttribute("target", "_blank");
    expect(help).toHaveAttribute("rel", "noopener noreferrer");
    expect(help.closest("[data-checkout-help]")).toHaveClass(
      "text-sm",
      "text-right",
    );
    expect(help).not.toHaveClass("underline", "underline-offset-4");
    expect(help).toHaveClass("focus-visible:outline-2");
    expect(help.closest("[data-checkout-actions]")).toBeNull();
    expect(help.closest("[data-checkout-layout]")).toBeNull();
    expect(help).not.toHaveAttribute("data-slot", "button");
    expect(help).not.toHaveClass("w-full");
    expect(container.querySelector("[data-checkout-help]")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "联系商家" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    undefined,
    null,
    "",
    "http://help.example.com",
    "javascript:alert(1)",
  ])(
    "keeps status queries without a help placeholder when help is absent or invalid: %s",
    (helpUrl) => {
      const order = terminalOrder("CLOSED", { return_url: null });
      const { container } = renderCheckout(
        initial({
          checkout: order,
          ...(helpUrl === undefined ? {} : { helpUrl }),
        }),
      );
      expect(
        screen.queryByRole("link", { name: "商家帮助" }),
      ).not.toBeInTheDocument();
      expect(container.querySelector("[data-checkout-help]")).toBeNull();
      expect(screen.getByRole("button", { name: "已付款？刷新确认" })).toBeVisible();
    },
  );

  it.each([
    "CONFIRMED",
    "CLOSED",
    "EXPIRED",
    "DISPUTED",
    "UNAVAILABLE",
  ] as const)(
    "shows the exact merchant return URL for %s without adding success parameters",
    (state) => {
      const order = state === "UNAVAILABLE"
        ? { ...initial().checkout!, payment_instructions: null }
        : terminalOrder(state);
      const view = initial({ checkout: order, helpUrl: "https://help.example.com/contact" });
      if (state === "UNAVAILABLE") {
        view.initialError = {
          status: 503,
          code: "unavailable",
          message: "unavailable",
          retryAfterSeconds: 5,
        };
      }
      const { container } = renderCheckout(view);
      expect(
        screen.getByRole("link", {
          name: state === "CONFIRMED" ? "返回商家" : "返回商家处理",
        }),
      ).toHaveAttribute("href", order.return_url);
      expect(screen.getByRole("link", { name: "商家帮助" })).toHaveAttribute(
        "href",
        "https://help.example.com/contact",
      );
      expect(container.querySelector("[data-qr-image]")).toBeNull();
      expect(
        screen.queryByText("已收到付款，请勿重复支付。"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("此订单不再收款，请勿付款。"),
      ).not.toBeInTheDocument();
      if (state === "EXPIRED")
        expect(screen.getByText(/如已完成付款，请点击“刷新付款状态”/)).toBeVisible();
    },
  );

  it.each([null, "javascript:alert(1)"])(
    "omits a missing or unsafe merchant return URL: %s",
    (returnUrl) => {
      const order = terminalOrder("CLOSED", { return_url: returnUrl });
      renderCheckout(initial({ checkout: order }));
      expect(
        screen.queryByRole("link", { name: /返回商家/ }),
      ).not.toBeInTheDocument();
    },
  );

  it("shows configured help, but never invents a return URL for a missing order", () => {
    renderCheckout(
      errorInitial(
        404,
        { code: "not_found", message: "not found" },
        { helpUrl: "https://help.example.com/contact" },
      ),
    );
    expect(screen.getByRole("link", { name: "商家帮助" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /返回商家/ }),
    ).not.toBeInTheDocument();
  });
});

describe("manual verification versus background refresh", () => {
  it("keeps automatic GET quiet and sends POST only after an explicit click", async () => {
    const pending = pendingFetch();
    const view = controller();
    const background = view.refresh();
    expect(view.getSnapshot().busy).toBe(false);
    expect(pending.fetch.mock.calls[0]?.[1]?.method).toBe("GET");
    pending.finish(response());
    await background;
    const check = view.refresh(true);
    expect(view.getSnapshot().busy).toBe(true);
    expect(pending.fetch.mock.calls[1]?.[0].pathname).toMatch(/\/check$/);
    expect(pending.fetch.mock.calls[1]?.[1]?.method).toBe("POST");
    pending.finish(verificationResponse("WAITING", 5));
    await check;
    expect(view.getSnapshot().busy).toBe(true);
    expect(notices(view).feedback).toContain("正在排队查询，约 5 秒");
    void view.refresh(true);
    expect(pending.fetch).toHaveBeenCalledTimes(2);
    const progress = view.refresh();
    pending.finish(verificationResponse("RECONCILING", 0));
    await progress;
    expect(notices(view).feedback).toContain("正在确认付款结果");
    const complete = view.refresh();
    pending.finish(verificationResponse("COMPLETED", 0));
    await complete;
    expect(view.getSnapshot().busy).toBe(false);
    expect(notices(view).feedback).toContain("暂未查到付款");
  });
  it("ends the manual spinner after 30 seconds without resubmitting the operation", async () => {
    stubFetch(() => verificationResponse("WAITING", 60, { id: "check" }));
    const view = controller();
    await view.refresh(true);
    expect(view.getSnapshot().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(30000);
    expect(view.getSnapshot().busy).toBe(false);
    expect(notices(view).feedback).toContain("仍在查询付款结果");
  });
  it("distinguishes missing scan coverage from a failed scan and only announces a completed check for this request", async () => {
    const coverage = {
      id: "coverage",
      covered_until: new Date(epoch - 1000).toISOString(),
    };
    stubFetchSequence([
      verificationResponse("WAITING", 1, coverage),
      verificationResponse("FAILED", 1, coverage),
      verificationResponse("COMPLETED", 1, { ...coverage, id: "other" }),
    ]);
    const view = controller();
    await view.refresh(true);
    expect(notices(view).feedback).toContain("账单还没同步");
    await view.refresh();
    expect(notices(view).feedback).toContain("查账失败");
    expect(notices(view).feedback).not.toContain("未查到");
    await view.refresh();
    expect(notices(view).feedback).not.toContain("未查到");
    expect(view.getSnapshot().reviewing).toBe(true);
  });
  it("keeps stale QR codes hidden inside the dialog until the reconnected order has been refreshed", async () => {
    const pending = pendingFetch();
    const { container } = renderCheckout();
    fireEvent.click(container.querySelector("[data-qr-trigger]")!);
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("[data-qr-dialog-image]")).toBeInTheDocument();
    act(() => setOnline(false));
    expect(dialog).toHaveTextContent("请暂勿付款");
    expect(dialog.querySelector("[data-qr-dialog-image]")).toBeNull();
    expect(container.querySelector("[data-qr-image]")).toBeNull();
    act(() => setOnline(true));
    expect(dialog.querySelector("[data-qr-dialog-image]")).toBeNull();
    await pending.settle(response());
    expect(dialog.querySelector("[data-qr-dialog-image]")).toBeInTheDocument();
  });
  it("keeps the payment warning visible if a manual check fails", async () => {
    const { finish } = pendingFetch();
    const { container } = renderCheckout();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
      finish(statusResponse(500));
    });
    expect(container.querySelector("[data-qr-image]")).toBeNull();
    const feedback = screen.getByText(/本次查询未完成.*请勿重复付款/);
    expect(feedback).toBeVisible();
    expect(feedback).toHaveAttribute("role", "status");
  });
  it("shows verification progress immediately and keeps the result above the actions", async () => {
    const pending = pendingFetch();
    const { container } = renderCheckout();
    const queryButton = screen.getByRole("button", { name: "我已付款，查询状态" });
    fireEvent.click(queryButton);
    const feedback = container.querySelector("[data-checkout-action-feedback]")!;
    expect(queryButton).toHaveAttribute("aria-busy", "true");
    expect(feedback).not.toHaveClass("sr-only");
    expect(feedback).toHaveTextContent("请勿重复付款");

    await pending.settle(verificationResponse("WAITING", 1));
    expect(queryButton).toHaveAttribute("aria-busy", "true");
    expect(feedback).toHaveTextContent("正在排队查询");
    expect(feedback).not.toHaveClass("sr-only");

    const done = pendingFetch();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
      expect(done.fetch).toHaveBeenCalledOnce();
      done.finish(verificationResponse("COMPLETED", 0));
      await Promise.resolve();
    });
    expect(queryButton).not.toHaveAttribute("aria-busy");
    expect(feedback).toHaveTextContent("暂未查到付款");
    expect(feedback).not.toHaveClass("sr-only");
  });
  it("clears transient querying progress on abort so stale progress never surfaces visibly", async () => {
    const pending = pendingFetch();
    const { container } = renderCheckout();
    fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
    await pending.settle(verificationResponse("WAITING", 1));
    const feedback = container.querySelector("[data-checkout-action-feedback]")!;
    expect(feedback).toHaveTextContent("正在排队查询");

    await act(async () => setOnline(false));
    expect(feedback).not.toBeInTheDocument();
    expect(container.querySelector("[data-checkout-notice-live]")).toHaveTextContent("网络已断开");
  });
});

it("refreshes website branding and clears a removed help link without changing payment instructions", async () => {
  const first = initial({ systemName: "原网站", helpUrl: "https://shop.example.com/help", showProductName: true });
  const updated = { ...first.checkout!, display: orderDisplay({ name: "新网站", show_product_name: false }) };
  stubFetch(() => response(updated));
  renderCheckout(first);
  await advance(2500);
  expect(document.title).toContain("新网站");
  expect(screen.queryByText("测试商品")).not.toBeInTheDocument();
  expect(document.querySelector('a[href="https://shop.example.com/help"]')).toBeNull();
  expect(screen.getAllByText("¥10.01").length).toBeGreaterThan(0);
});
it("checks optional display fields before applying the renderer's legacy defaults", () => {
  const order = initial().checkout!;
  const display = { name: "站点", help_url: null, show_product_name: true };
  const parse = (extra: object) =>
    parseCheckoutPayload({ data: { ...order, display: { ...display, ...extra } } }).display!;

  for (const invalid of [
    { show_countdown: 0 },
    { brand_color: "red" },
    { payment_blocks: ["qr", "qr"] },
    { bg_blur: 25 },
    { custom_css: false },
  ]) {
    expect(() => parse(invalid)).toThrow("checkout display response is invalid");
  }
  const legacy = parse({
    brand_color: " #ABcdEF ",
    show_payment_instructions: false,
    payment_instructions: "旧文案",
    payment_blocks: ["qr"],
    checkout_logo_png_base64: "private",
  });
  expect(legacy).not.toHaveProperty("checkout_logo_png_base64");
  expect(legacy).not.toHaveProperty("has_custom_help_label");
  expect(legacy.payment_blocks).toEqual(["qr", "header", "amount", "instructions", "actions"]);
  expect(legacy).toMatchObject({ brand_color: "#abcdef", show_payment_instructions: false });
  expect(resolveCheckoutDisplay(legacy)).toMatchObject({
    show_payment_instructions: true,
    payment_instructions: null,
    has_custom_help_label: false,
  });
});

it("rejects malformed dynamic display data and never accepts unsafe help navigation", () => {
  const order = initial().checkout!;
  expect(() => parseCheckoutPayload({ data: { ...order, display: { name: "站点", help_url: null, show_product_name: "false" } } })).toThrow();
  expect(parseCheckoutPayload({ data: { ...order, display: { name: "站点", help_url: "javascript:alert(1)", show_product_name: true } } }).display?.help_url).toBeNull();
});

describe("mobile one-click Alipay launch", () => {
  it("preserves only validated qr.alipay.com payloads in parseCheckoutPayload", () => {
    const order = initial().checkout!;
    const valid = parseCheckoutPayload({
      data: {
        ...order,
        payment_instructions: {
          payable_amount_cents: 1001,
          currency: "CNY",
          collection_code_payload: "https://qr.alipay.com/fkx98765",
        },
      },
    });
    expect(valid.payment_instructions?.collection_code_payload).toBe("https://qr.alipay.com/fkx98765");

    const invalid = parseCheckoutPayload({
      data: {
        ...order,
        payment_instructions: {
          payable_amount_cents: 1001,
          currency: "CNY",
          collection_code_payload: "https://evil.example/phish",
        },
      },
    });
    expect(invalid.payment_instructions?.collection_code_payload).toBeUndefined();
  });

  it("renders a direct alipays:// link after payload sync, copies exact payable amount, and guides WeChat/QQ browsers", async () => {
    const writeText = mockTextClipboard();
    const orderWithCode = alipayOrder();
    stubFetch(() => response(orderWithCode));
    const { container } = renderCheckout(initial({ alipayLaunchAvailable: true }));

    // Before the first poll completes, a deferred button is rendered (coarse-pointer / narrow viewport class)
    const deferredButton = screen.getByRole("button", { name: "打开支付宝" });
    expect(deferredButton).toHaveClass("checkout-alipay-launch");
    expect(container.querySelector("[data-save-payment-qr]")).toBeNull();

    // After the 1500ms initial poll returns collection_code_payload, it upgrades to a direct <a> scheme link
    await advance(1500);
    const link = screen.getByRole("link", { name: "打开支付宝" });
    expect(link).toHaveClass("checkout-alipay-launch");
    expect(link).toHaveAttribute(
      "href",
      "alipays://platformapi/startapp?saId=10000007&qrcode=https%3A%2F%2Fqr.alipay.com%2Ffkx12345",
    );

    // Clicking inside WeChat in-app browser prevents direct scheme jump and displays clear guidance
    const uaSpy = trackSpy(vi.spyOn(navigator, "userAgent", "get"));
    uaSpy.mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0.40",
    );
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => {
      link.dispatchEvent(clickEvent);
    });
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith("10.01");
    expect(container.querySelector("[data-save-payment-qr]")).toBeVisible();
    expect(container.querySelector("[data-checkout-action-feedback]")).toHaveTextContent(
      "微信或 QQ 内置浏览器不支持直接唤起支付宝",
    );

    // In a standard mobile browser, clicking copies the exact payable amount and shows launch feedback
    uaSpy.mockReturnValue(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1",
    );
    await act(async () => {
      link.addEventListener("click", (event) => event.preventDefault(), { once: true });
      fireEvent.click(link);
      await Promise.resolve();
    });
    expect(container.querySelector("[data-checkout-action-feedback]")).toHaveTextContent(
      "已复制应付金额 ¥10.01，正在打开支付宝",
    );
  });

  it("blocks a direct launch after expiry between clock ticks", () => {
    renderCheckout(initial({ checkout: alipayOrder() }));
    const link = screen.getByRole("link", { name: "打开支付宝" });
    vi.setSystemTime(epoch + 60000);
    expect(fireEvent.click(link)).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("checks the payment code after a slow clipboard write (changed=%s)", async (changed) => {
    const navigate = trackSpy(
      vi.spyOn(alipayLaunch, "navigateToAlipayScheme").mockImplementation(() => {}),
    );
    const copy = Promise.withResolvers<void>();
    mockTextClipboard(() => copy.promise);
    const order = initial().checkout!;
    const pending = pendingFetch();
    renderCheckout(initial({ alipayLaunchAvailable: true }));
    fireEvent.click(screen.getByRole("button", { name: "打开支付宝" }));
    await act(async () => {
      order.payment_instructions!.collection_code_payload = "https://qr.alipay.com/fkx12345";
      pending.finish(response(order));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
      if (changed) order.payment_instructions!.collection_code_payload = "https://qr.alipay.com/fkx67890";
      pending.finish(response(order));
    });
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => copy.resolve());
    if (changed) {
      expect(navigate).not.toHaveBeenCalled();
    } else {
      expect(navigate).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledWith(expect.stringContaining("fkx12345"));
    }
  });

  it.each(["BFCache restore", "tab switch", "unmount", "confirmed", "preempted"] as const)(
    "cancels a deferred Alipay launch when a slow clipboard write settles after %s",
    async (cause) => {
      const navigate = trackSpy(
        vi.spyOn(alipayLaunch, "navigateToAlipayScheme").mockImplementation(() => {}),
      );
      const copy = Promise.withResolvers<void>();
      mockTextClipboard(() => copy.promise);
      const orderWithCode = alipayOrder();
      const pending = pendingFetch();
      const { container, unmount } = renderCheckout(initial({ alipayLaunchAvailable: true }));

      fireEvent.click(screen.getByRole("button", { name: "打开支付宝" }));
      await pending.settle(response(orderWithCode));
      expect(navigate).not.toHaveBeenCalled();

      if (cause === "BFCache restore" || cause === "tab switch") {
        returnToCheckout(cause);
        expect(pending.fetch).toHaveBeenCalledTimes(2);
        await pending.settle(response(orderWithCode));
      } else if (cause === "unmount") {
        unmount();
      } else if (cause === "confirmed") {
        await advance(2500);
        expect(pending.fetch).toHaveBeenCalledTimes(2);
        await pending.settle(response(paidOrder()));
      } else {
        fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
        expect(pending.fetch).toHaveBeenCalledTimes(2);
        await pending.settle(response(orderWithCode));
        fireEvent.click(screen.getByRole("button", { name: "还没付款，返回付款码" }));
      }
      await act(async () => copy.resolve());
      expect(navigate).not.toHaveBeenCalled();
      if (cause !== "unmount") {
        expect(container.querySelector("[data-checkout-action-feedback]")?.textContent?.trim() ?? "").toBe("");
        expect(container.querySelector("[data-save-payment-qr]")).toBeNull();
      }
      if (cause === "BFCache restore" || cause === "tab switch" || cause === "preempted") {
        expect(screen.getByRole("link", { name: "打开支付宝" })).toBeVisible();
      }
    },
  );

  it("omits the Alipay launch control when alipayLaunchAvailable is false or after order confirmation", () => {
    renderCheckout(initial({ alipayLaunchAvailable: false }));
    expect(screen.queryByRole("button", { name: "打开支付宝" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "打开支付宝" })).not.toBeInTheDocument();
  });

  it("routes deferred launch through controller.ensureLatest, copies synchronously, and fails closed on 503", async () => {
    const writeText = mockTextClipboard();
    const pending = pendingFetch();
    const { container } = renderCheckout(initial({ alipayLaunchAvailable: true }));

    const launchButton = screen.getByRole("button", { name: "打开支付宝" });
    fireEvent.click(launchButton);
    // Clipboard copy starts synchronously inside the click handler before network settlement.
    expect(writeText).toHaveBeenCalledWith("10.01");
    expect(launchButton).toBeDisabled();
    expect(launchButton).toHaveAttribute("aria-busy", "true");

    await pending.settle(statusResponse(503));

    expect(container.querySelector("[data-qr-image]")).toBeNull();
    expect(screen.queryByRole("button", { name: "打开支付宝" })).not.toBeInTheDocument();
    expect(container.querySelector("[data-checkout-action-feedback]")).not.toHaveTextContent("保存二维码");
  });

  it.each(["zoom", "unsupported", "disabled", "hint expired"])(
    "retires pending launch navigation and clipboard fallback after %s",
    async cause => {
      const navigate = trackSpy(vi.spyOn(alipayLaunch, "navigateToAlipayScheme").mockImplementation(() => {}));
      const copy = Promise.withResolvers<void>();
      mockTextClipboard(() => copy.promise);
      const fallback = mockExecCommand();
      const expired = cause === "hint expired";
      const pending = pendingFetch();
      const { container } = renderCheckout(initial(
        expired ? { checkout: alipayOrder() } : { alipayLaunchAvailable: true },
      ));
      const launch = screen.getByRole(expired ? "link" : "button", { name: "打开支付宝" });
      launch.addEventListener("click", event => event.preventDefault(), { once: true });
      fireEvent.click(launch);
      if (expired) {
        await advance(5000);
        expect(container.querySelector("[data-checkout-action-feedback]")).toBeEmptyDOMElement();
      } else {
        if (cause === "zoom") fireEvent.click(container.querySelector("[data-qr-trigger]")!);
        const next = cause === "disabled"
          ? { ...alipayOrder(), display: orderDisplay({ show_alipay_launch: false }) }
          : alipayOrder();
        await pending.settle(cause === "unsupported" ? response() : response(next));
        if (cause === "zoom") expect(screen.getByRole("dialog", { name: "付款二维码" })).toBeVisible();
      }
      await act(async () => copy.reject(new Error("clipboard denied")));
      expect(navigate).not.toHaveBeenCalled();
      expect(fallback).not.toHaveBeenCalled();
    },
  );

  it.each(["amount", "orderNo"])("keeps a newer %s copy ahead of a deferred launch", async field => {
    const navigate = trackSpy(vi.spyOn(alipayLaunch, "navigateToAlipayScheme").mockImplementation(() => {}));
    const copy = Promise.withResolvers<void>();
    mockTextClipboard(vi.fn(async () => {}).mockReturnValueOnce(copy.promise));
    const pending = pendingFetch();
    const { container } = renderCheckout(initial({ alipayLaunchAvailable: true }));
    fireEvent.click(screen.getByRole("button", { name: "打开支付宝" }));
    await pending.settle(response(alipayOrder()));
    const selector = field === "amount" ? "[data-payable-amount]" : "[data-merchant-order-no]";
    await act(async () => { fireEvent.click(container.querySelector(selector)!); });
    await act(async () => copy.resolve());
    expect(navigate).not.toHaveBeenCalled();
    expect(container.querySelector("[data-qr-toast]")).toHaveTextContent(
      field === "amount" ? "已复制应付金额" : "已复制商家订单号",
    );
  });

  it("does not redirect a deferred launch after the buyer chooses a QR download", async () => {
    const navigate = trackSpy(vi.spyOn(alipayLaunch, "navigateToAlipayScheme").mockImplementation(() => {}));
    const copy = mockTextClipboard();
    const pending = pendingFetch();
    const save = prepareDownload(initial({ alipayLaunchAvailable: true }));
    fireEvent.click(screen.getByRole("button", { name: "打开支付宝" }));
    expect(copy).toHaveBeenCalledWith("10.01");
    fireEvent.click(save.container.querySelector("[data-save-payment-qr]")!);
    save.resolvePng();
    expect(save.click).toHaveBeenCalledOnce();
    await pending.settle(response(alipayOrder()));
    expect(navigate).not.toHaveBeenCalled();
    expect(save.container.querySelector("[data-qr-toast]")).toHaveTextContent("二维码已开始下载");
  });

  it.each(["amount", "code"])("retires a launch hint when polling changes the %s", async field => {
    const order = alipayOrder();
    mockTextClipboard();
    const changed = alipayOrder();
    if (field === "amount") changed.payment_instructions!.payable_amount_cents = 1050;
    else changed.payment_instructions!.collection_code_payload = "https://qr.alipay.com/fkx67890";
    stubFetch(() => response(changed));
    const { container } = renderCheckout(initial({ checkout: order }));
    const link = screen.getByRole("link", { name: "打开支付宝" });
    link.addEventListener("click", event => event.preventDefault(), { once: true });
    await act(async () => { fireEvent.click(link); });
    const hint = container.querySelector("[data-checkout-action-feedback]");
    expect(hint).toHaveTextContent("¥10.01");
    await advance(1500);
    expect(container.querySelector("[data-payable-amount]")).toHaveTextContent(field === "amount" ? "¥10.50" : "¥10.01");
    expect(hint).toBeEmptyDOMElement();
  });

  it("resets launchingAlipay when preempted by manual query and disables launch while offline", async () => {
    mockTextClipboard();
    const orderWithCode = alipayOrder();
    const first = Promise.withResolvers<Response>();
    stubFetchSequence([first.promise, response(), response(orderWithCode)]);

    renderCheckout(initial({ alipayLaunchAvailable: true }));

    const launchButton = screen.getByRole("button", { name: "打开支付宝" });
    fireEvent.click(launchButton);
    expect(launchButton).toBeDisabled();

    // Clicking manual status check preempts the deferred launch and immediately clears launchingAlipay.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
      first.resolve(response());
      await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "打开支付宝" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "还没付款，返回付款码" }));
    const recoveredButton = screen.getByRole("button", { name: "打开支付宝" });
    expect(recoveredButton).toBeEnabled();
    expect(recoveredButton).not.toHaveAttribute("aria-busy");

    // Going offline removes both the direct launch and QR actions.
    await advance(2500);
    expect(screen.getByRole("link", { name: "打开支付宝" })).toBeVisible();

    await act(async () => setOnline(false));
    expect(screen.queryByRole("link", { name: "打开支付宝" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开支付宝" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-qr-image]")).toBeNull();
  });
});

describe("checkout zero-noise UX upgrades", () => {
  it("copies exact decimal payable amount and merchant order number on click with floating toast feedback", async () => {
    const writeText = mockTextClipboard();
    const { container } = renderCheckout();

    const amountButton = container.querySelector<HTMLButtonElement>("[data-payable-amount]")!;
    expect(amountButton.tagName).toBe("BUTTON");
    await act(async () => {
      fireEvent.click(amountButton);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("10.01");
    expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制应付金额 ¥10.01");

    const orderNoButton = container.querySelector<HTMLButtonElement>("[data-merchant-order-no]")!;
    expect(orderNoButton.tagName).toBe("BUTTON");
    await act(async () => {
      fireEvent.click(orderNoButton);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("preview-order");
    expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制商家订单号");

    await advance(2500);
    expect(container.querySelector("[data-qr-toast]")).toBeNull();
  });

  it("keeps the latest copy result when an older clipboard operation finishes late", async () => {
    const first = Promise.withResolvers<void>();
    const writeText = vi.fn(async () => {}).mockReturnValueOnce(first.promise);
    mockTextClipboard(writeText);
    const { container } = renderCheckout();
    fireEvent.click(container.querySelector("[data-payable-amount]")!);
    await act(async () => {
      fireEvent.click(container.querySelector("[data-merchant-order-no]")!);
    });
    await act(async () => first.resolve());
    expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制商家订单号");
  });

  it("translates both visible gesture hints without copying again or extending either timer", async () => {
    const checkout = { ...alipayOrder(), display: orderDisplay({ show_locale_toggle: true }) };
    stubFetch(() => response(checkout));
    trackSpy(vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {}));
    const write = mockTextClipboard();
    const { container } = renderCheckout(initial({ checkout }));
    const launch = screen.getByRole("link", { name: "打开支付宝" });
    launch.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await act(async () => { fireEvent.click(launch); });
    await act(async () => { fireEvent.click(container.querySelector("[data-merchant-order-no]")!); });
    const hint = container.querySelector("[data-checkout-action-feedback]");
    const toast = container.querySelector("[data-qr-toast-live]");
    expect(hint).toHaveTextContent("正在打开支付宝");
    expect(toast).toHaveTextContent("已复制商家订单号");
    await advance(1000);
    fireEvent.click(container.querySelector("[data-checkout-locale-control] button")!);
    await advance(50);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(hint).toHaveTextContent("Copied ¥10.01 and opening Alipay");
    expect(toast).toHaveTextContent("Copied merchant order number");
    expect(write).toHaveBeenCalledTimes(2);
    await advance(1350);
    expect(toast).toBeEmptyDOMElement();
    expect(hint).toHaveTextContent("opening Alipay");
    await advance(2600);
    expect(hint).toBeEmptyDOMElement();
  });

  it("falls back to execCommand when async clipboard write rejects for an active amount copy", async () => {
    const first = Promise.withResolvers<void>();
    mockTextClipboard(() => first.promise);
    let copiedText: string | undefined;
    const execCommand = mockExecCommand(() => {
      copiedText = document.querySelector("textarea")?.value;
      return true;
    });
    const { container } = renderCheckout();

    fireEvent.click(container.querySelector("[data-payable-amount]")!);
    await act(async () => first.reject(new Error("clipboard denied")));

    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(copiedText).toBe("10.01");
    expect(document.querySelector("textarea")).toBeNull();
    expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制应付金额 ¥10.01");
  });

  it.each([
    ["amount", "newer copy"], ["amount", "BFCache restore"], ["amount", "confirmed"],
    ["amount", "unmount"], ["orderNo", "tab switch"], ["orderNo", "BFCache restore"],
  ] as const)("skips a stale %s clipboard fallback after %s", async (field, cause) => {
    const first = Promise.withResolvers<void>();
    mockTextClipboard(vi.fn(async () => {}).mockReturnValueOnce(first.promise));
    const execCommand = mockExecCommand();
    const pending = pendingFetch();
    const { container, unmount } = renderCheckout();
    const orderNo = container.querySelector("[data-merchant-order-no]")!;
    fireEvent.click(field === "amount" ? container.querySelector("[data-payable-amount]")! : orderNo);

    if (cause === "newer copy") {
      await act(async () => { fireEvent.click(orderNo); });
      expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制商家订单号");
    } else if (cause === "BFCache restore" || cause === "tab switch") {
      returnToCheckout(cause);
      expect(pending.fetch).toHaveBeenCalledTimes(1);
      await pending.settle(response());
    } else if (cause === "confirmed") {
      await advance(1500);
      expect(pending.fetch).toHaveBeenCalledTimes(1);
      await pending.settle(response(paidOrder()));
    } else {
      unmount();
    }

    await act(async () => first.reject(new Error("clipboard denied")));
    expect(execCommand).not.toHaveBeenCalled();
    expect(document.querySelector("textarea")).toBeNull();
    if (cause === "newer copy") {
      expect(container.querySelector("[data-qr-toast]")).toHaveTextContent("已复制商家订单号");
    } else if (cause !== "unmount") {
      expect(container.querySelector("[data-qr-toast]")).toBeNull();
    }
  });

  it("switches countdown badge to urgent warning under 60 seconds without replacing the badge node", async () => {
    renderCheckout(initialWithExpiry(60_000));
    const timer = screen.getByRole("timer");
    const badge = timer.closest('[data-slot="badge"]')!;
    expect(badge).toHaveAttribute("data-variant", "secondary");
    expect(badge).not.toHaveAttribute("data-countdown-urgent");

    await advance(1000);
    expect(screen.getByRole("timer").closest('[data-slot="badge"]')).toBe(badge);
    expect(badge).toHaveAttribute("data-variant", "warning");
    expect(badge).toHaveAttribute("data-countdown-urgent", "true");
  });

  it("updates browser tab title with a checkmark cue when payment is confirmed", async () => {
    const { finish } = pendingFetch();
    renderCheckout(initial({ systemName: "星辰商店" }));
    expect(document.title).toBe("preview-order | 星辰商店 收银台");

    const paid = paidOrder();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
      finish(response(paid));
    });
    expect(document.title).toBe("✓ 付款成功 | 星辰商店");
  });

  it("counts down and navigates on CONFIRMED when auto_return_seconds is configured, and cancels on stay", async () => {
    const navSpy = mockReturnNavigation();
    const paid = paidOrder(3);

    const { unmount } = renderCheckout(initial({ checkout: paid }));
    const returnLink = screen.getByRole("link", { name: "返回商家 (3s)" });
    expect(returnLink).toHaveAttribute("href", "https://shop.example.com/done");

    // Pauses while tab is hidden.
    hidden = true;
    await advance(2000);
    expect(screen.getByRole("link", { name: "返回商家 (3s)" })).toBeInTheDocument();
    expect(navSpy).not.toHaveBeenCalled();

    // Cancelling stops auto-return cleanly.
    hidden = false;
    await advance(1000);
    expect(screen.getByRole("link", { name: "返回商家 (2s)" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页" }));
    expect(screen.getByRole("link", { name: "返回商家" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "留在当前页" })).not.toBeInTheDocument();
    await advance(5000);
    expect(navSpy).not.toHaveBeenCalled();
    unmount();

    // Reaching zero navigates to the exact merchant return URL.
    renderCheckout(initial({ checkout: paid }));
    await advance(3000);
    expect(navSpy).toHaveBeenCalledTimes(1);
    expect(navSpy).toHaveBeenCalledWith("https://shop.example.com/done");
  });

  it("rejects out-of-range auto_return_seconds in parseCheckoutPayload", () => {
    const order = initial().checkout!;
    expect(() =>
      parseCheckoutPayload({
        data: {
          ...order,
          display: {
            name: "站点",
            help_url: null,
            show_product_name: true,
            auto_return_seconds: 2,
          },
        },
      }),
    ).toThrow();
    expect(() =>
      parseCheckoutPayload({
        data: {
          ...order,
          display: {
            name: "站点",
            help_url: null,
            show_product_name: true,
            auto_return_seconds: 31,
          },
        },
      }),
    ).toThrow();
  });

  it("renders same-origin custom merchant logo with fallback and applies static brand accent attribute", () => {
    const order = {
      ...initial().checkout!,
      display: orderDisplay({
        name: "海风书店",
        brand_accent: "emerald",
        logo_version: "a1b2c3d4e5f6",
      }),
    };
    const { container } = renderCheckout(
      initial({
        checkout: order,
        logoBaseUrl: "/api/public/v1/checkouts/pct1_test/logo.png",
      }),
    );
    expect(container.querySelector("[data-checkout-page]")).toHaveAttribute(
      "data-checkout-accent",
      "emerald",
    );
    const logoImg = container.querySelector<HTMLImageElement>("[data-checkout-brand-logo]")!;
    expect(logoImg).toBeTruthy();
    expect(logoImg).toHaveAttribute(
      "src",
      "/api/public/v1/checkouts/pct1_test/logo.png?v=a1b2c3d4e5f6",
    );
    // Falls back gracefully to default WalletCards icon if image fails to load.
    fireEvent.error(logoImg);
    expect(container.querySelector("[data-checkout-brand-logo]")).toBeNull();
  });

  it("renders localized English and Traditional Chinese checkouts while keeping custom admin copy precedence", () => {
    const enOrder = {
      ...initial().checkout!,
      display: orderDisplay({
        name: "Acme Store",
        help_url: "https://help.example.com",
        locale: "en",
        notice: "Instant delivery after payment",
      }),
    };
    const { unmount } = renderCheckout(initial({ checkout: enOrder }));
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByRole("heading", { name: "Pay with Alipay" })).toBeVisible();
    expect(screen.getByRole("button", { name: "I've paid, check status" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Order summary" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Merchant help" })).toBeVisible();
    expect(screen.getByText("Instant delivery after payment")).toBeVisible();
    unmount();

    const paidEn = terminalOrder("CONFIRMED", {
      display: orderDisplay({
        name: "Acme Store",
        locale: "en",
        auto_return_seconds: 5,
      }),
    });
    const { unmount: unmountPaid } = renderCheckout(initial({ checkout: paidEn }));
    expect(document.title).toBe("✓ Payment confirmed | Acme Store");
    expect(screen.getByRole("link", { name: "Return to merchant (5s)" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Stay on this page" })).toBeVisible();
    unmountPaid();

    const twOrder = {
      ...initial().checkout!,
      display: orderDisplay({
        name: "星辰書店",
        locale: "zh-TW",
      }),
    };
    renderCheckout(initial({ checkout: twOrder }));
    expect(document.documentElement.lang).toBe("zh-TW");
    expect(screen.getByRole("heading", { name: "支付寶付款" })).toBeVisible();
    expect(screen.getByRole("region", { name: "訂單資訊" })).toBeVisible();
  });

  it("propagates brand accent to the portalled QR dialog and reacts when locale switches to auto", async () => {
    trackSpy(vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US", "en"]));
    const startOrder = {
      ...initial().checkout!,
      display: orderDisplay({
        name: "Acme",
        brand_accent: "emerald",
        locale: "zh-CN",
      }),
    };
    const updatedOrder = {
      ...startOrder,
      display: {
        ...startOrder.display,
        locale: "auto" as const,
      },
    };
    stubFetch(() => response(updatedOrder));

    renderCheckout(initial({ checkout: startOrder, resolvedLocale: "zh-CN" }));

    // Portalled QR dialog carries the merchant's brand accent attribute.
    fireEvent.click(document.querySelector("[data-qr-trigger]")!);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-checkout-accent", "emerald");
    fireEvent.click(screen.getByRole("button", { name: "关闭二维码" }));

    // Polling updates locale from zh-CN -> auto, resolving navigator.languages to English.
    await advance(1600);
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByRole("heading", { name: "Pay with Alipay" })).toBeVisible();
  });

  it("uses the saved language for the initial offline notice", () => {
    const checkout = { ...initial().checkout!, display: orderDisplay({ show_locale_toggle: true }) };
    trackSpy(vi.spyOn(Storage.prototype, "getItem").mockImplementation(
      (key) => key === "perpay:checkout-locale" ? "en" : null,
    ));
    online = false;
    const { container } = renderCheckout(initial({ checkout }));
    expect(document.documentElement.lang).toBe("en");
    expect(container.querySelector("[data-checkout-notice-live]")).toHaveTextContent("You are offline");
  });

  it("translates a pending check on language change without resending it", async () => {
    const checkout = { ...initial().checkout!, display: orderDisplay({ show_locale_toggle: true }) };
    const pending = pendingFetch();
    trackSpy(vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {}));
    const { container } = renderCheckout(initial({ checkout }));
    fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
    const feedback = container.querySelector("[data-checkout-action-feedback]");
    expect(feedback).toHaveTextContent("正在查询付款结果");
    fireEvent.click(container.querySelector("[data-checkout-locale-control] button")!);
    await advance(50);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(document.documentElement.lang).toBe("en");
    expect(feedback).toHaveTextContent("Checking payment status");
    expect(pending.fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves negotiated locale on orderless 503/429 error pages after hydration and matches online recovery banner", async () => {
    stubFetch(() => statusResponse(503));
    const { container } = renderCheckout(
      errorInitial(
        503,
        {
          code: "service_unavailable",
          message: "Temporarily unavailable",
          retryAfterSeconds: 10,
        },
        { resolvedLocale: "en" },
      ),
    );

    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByRole("heading", { name: "Checkout temporarily unavailable" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry loading order" })).toBeInTheDocument();

    await act(async () => setOnline(false));
    expect(container.querySelector(".checkout-notice-banner")).toHaveAttribute("data-variant", "warning");
    expect(container.querySelector("[data-checkout-notice-live]")).toHaveTextContent("You are offline");

    await act(async () => setOnline(true));
    expect(container.querySelector(".checkout-notice-banner")).toHaveAttribute("data-variant", "default");
    expect(container.querySelector("[data-checkout-notice-live]")).toHaveTextContent("Back online");
  });

  it("ignores a cached verification result after the manual request was interrupted offline", async () => {
    const first = Promise.withResolvers<Response>();
    stubFetchSequence(
      [first.promise],
      () => verificationResponse("COMPLETED", 0, { id: "ver_1" }),
    );
    const { container } = renderCheckout();

    fireEvent.click(screen.getByRole("button", { name: "我已付款，查询状态" }));
    expect(container.querySelector("[data-checkout-action-feedback]")).toHaveTextContent("正在查询付款结果");

    // The aborted POST has no known verification ID.
    await act(async () => setOnline(false));
    first.resolve(response());
    await act(async () => {
      setOnline(true);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector("[data-checkout-action-feedback]")).toHaveTextContent("付款结果同步中");
    expect(container.querySelector("[data-qr-image]")).toBeNull();
  });

  it("moves focus to return link on cancel and prevents BFCache pageshow from re-triggering auto-return", async () => {
    const navSpy = mockReturnNavigation();
    const paid = paidOrder(3);

    const { unmount } = renderCheckout(initial({ checkout: paid }));
    const returnLink = screen.getByRole("link", { name: "返回商家 (3s)" });
    const cancelBtn = screen.getByRole("button", { name: "留在当前页" });
    cancelBtn.focus();
    fireEvent.click(cancelBtn);
    expect(returnLink).toHaveFocus();
    unmount();

    // Auto-return reaches 0 -> navigates once; BFCache pageshow(persisted) must not restart timer.
    renderCheckout(initial({ checkout: paid }));
    await advance(3000);
    expect(navSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      dispatchPageHide();
      restorePage();
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(navSpy).toHaveBeenCalledTimes(1);
  });

  it("auto-dismisses QR copy failure toast and calls clipboard.write synchronously with Promise<Blob>", async () => {
    const writeCalls: unknown[] = [];
    const write = vi.fn((items: unknown[]) => {
      writeCalls.push(items);
      return Promise.reject(new Error("clipboard denied"));
    });
    class MockClipboardItem {
      readonly data: Record<string, Blob | Promise<Blob>>;
      constructor(data: Record<string, Blob | Promise<Blob>>) {
        this.data = data;
      }
    }
    vi.stubGlobal("ClipboardItem", MockClipboardItem);
    mockClipboard({ write });
    mockQrCanvas(false, (cb) => {
      setTimeout(() => cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })), 10);
    });

    const { container } = renderCheckout();
    const img = container.querySelector<HTMLImageElement>("[data-qr-image]")!;
    Object.defineProperty(img, "complete", { value: true, configurable: true });
    Object.defineProperty(img, "naturalWidth", { value: 240, configurable: true });

    fireEvent.click(container.querySelector("[data-qr-trigger]")!);
    const dialog = screen.getByRole("dialog");
    const copyBtn = within(dialog).getByRole("button", { name: "复制二维码" });
    fireEvent.click(copyBtn);

    // clipboard.write is called synchronously BEFORE toBlob's async callback fires!
    expect(write).toHaveBeenCalledTimes(1);
    const passedItem = (writeCalls[0] as MockClipboardItem[])[0]!;
    expect(passedItem.data["image/png"]).toBeInstanceOf(Promise);

    await advance(20);
    expect(within(dialog).getByText(/复制失败/)).toBeVisible();

    // Failure toast auto-dismisses after 3.5s instead of staying mounted forever.
    await advance(3600);
    expect(dialog.querySelector("[data-qr-dialog-status]")?.textContent?.trim()).toBe("");
  });

  it("keeps buyer's stay-on-page cancellation across a transient 503 recovery", async () => {
    const navSpy = mockReturnNavigation();
    const paid = paidOrder(3);
    const fetchMock = stubFetchSequence([statusResponse(503)]);
    fetchMock.mockResolvedValue(response(paid));

    renderCheckout(initial({ checkout: paid }));
    expect(screen.getByRole("link", { name: "返回商家 (3s)" })).toBeInTheDocument();

    // Buyer cancels auto-return to stay on the receipt page.
    fireEvent.click(screen.getByRole("button", { name: "留在当前页" }));
    expect(screen.getByRole("link", { name: "返回商家" })).toBeInTheDocument();

    // Background poll hits a transient 503 (UNAVAILABLE), then recovers back to CONFIRMED.
    await advance(30000);
    expect(screen.getByRole("heading", { name: "收银台暂不可用" })).toBeInTheDocument();

    await advance(2500);
    expect(screen.getByRole("heading", { name: "付款成功" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "返回商家" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "留在当前页" })).not.toBeInTheDocument();

    // Waiting beyond auto_return_seconds must never restart auto-return or navigate away.
    await advance(5000);
    expect(navSpy).not.toHaveBeenCalled();
  });

  it.each(["BFCache restore", "tab switch", "reconnect", "scheduled poll"])(
    "checks the latest payment before auto-return after %s",
    async (cause) => {
      async function revisit() {
        await act(async () => {
          if (cause === "scheduled poll") {
            await vi.advanceTimersByTimeAsync(30000);
            return;
          }
          await vi.advanceTimersByTimeAsync(1000);
          if (cause === "BFCache restore") {
            dispatchPageHide();
            restorePage();
          } else if (cause === "tab switch") {
            setHidden(true);
            setHidden(false);
          } else {
            setOnline(false);
            await vi.advanceTimersByTimeAsync(4000);
            setOnline(true);
          }
        });
      }
      const seconds = cause === "scheduled poll" ? 30 : 3;
      const navSpy = mockReturnNavigation();
      const paid = paidOrder(seconds);
      const disputed = terminalOrder("DISPUTED", { display: paid.display });

      const pending = pendingFetch();
      const { unmount } = renderCheckout(initial({ checkout: paid }));
      expect(screen.getByRole("link", { name: `返回商家 (${seconds}s)` })).toBeInTheDocument();

      await revisit();

      // Never navigate on a stale confirmation while the refresh is pending.
      if (cause !== "scheduled poll") {
        expect(screen.getByRole("link", { name: "返回商家" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "留在当前页" })).not.toBeInTheDocument();
      }
      await advance(4000);
      expect(navSpy).not.toHaveBeenCalled();

      // Server confirms order has transitioned to DISPUTED -> stay on disputed view without navigating.
      await pending.settle(response(disputed));
      expect(screen.getByRole("heading", { name: "付款待商家核实" })).toBeInTheDocument();
      expect(navSpy).not.toHaveBeenCalled();
      unmount();

      // A fresh confirmation must still allow the countdown to finish.
      const pendingStillPaid = pendingFetch();
      renderCheckout(initial({ checkout: paid }));
      await revisit();
      if (cause !== "scheduled poll") {
        expect(screen.queryByRole("button", { name: "留在当前页" })).not.toBeInTheDocument();
      }
      await pendingStillPaid.settle(response(paid));
      const remaining = cause === "scheduled poll" ? 1 : seconds;
      expect(screen.getByRole("link", { name: `返回商家 (${remaining}s)` })).toBeInTheDocument();
      await advance(3000);
      expect(navSpy).toHaveBeenCalledTimes(1);
    },
  );
});
