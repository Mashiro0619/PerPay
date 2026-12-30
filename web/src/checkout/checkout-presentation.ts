import type { CheckoutSummaryBlock, ResolvedCheckoutDisplay } from "../../../src/shared/checkout-display";
import type { CheckoutMessages } from "../../../src/shared/checkout-i18n";
import { checkoutMoney, checkoutState, type CheckoutViewOrder } from "../../../src/shared/checkout-view";
import type { CheckoutSnapshot } from "./controller";
import type { paymentView } from "./payment-view";

// Keep the last verified amount visible when a 503 changes the heading.
export function checkoutAmount(
  order: CheckoutViewOrder | null,
  canPay: boolean,
  showAmountAdjustment: boolean,
  labels: CheckoutMessages["amountLabels"],
) {
  const orderState = order && checkoutState(order);
  const payable = orderState === "UNPAID" ? order?.payment_instructions ?? null : null;
  const paidAmount = orderState === "CONFIRMED" ? order?.payment.received_amount_cents ?? null : null;
  const cents = payable?.payable_amount_cents ?? paidAmount ?? order?.requested_amount_cents ?? 0;
  const adjustmentCents = payable && order ? cents - order.requested_amount_cents : 0;
  return {
    payable, cents, formattedAmount: checkoutMoney(cents),
    showHeroAmount: orderState === "UNPAID" || orderState === "CONFIRMED",
    amountIntegerDigits: Math.floor(cents / 100).toString().length,
    amountLabel: payable ? labels.payable : paidAmount != null ? labels.paid : labels.order,
    adjustmentCents,
    formattedAdjustment: adjustmentCents === 0 ? "" : (adjustmentCents < 0 ? "-" : "") + checkoutMoney(Math.abs(adjustmentCents)),
    showAdjustmentDetails: canPay && adjustmentCents !== 0 && showAmountAdjustment,
  };
}

export function checkoutSummary(
  order: CheckoutViewOrder | null,
  display: ResolvedCheckoutDisplay,
  showAdjustmentDetails: boolean,
) {
  const hasOrderProduct = Boolean(order && display.show_product_name && order.product_name);
  const hasOrderNumber = Boolean(order && display.show_merchant_order_no && order.merchant_order_no);
  const orderNo = order?.merchant_order_no ?? "";
  const suffix = orderNo.slice(-8);
  const shortOrderNo = orderNo.length <= 14 ? orderNo : "…" + (suffix.replace(/^[._-]+/u, "") || suffix);
  const hasOrderMeta = hasOrderProduct || hasOrderNumber;
  const hasRefundAlert = Boolean(order && order.refund.status !== "NONE");
  const visible: Record<CheckoutSummaryBlock, boolean> = {
    notice: Boolean(display.notice), order_meta: hasOrderMeta, breakdown: showAdjustmentDetails,
    highlights: display.highlights.length > 0, trust_badges: display.trust_badges.length > 0, faq: display.faq.length > 0,
  };
  const summaryBlocks = order ? display.summary_blocks.filter((block) => visible[block]) : [];
  return {
    hasOrderProduct, hasOrderNumber, shortOrderNo, hasOrderMeta, hasRefundAlert,
    summaryBlocks, hasSummaryBody: hasRefundAlert || summaryBlocks.length > 0,
  };
}

export function checkoutLayout(
  state: CheckoutSnapshot, display: ResolvedCheckoutDisplay, phase: ReturnType<typeof paymentView>["phase"],
  hasSummaryBody: boolean, bannerUrl: string | null,
) {
  const { order } = state;
  const {
    show_brand: showBrand, show_product_name: showProductName, show_countdown: showCountdown,
    show_theme_toggle: showThemeToggle, show_locale_toggle: showLocaleToggle,
  } = display;
  const layout = display.desktop_layout;
  const twoColumns = hasSummaryBody &&
    layout !== "compact" && layout !== "receipt" && layout !== "cashier";
  const splitActive = layout === "split" && twoColumns;
  const showcaseActive = layout === "showcase" && twoColumns;
  const fullBleedSplit = splitActive || showcaseActive;
  const showBanner = Boolean(order && (layout === "banner" || (bannerUrl && layout !== "showcase")));
  const cardBanner = showBanner && !splitActive;
  const hasChrome = Boolean(order && layout === "terminal");
  const embedsBrandInCard = Boolean(
    order && (
      layout === "banner" ||
      layout === "terminal" ||
      layout === "cashier" ||
      layout === "receipt" ||
      (layout === "showcase" && hasSummaryBody)
    ),
  );
  const showTopbarBrand = showBrand && !embedsBrandInCard;

  function statusSlot() {
    if (!order) return state.visual === "RATE_LIMITED" ? "rate_limited" : "topbar";
    if (phase === "loading" || state.suspended) return "pay_header";
    if (phase !== "pay" || !showCountdown) return null;
    if (layout === "terminal" || (layout === "cashier" && showBrand)) return layout;
    return "pay_header";
  }

  const statusLocation = statusSlot();
  const hasHeader =
    showTopbarBrand || statusLocation === "topbar" || showLocaleToggle || showThemeToggle;
  const actionsInline = display.payment_blocks[display.payment_blocks.length - 1] !== "actions";

  function desktopWidth() {
    if (fullBleedSplit) return "md:max-w-none md:px-0 md:py-0";
    if (!order) return;
    if (layout === "cashier") return "md:max-w-[40rem]";
    if (layout === "receipt") return "md:max-w-[28.5rem]";
    if (!twoColumns) return;
    return showProductName
      ? "md:max-w-[49rem] lg:max-w-[54rem] xl:max-w-[56rem] md:px-6"
      : "md:max-w-3xl lg:max-w-3xl md:px-6";
  }

  return {
    layout, twoColumns, splitActive, showcaseActive, fullBleedSplit, showBanner, cardBanner, hasChrome,
    showTopbarBrand, statusLocation, hasHeader, actionsInline, desktopWidth: desktopWidth(),
  };
}
