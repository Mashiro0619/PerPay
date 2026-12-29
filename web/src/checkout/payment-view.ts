import { AlertCircle, Ban, CheckCircle2, Clock } from "lucide-react";
import type { ResolvedCheckoutDisplay } from "../../../src/shared/checkout-display";
import {
  isResolvedCheckoutLocale,
  resolveCheckoutLocale,
  type CheckoutMessages,
} from "../../../src/shared/checkout-i18n";
import { merchantReturnUrl, type CheckoutInitial } from "../../../src/shared/checkout-view";
import type { CheckoutSnapshot } from "./controller";

export function checkoutLocale(initial: CheckoutInitial, { initialized, order }: CheckoutSnapshot) {
  if (initial.previewMode) return initial.resolvedLocale ?? "zh-CN";
  const configured = order?.display?.locale;
  if (!initialized && initial.resolvedLocale) return initial.resolvedLocale;
  if (isResolvedCheckoutLocale(configured)) return configured;
  if (!initialized || configured !== "auto") return initial.resolvedLocale ?? "zh-CN";
  if (initial.checkout?.display?.locale === "auto" && initial.resolvedLocale) return initial.resolvedLocale;
  return resolveCheckoutLocale("auto", typeof navigator !== "undefined" ? navigator.languages : null);
}

export function checkoutNotices({ message, feedback, order }: CheckoutSnapshot, { controller }: CheckoutMessages) {
  const step = order?.verification;
  return {
    message: message && controller[message],
    feedback: feedback === "queueWaiting"
      ? step ? controller.queueWaiting(step.retry_after_seconds) : controller.syncing
      : feedback && controller[feedback],
  };
}

// A suspended payment looks expired locally. Merchant actions still require the server's state.
const STATUS = {
  UNPAID: { tone: "neutral", Icon: AlertCircle, allowReturn: false },
  CONFIRMED: { tone: "success", Icon: CheckCircle2, allowReturn: true },
  EXPIRED: { tone: "warning", Icon: Clock, allowReturn: true },
  CLOSED: { tone: "neutral", Icon: Ban, allowReturn: true },
  DISPUTED: { tone: "danger", Icon: AlertCircle, allowReturn: true },
  UNAVAILABLE: { tone: "danger", Icon: AlertCircle, allowReturn: true },
  RATE_LIMITED: { tone: "danger", Icon: AlertCircle, allowReturn: false },
  NOT_FOUND: { tone: "danger", Icon: AlertCircle, allowReturn: false },
} as const;

function paymentPhase(state: CheckoutSnapshot, initial: CheckoutInitial) {
  if (state.visual !== "UNPAID" || state.suspended) return "terminal";
  if (!state.initialized || state.revalidatingAfterRestore) return "loading";
  if (!state.order?.payment_instructions) return "terminal";
  if (!initial.qrUrl && !(initial.previewMode && state.qrAvailable)) return "terminal";
  if (state.unavailable || !state.qrAvailable) return "paused";
  return state.reviewing ? "review" : "pay";
}

export function paymentView(
  state: CheckoutSnapshot,
  initial: CheckoutInitial,
  display: ResolvedCheckoutDisplay,
  messages: CheckoutMessages,
) {
  const { visual, suspended, order } = state;
  const phase = paymentPhase(state, initial);
  const copy = messages.states[visual];
  const { actions } = messages;
  const openPayment = phase === "pay" || phase === "review" || phase === "paused";

  function heading() {
    if (phase === "loading") return messages.loadingHeading;
    if (suspended || phase === "paused") return messages.suspendedHeading;
    if (phase === "review") return actions.reviewPayment;
    return phase === "pay" && display.pay_heading || copy.heading;
  }

  function detail() {
    if (suspended) return messages.suspendedDetail;
    switch (visual) {
      case "CONFIRMED": return [copy.detail, display.confirmed_detail].filter(Boolean).join(" ");
      case "EXPIRED": return display.show_expired_detail ? display.expired_detail ?? copy.detail : "";
      case "DISPUTED": return display.show_disputed_detail ? display.disputed_detail ?? copy.detail : "";
      case "CLOSED": return display.show_closed_detail ? display.closed_detail ?? copy.detail : "";
      case "NOT_FOUND": return initial.notFoundDetail ?? copy.detail;
      default: return copy.detail;
    }
  }

  function queryLabel() {
    if (visual === "NOT_FOUND") return null;
    if (!order) return actions.retryOrder;
    if (visual === "CONFIRMED") return null;
    if (openPayment && !state.reviewing && (phase !== "paused" || state.unavailable)) {
      return display.query_button_label ?? actions.queryOpen;
    }
    if (visual === "DISPUTED") return actions.queryDisputed;
    if (visual === "CLOSED") return actions.queryClosed;
    return actions.queryTerminal;
  }

  const { tone, Icon } = STATUS[suspended ? "EXPIRED" : visual];
  return {
    phase, openPayment, copy, tone, Icon,
    ...checkoutNotices(state, messages),
    heading: heading(),
    detail: detail(),
    query: queryLabel(),
    returnUrl: STATUS[visual].allowReturn ? merchantReturnUrl(order?.return_url, initial.internalReturnUrl) : null,
  };
}
