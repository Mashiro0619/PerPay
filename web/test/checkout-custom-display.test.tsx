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
  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "keeps exactly one cashier timer with brand=%s and order number=%s",
    (show_brand, show_merchant_order_no) => {
      const order = makeOrder({}, { desktop_layout: "cashier", show_brand, show_merchant_order_no });
      const { container } = render(<CheckoutApp initial={makeInitial(order)} />);
      const timers = container.querySelectorAll("[data-countdown]");
      expect(timers).toHaveLength(1);
      expect(timers[0]!.closest(show_brand ? ".checkout-cashier-ribbon" : ".checkout-pay-header")).not.toBeNull();
      expect(Boolean(container.querySelector(".checkout-cashier-ribbon"))).toBe(show_brand);
    },
  );

  it("keeps required payment facts even if legacy settings turn them off", () => {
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
    expect(container.querySelector("header")).toBeNull();
    expect(container.querySelector(".checkout-brand")).toBeNull();
    expect(document.title).toContain("星河商城");
    expect(container.querySelector("[data-checkout-status]")).not.toBeNull();
    expect(container.querySelector("[data-product-name]")).toBeNull();
    expect(container.querySelector("[data-merchant-order-no]")).toBeNull();
    expect(container.querySelector("[data-countdown]")).not.toBeNull();
    expect(container.querySelector("[data-checkout-amount-hint]")).toBeNull();
    expect(container.querySelector("[data-checkout-breakdown]")).not.toBeNull();
    expect(container.querySelector("[data-checkout-qr-tools]")).toBeNull();
    expect(container.querySelector("[data-qr-trigger]")).not.toBeNull();
    expect(container.querySelector("[data-alipay-launch]")).toBeNull();
    expect(container.querySelector("[data-save-payment-qr]")).toHaveTextContent("保存二维码");
    expect(container.querySelector(".checkout-theme-control")).toBeNull();
    expect(container.querySelector("[data-checkout-summary]")).not.toBeNull();
    expect(container.querySelector("[data-checkout-layout]")).toHaveAttribute("data-two-column");
    // Exact payable amount is always preserved so buyers never mispay.
    expect(container.querySelector("[data-payable-amount]")).toHaveTextContent("¥19.01");
    unmount();

    // Hiding only the brand keeps the right header controls right-aligned with ml-auto and places status in payment header.
    const brandHiddenOnly = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder({}, { show_brand: false, show_countdown: true, show_theme_toggle: true }),
        )}
      />,
    );
    expect(brandHiddenOnly.container.querySelector(".checkout-brand")).toBeNull();
    expect(
      brandHiddenOnly.container.querySelector(".checkout-theme-control")?.parentElement,
    ).toHaveClass("ml-auto");
    expect(
      brandHiddenOnly.container.querySelector(".checkout-pay-header [data-checkout-status]"),
    ).not.toBeNull();
    brandHiddenOnly.unmount();
  });

  it("keeps amount breakdown without the redundant inline badge and places anti-error instructions inside the payment column", () => {
    const { container } = render(<CheckoutApp initial={makeInitial(makeOrder())} />);
    expect(container.querySelector("[data-checkout-amount-hint]")).toBeNull();
    expect(container.querySelector("[data-checkout-breakdown]")).toHaveTextContent("金额调整");
    const payment = container.querySelector("[data-checkout-payment]")!;
    expect(payment).toContainElement(
      container.querySelector("[data-checkout-payment-instructions]"),
    );
    expect(container.querySelector("[data-checkout-qr-actions]")).toBeNull();
  });

  it("shows a reduced payable price, signed breakdown and correct custom placeholders", () => {
    const order = makeOrder({
      requested_amount_cents: 8000,
      payment_instructions: { ...makeOrder().payment_instructions!, payable_amount_cents: 7999 },
    }, { adjustment_hint: "调价 +{offset}，请付 {amount}" });
    const { container } = render(<CheckoutApp initial={makeInitial(order)} />);
    expect(container.querySelector("[data-checkout-amount]")).toHaveTextContent("¥79.99");
    expect(container.querySelector("[data-checkout-breakdown]")).toHaveTextContent("金额调整-¥0.01");
    expect(container.querySelector("[data-checkout-amount-hint]")).toHaveTextContent("调价 -¥0.01，请付 ¥79.99");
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

  it("keeps the default scan instructions while hiding disabled custom copy and terminal details", () => {
    const unpaidHidden = makeOrder(
      {},
      {
        show_payment_instructions: false,
        payment_instructions: "不应显示的自定义指引",
      },
    );
    const { container } = render(<CheckoutApp initial={makeInitial(unpaidHidden)} />);
    expect(container.querySelector("[data-checkout-payment-instructions]")).toHaveTextContent("¥19.01");
    expect(container).not.toHaveTextContent("不应显示的自定义指引");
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
      container.querySelector(".checkout-pay-header [data-checkout-status]"),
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
      "checkout-alipay-launch",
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

  it("supports banner, receipt, and split_reverse layouts with surface/card/corner/font/button/QR frame attributes", () => {
    const bannerRender = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder(
            {},
            {
              desktop_layout: "banner",
              surface_style: "gradient",
              card_style: "glass",
              corner_style: "soft",
              font_style: "serif",
              button_style: "gradient",
              button_pill: true,
              qr_frame_style: "standee",
              qr_center_badge: "logo",
              logo_version: "abc123def456",
              banner_version: "ba0123456789",
            },
          ),
          {
            assetBaseUrl: "/api/public/v1/checkouts/pct1_custom/assets",
            logoBaseUrl: "/api/public/v1/checkouts/pct1_custom/logo.png",
          },
        )}
      />,
    );
    const page = bannerRender.container.querySelector("[data-checkout-page]")!;
    expect(page).toHaveAttribute("data-desktop-layout", "banner");
    expect(page).toHaveAttribute("data-surface-style", "gradient");
    expect(page).toHaveAttribute("data-card-style", "glass");
    expect(page).toHaveAttribute("data-corner-style", "soft");
    expect(page).toHaveAttribute("data-font-style", "serif");
    expect(page).toHaveAttribute("data-button-style", "gradient");
    expect(page).toHaveAttribute("data-button-pill", "true");
    expect(page).toHaveAttribute("data-qr-frame-style", "standee");
    expect(bannerRender.container.querySelector("[data-checkout-banner-image]")).toHaveAttribute(
      "src",
      "/api/public/v1/checkouts/pct1_custom/assets/banner?v=ba0123456789",
    );
    expect(bannerRender.container.querySelector(".checkout-qr-logo-badge")).not.toBeNull();
    // Banner layout renders merchant branding inside .checkout-banner, omitting duplicate topbar brand header.
    expect(bannerRender.container.querySelector("header .checkout-brand")).toBeNull();
    bannerRender.unmount();

    const receiptRender = render(
      <CheckoutApp initial={makeInitial(makeOrder({}, { desktop_layout: "receipt" }))} />,
    );
    expect(receiptRender.container.querySelector("[data-checkout-page]")).toHaveAttribute(
      "data-desktop-layout",
      "receipt",
    );
    expect(receiptRender.container.querySelector("[data-checkout-layout]")).not.toHaveAttribute(
      "data-two-column",
    );
    receiptRender.unmount();

    const reversedRender = render(
      <CheckoutApp
        initial={makeInitial(makeOrder({}, { desktop_layout: "split", split_reverse: true }))}
      />,
    );
    const reversedPage = reversedRender.container.querySelector("[data-checkout-page]")!;
    expect(reversedPage).toHaveAttribute("data-split-active", "true");
    expect(reversedPage).toHaveAttribute("data-split-reverse", "true");
    reversedRender.unmount();
  });

  it("renders rich blocks (trust badges, highlights, native FAQ, custom headings, footer, confirmed guide, block reordering) and distinct mobile CTA hierarchy", () => {
    const order = makeOrder(
      {},
      {
        subtitle: "7×24 小时自动发货",
        pay_heading: "支付宝安全收银",
        query_button_label: "立即核验到账",
        footer_text: "由星河商城提供售后服务",
        notice: "请勿修改转账金额",
        notice_tone: "warning",
        trust_badges: ["官方直连", "秒级到账"],
        highlights: ["全自动发货", "支持 7 天售后"],
        faq: [{ q: "多久到账？", a: "支付后 5 秒内自动确认。" }],
        summary_blocks: ["faq", "notice", "highlights", "order_meta", "breakdown", "trust_badges"],
      },
    );
    const { container, unmount } = render(<CheckoutApp initial={makeInitial(order)} />);

    expect(container).toHaveTextContent("7×24 小时自动发货");
    expect(container).toHaveTextContent("支付宝安全收银");
    expect(container).toHaveTextContent("由星河商城提供售后服务");
    expect(container.querySelector("[data-checkout-custom-notice]")).toHaveAttribute(
      "data-notice-tone",
      "warning",
    );
    expect(container).toHaveTextContent("官方直连");
    expect(container).toHaveTextContent("全自动发货");
    expect(container.querySelector('[data-checkout-faq] [data-slot="collapsible-trigger"]')).toHaveTextContent("多久到账？");

    // Reordered summary blocks place FAQ before product details.
    const faqEl = container.querySelector("[data-checkout-faq]")!;
    const productEl = container.querySelector("[data-product-name]")!;
    expect(
      faqEl.compareDocumentPosition(productEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Keep the payment action primary and the status check secondary.
    const alipayBtn = container.querySelector("[data-alipay-launch]")!;
    const queryBtn = screen.getByRole("button", { name: "立即核验到账" });
    expect(alipayBtn).toHaveClass("checkout-primary-btn");
    expect(queryBtn).toHaveAttribute("data-variant", "outline");
    expect(queryBtn).not.toHaveClass("checkout-primary-btn");
    unmount();

    // Confirmed guide card renders on CONFIRMED orders.
    const confirmedOrder = makeOrder(
      {
        payment_instructions: null,
        checkout: {
          status: "CLOSED",
          expires_at: new Date(epoch + 1000).toISOString(),
          closed_at: new Date(epoch).toISOString(),
        },
        payment: { status: "CONFIRMED", basis: "INFERRED", received_amount_cents: 1901 },
      },
      {
        confirmed_guide: {
          title: "激活码已发放",
          body: "请前往会员中心领取卡密。",
          cta_label: "前往领取",
          cta_url: "https://shop.example.com/redeem",
        },
      },
    );
    const confirmedRender = render(<CheckoutApp initial={makeInitial(confirmedOrder)} />);
    expect(confirmedRender.container).toHaveTextContent("激活码已发放");
    expect(confirmedRender.container).toHaveTextContent("请前往会员中心领取卡密。");
    expect(screen.getByRole("link", { name: /前往领取/ })).toHaveAttribute(
      "href",
      "https://shop.example.com/redeem",
    );
    confirmedRender.unmount();
  });

  it("handles showcase cover, empty-summary brand preservation, inline actions reordering, logo QR overlay with hidden brand, and blob QR recovery", () => {
    // 1. Showcase with banner cover + show_brand=false keeps cover intact without rendering brand header.
    const showcaseCover = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder(
            {},
            {
              desktop_layout: "showcase",
              show_brand: false,
              banner_version: "c0a123456789",
            },
          ),
          { assetBaseUrl: "/api/public/v1/checkouts/pct1_custom/assets" },
        )}
      />,
    );
    expect(showcaseCover.container.querySelector("[data-checkout-page]")).toHaveAttribute(
      "data-has-showcase-cover",
      "true",
    );
    expect(showcaseCover.container.querySelector(".checkout-showcase-cover")).not.toBeNull();
    expect(showcaseCover.container.querySelector(".checkout-brand")).toBeNull();
    showcaseCover.unmount();

    // 2. Showcase with all summary panels hidden still preserves topbar brand!
    const showcaseNoSummary = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder(
            { requested_amount_cents: 1901 },
            {
              desktop_layout: "showcase",
              show_brand: true,
              show_product_name: false,
              show_merchant_order_no: false,
              show_amount_adjustment: false,
            },
          ),
        )}
      />,
    );
    expect(showcaseNoSummary.container.querySelector("[data-checkout-summary]")).toBeNull();
    expect(showcaseNoSummary.container.querySelector("header .checkout-brand")).not.toBeNull();
    showcaseNoSummary.unmount();

    // 3. Reordering "actions" above "qr" uses data-checkout-inline-actions instead of CardFooter data-checkout-actions.
    const inlineActions = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder(
            {},
            {
              desktop_layout: "showcase",
              payment_blocks: ["header", "amount", "actions", "qr", "instructions"],
            },
          ),
        )}
      />,
    );
    const payment = inlineActions.container.querySelector("[data-checkout-payment]")!;
    expect(payment.querySelector('[data-checkout-inline-actions="true"]')).not.toBeNull();
    expect(inlineActions.container.querySelector("[data-checkout-layout] > [data-checkout-actions]")).toBeNull();
    inlineActions.unmount();

    // 4. qr_center_badge="logo" with show_brand=false still renders QR center logo overlay.
    const hiddenBrandLogoQr = render(
      <CheckoutApp
        initial={makeInitial(
          makeOrder(
            {},
            {
              show_brand: false,
              qr_center_badge: "logo",
              logo_version: "a0b123456789",
            },
          ),
          { logoBaseUrl: "/api/public/v1/checkouts/pct1_custom/logo.png" },
        )}
      />,
    );
    expect(hiddenBrandLogoQr.container.querySelector(".checkout-qr-logo-badge")).not.toBeNull();
    hiddenBrandLogoQr.unmount();

    // 5. Blob QR URL recovers automatically when initial.qrUrl changes without appending ?retry=.
    const initialBlob = makeInitial(makeOrder(), {
      previewMode: true,
      qrUrl: "blob:http://127.0.0.1:6193/first-qr",
    });
    const { container, rerender, unmount } = render(<CheckoutApp initial={initialBlob} />);
    const qrImg = container.querySelector("[data-qr-image]") as HTMLImageElement;
    expect(qrImg).not.toBeNull();
    fireEvent.error(qrImg);
    expect(container.querySelector("[data-qr-image]")).toBeNull();

    rerender(
      <CheckoutApp
        initial={makeInitial(makeOrder(), {
          previewMode: true,
          qrUrl: "blob:http://127.0.0.1:6193/second-qr",
        })}
      />,
    );
    const recoveredImg = container.querySelector("[data-qr-image]") as HTMLImageElement;
    expect(recoveredImg).not.toBeNull();
    expect(recoveredImg.getAttribute("src")).toBe("blob:http://127.0.0.1:6193/second-qr");
    unmount();
  });
});
