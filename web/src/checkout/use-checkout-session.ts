import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { resolveCheckoutDisplay } from "../../../src/shared/checkout-display";
import { getCheckoutMessages, isResolvedCheckoutLocale, type ResolvedCheckoutLocale } from "../../../src/shared/checkout-i18n";
import type { CheckoutInitial } from "../../../src/shared/checkout-view";
import { navigateToReturnUrl } from "./alipay-launch";
import { createCheckoutController, initialSnapshot } from "./controller";
import { checkoutLocale, paymentView } from "./payment-view";

const CHECKOUT_LOCALE_STORAGE_KEY = "perpay:checkout-locale";

// Clipboard writes and launches have independent lifetimes. The page can
// lose authority over both while a browser promise is still pending.
function gesture() {
  let owner: symbol | undefined;
  return {
    begin() {
      const token = owner = Symbol();
      return () => token === owner;
    },
    cancel() { owner = undefined; },
  };
}

export function useCheckoutSession(initial: CheckoutInitial) {
  const [gestures] = useState(() => ({ launch: gesture(), clipboard: gesture() }));
  const isPreview = Boolean(initial.previewMode);
  const [controller] = useState(() => createCheckoutController(initial));
  const liveState = useSyncExternalStore(
    controller.subscribe,
    controller.getViewSnapshot,
    controller.getServerSnapshot,
  );
  const preview = useMemo(() => isPreview ? initialSnapshot(initial, true) : null, [initial, isPreview]);
  const state = preview ?? liveState;

  const order = state.order;
  const [manualLocale, setManualLocale] = useState<ResolvedCheckoutLocale | null>(null);
  const [autoReturnCancelled, setAutoReturnCancelled] = useState(false);
  const returnLink = useRef<HTMLAnchorElement>(null);
  const display = useMemo(
    () => resolveCheckoutDisplay(order?.display, initial),
    [order?.display, initial],
  );
  const showLocaleToggle = display.show_locale_toggle;
  const [localeToggleSeen, setLocaleToggleSeen] = useState(showLocaleToggle);

  const allowOverride = !isPreview && state.initialized && (showLocaleToggle || (!order && localeToggleSeen));
  const locale = allowOverride && manualLocale ? manualLocale : checkoutLocale(initial, state);
  const messages = getCheckoutMessages(locale);
  const status = paymentView(state, initial, display, messages);
  const { returnUrl } = status;
  const autoReturnSeconds = state.visual === "CONFIRMED" && returnUrl &&
    state.initialized && !state.revalidatingAfterRestore && !state.message && !autoReturnCancelled
    ? display.auto_return_seconds
    : null;

  useEffect(() => {
    if (isPreview) return;
    return controller.start(() => {
      gestures.launch.cancel();
      gestures.clipboard.cancel();
    });
  }, [controller, isPreview, gestures]);

  useEffect(() => {
    if (isPreview) return;
    try {
      const saved = window.sessionStorage.getItem(CHECKOUT_LOCALE_STORAGE_KEY);
      if (isResolvedCheckoutLocale(saved)) setManualLocale(saved);
    } catch {
      // Session storage may be unavailable in restricted contexts.
    }
  }, [isPreview]);
  useEffect(() => {
    if (showLocaleToggle) setLocaleToggleSeen(true);
  }, [showLocaleToggle]);
  function handleLocaleChange(next: ResolvedCheckoutLocale) {
    setManualLocale(next);
    if (!isPreview) {
      try {
        window.sessionStorage.setItem(CHECKOUT_LOCALE_STORAGE_KEY, next);
      } catch {
        // Session persistence is optional.
      }
    }
  }

  const subject = state.visual !== "UNAVAILABLE" && display.show_merchant_order_no && order?.merchant_order_no
    ? order.merchant_order_no
    : status.copy.heading;
  useEffect(() => {
    document.documentElement.lang = locale;
    if (!isPreview) {
      document.title = state.visual === "CONFIRMED"
        ? messages.confirmedTabTitle(display.name)
        : messages.pageTitle(subject, display.name);
    }
  }, [locale, isPreview, state.visual, display.name, messages, subject]);

  useEffect(() => {
    if (!["CONFIRMED", "UNAVAILABLE", "RATE_LIMITED"].includes(state.visual)) {
      setAutoReturnCancelled(false);
    }
  }, [state.visual]);
  useEffect(() => {
    if (isPreview || !returnUrl || autoReturnSeconds === null) return;
    return controller.startAutoReturn(autoReturnSeconds, () => {
      setAutoReturnCancelled(true);
      navigateToReturnUrl(returnUrl);
    });
  }, [controller, isPreview, returnUrl, autoReturnSeconds]);

  function stayOnPage() {
    if (isPreview) return;
    setAutoReturnCancelled(true);
    returnLink.current?.focus();
  }

  return {
    isPreview, preview, controller, state, display, locale, messages, status, gestures,
    handleLocaleChange, returnLink, autoReturnSeconds, stayOnPage,
    cancelAutoReturn: () => setAutoReturnCancelled(true),
  };
}
