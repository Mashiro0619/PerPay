import { fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";
import type { PublicCheckoutDisplay } from "../../src/shared/checkout-display";

const epoch = Date.UTC(2026, 10, 23, 10, 0, 0);

function makeOrder(
  overrides: Partial<CheckoutViewOrder> = {},
  displayOverrides: Partial<PublicCheckoutDisplay> = {},
): CheckoutViewOrder {
  return {
    display: {
      name: "星河商城",
      help_url: "https://help.example.com",
      help_label: null,
      show_product_name: true,
      show_merchant_order_no: true,
      show_countdown: true,
      show_amount_adjustment: true,
      show_alipay_launch: true,
      show_theme_toggle: true,
      payment_instructions: null,
      adjustment_hint: null,
      notice: null,
      confirmed_detail: null,
      expired_detail: null,
      disputed_detail: null,
      closed_detail: null,
      ...displayOverrides,
    },
    merchant_order_no: "ORD_CUSTOM_1001",
    product_name: "专业版会员年卡",
    currency: "CNY",
    requested_amount_cents: 1900,
    return_url: "https://shop.example.com/return",
    payment_instructions: {
      payable_amount_cents: 1901,
      currency: "CNY",
      collection_code_payload: "https://qr.alipay.com/fkx123456",
    },
    checkout: {
      status: "OPEN",
      expires_at: new Date(epoch + 600_000).toISOString(),
      closed_at: null,
    },
    payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
    refund: { status: "NONE" },
    ...overrides,
  };
}

function makeInitial(order: CheckoutViewOrder | null, extra: Partial<CheckoutInitial> = {}): CheckoutInitial {
  return {
    serverTime: epoch,
    apiUrl: order ? "/api/public/v1/checkouts/pct1_custom" : "",
    qrUrl: order ? "/api/public/v1/checkouts/pct1_custom/qr.svg" : "",
    qrAvailable: Boolean(order?.payment_instructions),
    alipayLaunchAvailable: Boolean(order?.payment_instructions),
    initialError: order ? null : { status: 404, code: "checkout_not_found", message: "not found", retryAfterSeconds: null },
    checkout: order,
    ...extra,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: makeOrder() }), { headers: { "content-type": "application/json" } })),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("admin-customizable checkout display and copy", () => {
  it("hides toggled-off modules and collapses to single-column when no summary content remains", () => {
    const order = makeOrder(
      {},
      {
        show_brand: false,
        show_product_name: false,
        show_merchant_order_no: false,
        show_countdown: false,
        show_amount_adjustment: false,
        show_alipay_launch: false,
        show_theme_toggle: false,
      },
    );
    const { container, unmount } = render(<CheckoutApp initial={makeInitial(order)} />);
    expect(container.querySelector(".checkout-brand")).toBeNull();
    expect(document.title).toContain("星河商城");
    expect(container.querySelector("[data-checkout-status]")).toBeNull();
    expect(container.querySelector("[data-product-name]")).toBeNull();
    expect(container.querySelector("[data-merchant-order-no]")).toBeNull();
    expect(container.querySelector("[data-countdown]")).toBeNull();
    expect(container.querySelector("[data-checkout-amount-hint]")).toBeNull();
    expect(container.querySelector("[data-checkout-breakdown]")).toBeNull();
    expect(container.querySelector("[data-checkout-qr-tools]")).toBeNull();
    expect(container.querySelector("[data-qr-trigger]")).not.toBeNull();
    expect(container.querySelector("[data-alipay-launch]")).toBeNull();
    expect(container.querySelector(".checkout-theme-control")).toBeNull();
    expect(container.querySelector("[data-checkout-summary]")).toBeNull();
    expect(container.querySelector("[data-checkout-layout]")).not.toHaveAttribute("data-two-column");
    // Exact payable amount is always preserved so buyers never mispay.
    expect(container.querySelector("[data-payable-amount]")).toHaveTextContent("¥19.01");
    unmount();

    // Hiding only the brand keeps the right header group right-aligned with ml-auto.
    const brandHiddenOnly = render(
      <CheckoutApp initial={makeInitial(makeOrder({}, { show_brand: false, show_countdown: true }))} />,
    );
    expect(brandHiddenOnly.container.querySelector(".checkout-brand")).toBeNull();
    expect(brandHiddenOnly.container.querySelector("[data-checkout-status]")?.parentElement).toHaveClass("ml-auto");
    brandHiddenOnly.unmount();
  });

  it("omits the redundant default offset pill while keeping the breakdown ledger", () => {
    const { container } = render(<CheckoutApp initial={makeInitial(makeOrder())} />);
    expect(container.querySelector("[data-checkout-amount-hint]")).toBeNull();
    expect(container.querySelector("[data-checkout-breakdown]")).toHaveTextContent("自动核对微调");
    expect(container.querySelector("[data-checkout-payment-instructions]")).toHaveClass(
      "md:col-start-1",
      "md:row-start-2",
    );
  });

  it("supports split, card, and compact desktop checkout layouts", () => {
    const splitRender = render(<CheckoutApp initial={makeInitial(makeOrder())} />);
    const splitPage = splitRender.container.querySelector("[data-checkout-page]")!;
    expect(splitPage).toHaveAttribute("data-desktop-layout", "split");
    expect(splitPage).toHaveAttribute("data-split-active", "true");
    expect(splitPage).toHaveAttribute("data-has-two-columns", "true");
    expect(splitRender.container.querySelector("[data-checkout-summary]")).toHaveClass("md:col-start-1");
    expect(splitRender.container.querySelector("[data-checkout-payment]")).toHaveClass("md:col-start-3");
    splitRender.unmount();

    const cardRender = render(
      <CheckoutApp initial={makeInitial(makeOrder({}, { desktop_layout: "card" }))} />,
    );
    const cardPage = cardRender.container.querySelector("[data-checkout-page]")!;
    expect(cardPage).toHaveAttribute("data-desktop-layout", "card");
    expect(cardPage).not.toHaveAttribute("data-split-active");
    expect(cardPage).toHaveAttribute("data-has-two-columns", "true");
    expect(cardRender.container.querySelector("[data-checkout-summary]")).toHaveClass("md:col-start-1");
    expect(cardRender.container.querySelector("[data-checkout-payment]")).toHaveClass("md:col-start-3");
    cardRender.unmount();

    const compactRender = render(
      <CheckoutApp initial={makeInitial(makeOrder({}, { desktop_layout: "compact" }))} />,
    );
    const compactPage = compactRender.container.querySelector("[data-checkout-page]")!;
    expect(compactPage).toHaveAttribute("data-desktop-layout", "compact");
    expect(compactPage).not.toHaveAttribute("data-split-active");
    expect(compactPage).not.toHaveAttribute("data-has-two-columns");
    expect(compactRender.container.querySelector("[data-checkout-layout]")).not.toHaveAttribute("data-two-column");
    expect(compactRender.container.querySelector("[data-checkout-summary]")).toHaveClass("md:rounded-xl");
    expect(compactRender.container.querySelector("[data-checkout-qr-tools]")).toBeNull();
    const trigger = compactRender.container.querySelector("[data-qr-trigger]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "付款二维码" });
    expect(within(dialog).getByRole("button", { name: "复制二维码" })).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "保存二维码" })).toBeVisible();
    compactRender.unmount();
  });

  it("renders custom payment instructions, adjustment hint, notice, help label and template tokens", () => {
    const order = makeOrder(
      {},
      {
        help_label: "联系售后客服",
        payment_instructions: "请用支付宝严格支付 {amount}，支付后自动发货。",
        adjustment_hint: "已自动微调 +{offset} 用于区分订单",
        notice: "如 3 分钟未到账请联系客服微信：demo_support",
      },
    );
    const { container } = render(<CheckoutApp initial={makeInitial(order)} />);
    expect(container.querySelector("[data-checkout-payment-instructions]")).toHaveTextContent(
      "请用支付宝严格支付 ¥19.01，支付后自动发货。",
    );
    expect(container.querySelector("[data-checkout-amount-hint]")).toHaveTextContent(
      "已自动微调 +¥0.01 用于区分订单",
    );
    expect(container.querySelector("[data-checkout-custom-notice]")).toHaveTextContent(
      "如 3 分钟未到账请联系客服微信：demo_support",
    );
    expect(screen.getByRole("link", { name: "联系售后客服" })).toHaveAttribute(
      "href",
      "https://help.example.com/",
    );
  });

  it("uses the order amount rather than an old typed sign if the direction changes", () => {
    const order = makeOrder({}, {
      adjustment_hint: "微调 -{offset}",
      payment_instructions: "应付 {amount}，差额 {offset}。",
    });
    const { container } = render(<CheckoutApp initial={makeInitial(order)} />);
    expect(container.querySelector("[data-checkout-amount-hint]")).toHaveTextContent("微调 +¥0.01");
    expect(container.querySelector("[data-checkout-payment-instructions]")).toHaveTextContent("应付 ¥19.01，差额 +¥0.01。");
  });

  it("keeps one negative sign in legacy custom templates on a discounted checkout", () => {
    const order = makeOrder(
      { payment_instructions: { payable_amount_cents: 1899, currency: "CNY" } },
      {
        payment_instructions: "应付 {amount}，差额＋ {offset}。保留 A+B。",
        adjustment_hint: "已自动微调 +{offset} 用于区分订单",
      },
    );
    const { container } = render(<CheckoutApp initial={makeInitial(order)} />);
    expect(container.querySelector("[data-checkout-payment-instructions]")).toHaveTextContent(
      "应付 ¥18.99，差额−¥0.01。保留 A+B。",
    );
    expect(container.querySelector("[data-checkout-amount-hint]")).toHaveTextContent(
      "已自动微调 −¥0.01 用于区分订单",
    );
  });

  it("uses custom terminal copy when configured and falls back to built-in copy when null", () => {
    const expiredCustom = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "EXPIRED", expires_at: new Date(epoch - 1000).toISOString(), closed_at: new Date(epoch - 1000).toISOString() },
      },
      { expired_detail: "订单已超时，请联系店铺人工核实。" },
    );
    const htmlCustom = renderToString(<CheckoutApp initial={makeInitial(expiredCustom)} />);
    expect(htmlCustom).toContain("订单已超时，请联系店铺人工核实。");
    expect(htmlCustom).not.toContain("如已完成付款，请点击“刷新付款状态”");

    const expiredDefault = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "EXPIRED", expires_at: new Date(epoch - 1000).toISOString(), closed_at: new Date(epoch - 1000).toISOString() },
      },
      { expired_detail: null },
    );
    const htmlDefault = renderToString(<CheckoutApp initial={makeInitial(expiredDefault)} />);
    expect(htmlDefault).toContain("如已完成付款，请点击“刷新付款状态”；若仍未确认，请联系商家，勿重复付款。");

    const confirmedCustom = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "CLOSED", expires_at: new Date(epoch + 1000).toISOString(), closed_at: new Date(epoch).toISOString() },
        payment: { status: "CONFIRMED", basis: "INFERRED", received_amount_cents: 1901 },
      },
      { confirmed_detail: "卡密已发送至您的邮箱，请注意查收。" },
    );
    const htmlConfirmed = renderToString(<CheckoutApp initial={makeInitial(confirmedCustom)} />);
    expect(htmlConfirmed).toContain("卡密已发送至您的邮箱，请注意查收。");
  });

  it("renders global custom 404 detail and escapes hostile markup", () => {
    const html = renderToString(
      <CheckoutApp
        initial={makeInitial(null, {
          notFoundDetail: "订单已失效 <script>alert(1)</script>，请返回官网重新下单。",
        })}
      />,
    );
    expect(html).toContain("订单已失效 &lt;script&gt;alert(1)&lt;/script&gt;，请返回官网重新下单。");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("hides payment instructions and terminal status details when disabled and uses frameless mobile option A styling", () => {
    const unpaidHidden = makeOrder(
      {},
      {
        show_payment_instructions: false,
        payment_instructions: "不应显示的自定义指引",
      },
    );
    const { container } = render(<CheckoutApp initial={makeInitial(unpaidHidden)} />);
    expect(container.querySelector("[data-checkout-payment-instructions]")).toBeNull();
    expect(container.querySelector("[data-checkout-layout]")).toHaveClass(
      "rounded-none",
      "bg-transparent",
      "ring-0",
      "md:rounded-2xl",
      "md:bg-card",
    );
    expect(container.querySelector(".checkout-topbar")).not.toHaveClass(
      "border-b",
    );
    expect(
      container.querySelector(".checkout-topbar [data-checkout-status]"),
    ).not.toBeNull();
    expect(container.querySelector(".checkout-pay-header")).toHaveClass(
      "justify-center",
    );
    expect(container.querySelector(".checkout-primary-actions")).toHaveClass(
      "flex-col",
    );
    expect(container.querySelector("[data-alipay-launch]")).toHaveClass(
      "w-full",
      "rounded-lg",
      "md:hidden",
    );
    expect(container.querySelector("[data-checkout-summary]")).toHaveClass(
      "rounded-2xl",
      "bg-muted/70",
      "md:rounded-none",
    );

    const expiredHidden = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "EXPIRED", expires_at: new Date(epoch - 1000).toISOString(), closed_at: new Date(epoch - 1000).toISOString() },
      },
      { show_expired_detail: false, expired_detail: "不应显示的过期说明" },
    );
    const htmlExpired = renderToString(<CheckoutApp initial={makeInitial(expiredHidden)} />);
    expect(htmlExpired).not.toContain("data-checkout-terminal-note");
    expect(htmlExpired).not.toContain("如已完成付款，请点击");

    const disputedHidden = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "CLOSED", expires_at: new Date(epoch + 1000).toISOString(), closed_at: new Date(epoch).toISOString() },
        payment: { status: "DISPUTED", basis: "MANUAL", received_amount_cents: 1901 },
      },
      { show_disputed_detail: false, disputed_detail: "不应显示的核实说明" },
    );
    const htmlDisputed = renderToString(<CheckoutApp initial={makeInitial(disputedHidden)} />);
    expect(htmlDisputed).not.toContain("data-checkout-terminal-note");
    expect(htmlDisputed).not.toContain("请勿重复付款");

    const closedHidden = makeOrder(
      {
        payment_instructions: null,
        checkout: { status: "CLOSED", expires_at: new Date(epoch + 1000).toISOString(), closed_at: new Date(epoch).toISOString() },
      },
      { show_closed_detail: false, closed_detail: "不应显示的关闭说明" },
    );
    const htmlClosed = renderToString(<CheckoutApp initial={makeInitial(closedHidden)} />);
    expect(htmlClosed).not.toContain("data-checkout-terminal-note");
    expect(htmlClosed).not.toContain("该订单已关闭");
  });
});
