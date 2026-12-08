import { checkoutHelpUrl } from "../../../src/shared/checkout-help";
import {
  formatCheckoutTemplate,
  resolveCheckoutDisplay,
} from "../../../src/shared/checkout-display";
import {
  getCheckoutMessages,
  isResolvedCheckoutLocale,
  RESOLVED_CHECKOUT_LOCALE_LABELS,
  RESOLVED_CHECKOUT_LOCALES,
  resolveCheckoutLocale,
  type CheckoutMessages,
  type ResolvedCheckoutLocale,
} from "../../../src/shared/checkout-i18n";
import { alipayQrLaunchUrl } from "../../../src/shared/collection-code";
import { cn } from "cn";
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Info,
  Languages,
  Maximize,
  RefreshCw,
  WalletCards,
} from "lucide-react";
import { Button, buttonVariants } from "../components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Separator } from "../components/ui/separator";
import { Spinner } from "../components/ui/spinner";
import { ThemeControl } from "../theme";
import {
  checkoutMoney,
  merchantReturnUrl,
  type CheckoutInitial,
} from "../../../src/shared/checkout-view";
import {
  copyCheckoutAmount,
  isAlipaySchemeBlockedBrowser,
  navigateToAlipayScheme,
  navigateToReturnUrl,
} from "./alipay-launch";
import { createCheckoutController } from "./controller";
import { useQrDownload } from "./use-qr-download";
import { AlipayLogo } from "./AlipayLogo";
import "./checkout-layout.css";

import CheckoutQrDialog from "./CheckoutQrDialog";

const CHECKOUT_LOCALE_STORAGE_KEY = "perpay:checkout-locale";

function LocaleControl({
  value,
  onChange,
  labels,
  className,
  menuClassName,
}: {
  value: ResolvedCheckoutLocale;
  onChange: (next: ResolvedCheckoutLocale) => void;
  labels: CheckoutMessages["localeSwitcher"];
  className?: string;
  menuClassName?: string;
}) {
  const currentLabel = RESOLVED_CHECKOUT_LOCALE_LABELS[value];
  return (
    <div className={className} data-checkout-locale-control>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={labels.ariaCurrent(currentLabel)}
              title={labels.ariaCurrent(currentLabel)}
            />
          }
        >
          <Languages aria-hidden="true" />
          <span className="sr-only">{labels.label}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={menuClassName}>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next) => {
              if (isResolvedCheckoutLocale(next)) onChange(next);
            }}
          >
            {RESOLVED_CHECKOUT_LOCALES.map((code) => (
              <DropdownMenuRadioItem key={code} value={code}>
                {RESOLVED_CHECKOUT_LOCALE_LABELS[code]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function CheckoutApp({ initial }: { initial: CheckoutInitial }) {
  const [controller] = useState(() => createCheckoutController(initial));
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  const [expanded, setExpanded] = useState(false),
    [qrFailed, setQrFailed] = useState(false),
    [qrRetry, setQrRetry] = useState(0),
    [logoFailed, setLogoFailed] = useState(false),
    [launchingAlipay, setLaunchingAlipay] = useState(false),
    [launchHint, setLaunchHint] = useState(""),
    [copyToast, setCopyToast] = useState(""),
    [copiedField, setCopiedField] = useState<"amount" | "orderNo" | null>(null),
    [autoReturnLeft, setAutoReturnLeft] = useState<number | null>(null),
    [autoReturnCancelled, setAutoReturnCancelled] = useState(false),
    [manualLocale, setManualLocale] = useState<ResolvedCheckoutLocale | null>(null);
  const qrImage = useRef<HTMLImageElement>(null),
    brandLogoImage = useRef<HTMLImageElement>(null),
    lastZoomTrigger = useRef<HTMLButtonElement | null>(null),
    localeToggleWasEnabled = useRef(Boolean(initial.checkout?.display?.show_locale_toggle)),
    qrRetryButton = useRef<HTMLButtonElement>(null),
    returnLink = useRef<HTMLAnchorElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    wasExpanded = useRef(false),
    mounted = useRef(true),
    launchToken = useRef(0),
    copyToastTimer = useRef<number | null>(null);
  function openQrDialog(trigger: HTMLButtonElement | null) {
    lastZoomTrigger.current = trigger;
    setExpanded(true);
  }
  useEffect(() => controller.start(), [controller]);
  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(CHECKOUT_LOCALE_STORAGE_KEY);
      if (isResolvedCheckoutLocale(saved)) setManualLocale(saved);
    } catch {
      // Session storage may be unavailable in restricted contexts.
    }
  }, []);
  const order = state.order;
  const display = resolveCheckoutDisplay(order?.display, {
    systemName: initial.systemName,
    helpUrl: initial.helpUrl,
    showProductName: initial.showProductName,
  });
  const showLocaleToggle = display.show_locale_toggle;
  const [localeToggleSeen, setLocaleToggleSeen] = useState(showLocaleToggle);
  useEffect(() => {
    if (showLocaleToggle) {
      localeToggleWasEnabled.current = true;
      setLocaleToggleSeen(true);
    }
  }, [showLocaleToggle]);
  const effectiveManualLocale =
    state.initialized && (showLocaleToggle || (!order && localeToggleSeen))
      ? manualLocale
      : null;
  const configuredLocale = order?.display?.locale;
  const initialLocaleWasAuto = initial.checkout?.display?.locale === "auto";
  const baseLocale = !state.initialized
    ? (initial.resolvedLocale ??
      (isResolvedCheckoutLocale(configuredLocale) ? configuredLocale : "zh-CN"))
    : isResolvedCheckoutLocale(configuredLocale)
      ? configuredLocale
      : configuredLocale === "auto"
        ? (initialLocaleWasAuto && initial.resolvedLocale
            ? initial.resolvedLocale
            : resolveCheckoutLocale(
                "auto",
                typeof navigator !== "undefined" ? navigator.languages : null,
              ))
        : (initial.resolvedLocale ?? "zh-CN");
  const locale = effectiveManualLocale ?? baseLocale;
  useEffect(() => {
    controller.setLocaleOverride(effectiveManualLocale);
  }, [controller, effectiveManualLocale]);
  function handleLocaleChange(next: ResolvedCheckoutLocale) {
    setManualLocale(next);
    controller.setLocaleOverride(next);
    try {
      window.sessionStorage.setItem(CHECKOUT_LOCALE_STORAGE_KEY, next);
    } catch {
      // Session persistence is optional.
    }
  }
  const messages = getCheckoutMessages(locale);
  const copy = messages.states[state.visual];
  const systemName = display.name;
  const helpLabel = display.has_custom_help_label
    ? display.help_label
    : messages.helpDefaultLabel;
  const brandAccent = display.brand_accent;
  const logoUrl =
    initial.logoBaseUrl && display.logo_version
      ? `${initial.logoBaseUrl}?v=${display.logo_version}`
      : null;
  const showBrand = display.show_brand;
  const showProductName = display.show_product_name;
  const showMerchantOrderNo = display.show_merchant_order_no;
  const showCountdown = display.show_countdown;
  const showAmountAdjustment = display.show_amount_adjustment;
  const showAlipayLaunch = display.show_alipay_launch;
  const showThemeToggle = display.show_theme_toggle;
  const awaitingStartup = state.visual === "UNPAID" && !state.initialized;
  const canPay =
    state.initialized &&
    state.visual === "UNPAID" &&
    !state.suspended &&
    !!order?.payment_instructions &&
    state.qrAvailable &&
    !!initial.qrUrl;
  const directLaunchUrl = order?.payment_instructions?.collection_code_payload
    ? alipayQrLaunchUrl(order.payment_instructions.collection_code_payload)
    : null;
  const canLaunchAlipay =
    showAlipayLaunch &&
    canPay &&
    (directLaunchUrl !== null || Boolean(initial.alipayLaunchAvailable));
  const qrSource =
    initial.qrUrl +
    (qrRetry
      ? (initial.qrUrl.includes("?") ? "&" : "?") + "retry=" + qrRetry
      : "");
  const download = useQrDownload(
    qrImage,
    canPay && !qrFailed,
    systemName,
    messages.qr,
  );
  function showCopyToast(message: string, field: "amount" | "orderNo" | null = null) {
    if (!mounted.current) return;
    download.clearMessage();
    setCopyToast(message);
    setCopiedField(field);
    if (copyToastTimer.current !== null) window.clearTimeout(copyToastTimer.current);
    copyToastTimer.current = window.setTimeout(() => {
      copyToastTimer.current = null;
      if (mounted.current) {
        setCopyToast("");
        setCopiedField(null);
      }
    }, 2400);
  }
  async function handleCopyValue(
    value: string,
    successMessage: string,
    field: "amount" | "orderNo",
  ) {
    const copied = await copyCheckoutAmount(value);
    showCopyToast(copied ? successMessage : messages.copyUnsupported, copied ? field : null);
  }
  useEffect(() => {
    if (!canPay) {
      launchToken.current += 1;
      setExpanded(false);
      setQrFailed(false);
      setLaunchingAlipay(false);
      setLaunchHint("");
      if (wasExpanded.current) heading.current?.focus();
    } else if (qrFailed && wasExpanded.current) {
      qrRetryButton.current?.focus();
    }
    wasExpanded.current = canPay && expanded;
  }, [canPay, expanded, qrFailed]);
  useEffect(() => {
    if (state.unavailable) {
      launchToken.current += 1;
      setLaunchingAlipay(false);
    }
  }, [state.unavailable]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      launchToken.current += 1;
      if (copyToastTimer.current !== null) {
        window.clearTimeout(copyToastTimer.current);
        copyToastTimer.current = null;
      }
    };
  }, []);
  useEffect(() => {
    if (state.feedback) {
      setLaunchHint("");
      setCopyToast("");
      download.clearMessage();
    }
  }, [state.feedback, download.clearMessage]);
  useEffect(() => {
    if (!launchHint) return;
    setCopyToast("");
    download.clearMessage();
    const timer = window.setTimeout(() => {
      setLaunchHint("");
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [launchHint, download.clearMessage]);
  useEffect(() => {
    const img = brandLogoImage.current;
    if (logoUrl && img && img.complete && img.naturalWidth === 0) {
      setLogoFailed(true);
      return;
    }
    setLogoFailed(false);
  }, [logoUrl]);
  useEffect(() => {
    if (download.message) setCopyToast("");
  }, [download.message]);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    if (state.visual === "CONFIRMED") {
      document.title = messages.confirmedTabTitle(systemName);
      return;
    }
    const subject =
      order && showMerchantOrderNo && order.merchant_order_no
        ? order.merchant_order_no
        : copy.heading;
    document.title = messages.pageTitle(subject, systemName);
  }, [state.visual, order, showMerchantOrderNo, copy.heading, systemName, messages]);
  const cents =
    order?.payment_instructions?.payable_amount_cents ??
    order?.payment.received_amount_cents ??
    order?.requested_amount_cents ??
    0;
  const formattedAmount = checkoutMoney(cents);
  const amountIntegerDigits = Math.floor(cents / 100).toString().length;
  const amountLabel = order?.payment_instructions
    ? messages.amountLabels.payable
    : order?.payment.received_amount_cents != null
      ? messages.amountLabels.paid
      : messages.amountLabels.order;
  const adjustmentCents = order?.payment_instructions
    ? order.payment_instructions.payable_amount_cents -
      order.requested_amount_cents
    : 0;
  const formattedAdjustment = adjustmentCents > 0 ? checkoutMoney(adjustmentCents) : "";
  const showAdjustmentDetails =
    canPay && adjustmentCents > 0 && showAmountAdjustment;
  const remaining = order
    ? Math.max(
        0,
        Math.ceil((Date.parse(order.checkout.expires_at) - state.now) / 1000),
      )
    : 0;
  const countdown =
    (remaining >= 3600
      ? String(Math.floor(remaining / 3600)).padStart(2, "0") + ":"
      : "") +
    String(Math.floor(remaining / 60) % 60).padStart(2, "0") +
    ":" +
    String(remaining % 60).padStart(2, "0");
  const returnUrl = [
    "CONFIRMED",
    "CLOSED",
    "EXPIRED",
    "DISPUTED",
    "UNAVAILABLE",
  ].includes(state.visual)
    ? merchantReturnUrl(order?.return_url, initial.internalReturnUrl)
    : null;
  const autoReturnSeconds = display.auto_return_seconds;
  useEffect(() => {
    if (state.visual !== "CONFIRMED") {
      setAutoReturnLeft(null);
      if (state.visual !== "UNAVAILABLE" && state.visual !== "RATE_LIMITED") {
        setAutoReturnCancelled(false);
      }
    }
  }, [state.visual]);
  useEffect(() => {
    if (
      !state.initialized ||
      state.revalidatingAfterRestore ||
      state.visual !== "CONFIRMED" ||
      !returnUrl ||
      autoReturnSeconds === null ||
      autoReturnCancelled
    ) {
      setAutoReturnLeft(null);
      return;
    }
    let seconds = autoReturnSeconds;
    setAutoReturnLeft(seconds);
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      seconds -= 1;
      if (seconds <= 0) {
        window.clearInterval(timer);
        setAutoReturnLeft(0);
        setAutoReturnCancelled(true);
        navigateToReturnUrl(returnUrl);
        return;
      }
      setAutoReturnLeft(seconds);
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [
    state.initialized,
    state.revalidatingAfterRestore,
    state.visual,
    returnUrl,
    autoReturnSeconds,
    autoReturnCancelled,
  ]);
  const autoReturnActive = Boolean(
    state.visual === "CONFIRMED" &&
      !state.revalidatingAfterRestore &&
      returnUrl &&
      autoReturnSeconds !== null &&
      !autoReturnCancelled &&
      autoReturnLeft !== null &&
      autoReturnLeft > 0,
  );
  const helpUrl = checkoutHelpUrl(display.help_url);
  const retryAllowed =
    state.visual !== "NOT_FOUND" &&
    (!order ||
      ["UNPAID", "EXPIRED", "CLOSED", "DISPUTED", "UNAVAILABLE", "RATE_LIMITED"].includes(
        state.visual,
      ));
  const blocked = state.busy || state.unavailable || state.retryAt > Date.now();
  const reloadPath = initial.apiUrl.startsWith("/api/public/v1/checkouts/")
    ? "/checkout/" + initial.apiUrl.slice("/api/public/v1/checkouts/".length)
    : "";

  const stateTone: "success" | "warning" | "danger" | "neutral" =
    state.visual === "CONFIRMED"
      ? "success"
      : state.visual === "DISPUTED" ||
          state.visual === "NOT_FOUND" ||
          state.visual === "UNAVAILABLE" ||
          state.visual === "RATE_LIMITED"
        ? "danger"
        : state.visual === "EXPIRED" || state.suspended
          ? "warning"
          : "neutral";

  const terminalIcon = order && !canPay && !awaitingStartup ? (
    <div className="checkout-state-icon" data-tone={stateTone} aria-hidden="true">
      {state.visual === "CONFIRMED" ? (
        <CheckCircle2 />
      ) : state.visual === "EXPIRED" || state.suspended ? (
        <Clock />
      ) : state.visual === "CLOSED" ? (
        <Ban />
      ) : (
        <AlertCircle />
      )}
    </div>
  ) : null;

  const headingText = awaitingStartup
    ? messages.loadingHeading
    : state.suspended
      ? messages.suspendedHeading
      : copy.heading;

  const statusDetail =
    state.visual === "CONFIRMED"
      ? (display.confirmed_detail ?? copy.detail)
      : state.visual === "EXPIRED"
        ? (display.show_expired_detail ? (display.expired_detail ?? copy.detail) : "")
        : state.visual === "DISPUTED"
          ? (display.show_disputed_detail ? (display.disputed_detail ?? copy.detail) : "")
          : state.visual === "CLOSED"
            ? (display.show_closed_detail ? (display.closed_detail ?? copy.detail) : "")
            : state.visual === "NOT_FOUND"
              ? (initial.notFoundDetail ?? copy.detail)
              : copy.detail;

  const showStatusBadge = !(canPay && order && !showCountdown);
  const countdownUrgent = Boolean(
    canPay && order && showCountdown && remaining > 0 && remaining < 60,
  );
  const statusBadge = showStatusBadge ? (
    <Badge
      className="checkout-status-badge h-auto min-h-6 max-w-full whitespace-normal px-2.5 py-1 leading-none"
      data-countdown-urgent={countdownUrgent || undefined}
      variant={
        state.visual === "CONFIRMED"
          ? "success"
          : ["DISPUTED", "NOT_FOUND"].includes(state.visual)
            ? "destructive"
            : countdownUrgent
              ? "warning"
              : "secondary"
      }
    >
      {canPay && order ? (
        <>
          <span className="sr-only">{copy.badge}</span>
          <time
            className="tabular-nums"
            dateTime={order.checkout.expires_at}
            role="timer"
            aria-live="off"
            data-countdown
          >
            <span>{messages.countdownPrefix}</span>
            {countdown}
          </time>
        </>
      ) : awaitingStartup ? (
        messages.loadingBadge
      ) : state.suspended ? (
        messages.suspendedBadge
      ) : (
        copy.badge
      )}
    </Badge>
  ) : null;

  const exactPayableText = (cents / 100).toFixed(2);
  function handleDirectAlipayLaunch(event: MouseEvent<HTMLAnchorElement>) {
    if (state.unavailable) {
      event.preventDefault();
      return;
    }
    const token = ++launchToken.current;
    setLaunchingAlipay(false);
    if (isAlipaySchemeBlockedBrowser(navigator.userAgent)) {
      event.preventDefault();
      void copyCheckoutAmount(exactPayableText);
      setLaunchHint(messages.alipayLaunch.wechatBlocked);
      return;
    }
    setLaunchHint(messages.alipayLaunch.launching(formattedAmount));
    void copyCheckoutAmount(exactPayableText).then((copied) => {
      if (copied && launchToken.current === token) {
        setLaunchHint(messages.alipayLaunch.launchingCopied(formattedAmount));
      }
    });
  }
  async function handleDeferredAlipayLaunch() {
    if (launchingAlipay || !canLaunchAlipay || state.unavailable || !initial.apiUrl) return;
    const token = ++launchToken.current;
    if (isAlipaySchemeBlockedBrowser(navigator.userAgent)) {
      void copyCheckoutAmount(exactPayableText);
      setLaunchHint(messages.alipayLaunch.wechatBlocked);
      return;
    }
    // Start clipboard copy synchronously while transient user activation is still live.
    const copyPromise = copyCheckoutAmount(exactPayableText);
    setLaunchingAlipay(true);
    try {
      const latestSnapshot = await controller.ensureLatest();
      if (launchToken.current !== token) return;
      const latest = latestSnapshot.order;
      if (
        latestSnapshot.visual !== "UNPAID" ||
        latestSnapshot.suspended ||
        latestSnapshot.unavailable ||
        !latestSnapshot.qrAvailable ||
        !latest ||
        latest.checkout.status !== "OPEN" ||
        latest.payment.status !== "UNPAID"
      ) {
        setLaunchHint("");
        return;
      }
      const url = latest.payment_instructions?.collection_code_payload
        ? alipayQrLaunchUrl(latest.payment_instructions.collection_code_payload)
        : null;
      if (!url) {
        const refreshFailed =
          Boolean(latestSnapshot.message) || latestSnapshot.retryAt > Date.now();
        setLaunchHint(
          refreshFailed
            ? messages.alipayLaunch.unavailable
            : messages.alipayLaunch.unsupported,
        );
        return;
      }
      const latestCents = latest.payment_instructions!.payable_amount_cents;
      const latestExact = (latestCents / 100).toFixed(2);
      const copied =
        latestExact === exactPayableText
          ? await copyPromise
          : await copyCheckoutAmount(latestExact);
      if (launchToken.current !== token) return;
      const latestFormatted = checkoutMoney(latestCents);
      setLaunchHint(
        copied
          ? messages.alipayLaunch.launchingCopied(latestFormatted)
          : messages.alipayLaunch.launching(latestFormatted),
      );
      navigateToAlipayScheme(url);
    } catch {
      if (launchToken.current === token) {
        const current = controller.getSnapshot();
        if (current.visual === "UNPAID" && !current.suspended && !current.unavailable && current.qrAvailable) {
          setLaunchHint(messages.alipayLaunch.unavailable);
        } else {
          setLaunchHint("");
        }
      }
    } finally {
      if (launchToken.current === token) setLaunchingAlipay(false);
    }
  }

  const desktopQueryIsPrimary = canPay && !returnUrl;
  const hasActions = Boolean(canLaunchAlipay || retryAllowed || returnUrl);
  const isTerminalOrder = Boolean(order && !canPay && !awaitingStartup);
  const terminalNoteText = isTerminalOrder
    ? state.suspended
      ? messages.suspendedDetail
      : statusDetail
    : "";
  const showOpenInstructions = Boolean(
    canPay && !qrFailed && display.show_payment_instructions,
  );
  const sideBySideTerminalActions = Boolean(!canPay && returnUrl && retryAllowed);

  const hasOrderProduct = Boolean(order && showProductName && order.product_name);
  const hasOrderNumber = Boolean(order && showMerchantOrderNo && order.merchant_order_no);
  const hasOrderMeta = hasOrderProduct || hasOrderNumber;
  const hasRefundAlert = Boolean(order && order.refund.status !== "NONE");
  const customNotice = order ? display.notice : null;
  const hasSummaryBody = Boolean(
    order && (hasOrderMeta || showAdjustmentDetails || customNotice || hasRefundAlert),
  );
  const hasSummaryPanel = hasSummaryBody;
  const desktopLayout = display.desktop_layout;
  const useTwoColumns = hasSummaryPanel && desktopLayout !== "compact";
  const isSplitDesktop = desktopLayout === "split" && useTwoColumns;
  const hasRightFooterNote = Boolean(useTwoColumns && terminalNoteText);

  const desktopWidth = isSplitDesktop
    ? "max-w-[27.5rem] md:max-w-none md:px-0 md:py-0"
    : order
      ? !useTwoColumns
        ? "max-w-[27.5rem]"
        : !showProductName
          ? "max-w-[27.5rem] md:max-w-3xl lg:max-w-3xl md:px-6"
          : "max-w-[27.5rem] md:max-w-[49rem] lg:max-w-[54rem] xl:max-w-[56rem] md:px-6"
      : "max-w-[27.5rem]";

  const customPaymentInstructions = display.payment_instructions
    ? formatCheckoutTemplate(display.payment_instructions, {
        amount: formattedAmount,
        offset: formattedAdjustment,
      })
    : null;
  const customAdjustmentHint =
    showAdjustmentDetails && display.adjustment_hint
      ? formatCheckoutTemplate(display.adjustment_hint, {
          amount: formattedAmount,
          offset: formattedAdjustment,
        })
      : null;

  const isPrimaryMobileQuery =
    (!order && !returnUrl) || (canPay && !canLaunchAlipay);
  const actions = hasActions && (
    <CardFooter
      className={cn(
        "checkout-actions flex flex-col items-stretch gap-2 border-t-0 bg-transparent md:gap-2.5",
        order
          ? isTerminalOrder
            ? cn(
                "px-(--card-spacing) pt-1 pb-0 md:pb-(--card-spacing)",
                useTwoColumns &&
                  "md:col-start-3 md:row-start-3 md:rounded-none md:px-6 md:pt-0 md:pb-7 lg:px-8 lg:pb-8",
              )
            : cn(
                "mt-1 pt-0 md:mt-0",
                hasSummaryBody ? "pb-0 md:pb-1" : "pb-(--card-spacing)",
                useTwoColumns &&
                  "md:col-start-3 md:row-start-3 md:rounded-none md:px-6 md:pt-0 md:pb-7 lg:px-8 lg:pb-8",
              )
          : "px-0 pt-0 pb-0 md:px-8 md:pb-8",
      )}
      data-checkout-actions
    >
      <div
        className={cn(
          "flex w-full flex-col items-stretch gap-2.5",
          sideBySideTerminalActions
            ? "md:mx-auto md:grid md:max-w-[22rem] md:grid-cols-2"
            : order
              ? "md:mx-auto md:max-w-[18.5rem]"
              : "md:mx-auto md:max-w-[16rem]",
        )}
      >
        {returnUrl && (
          <div
            className={cn(
              "checkout-return-group flex w-full flex-col items-center gap-1.5",
              sideBySideTerminalActions && "md:h-full",
            )}
          >
            <a
              ref={returnLink}
              href={returnUrl}
              className={buttonVariants({
                size: "lg",
                className: cn(
                  "checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium tabular-nums",
                  sideBySideTerminalActions && "md:h-full",
                ),
              })}
              data-checkout-return-link
              onClick={() => setAutoReturnCancelled(true)}
            >
              <ArrowLeft aria-hidden="true" data-icon="inline-start" />
              {state.visual === "CONFIRMED"
                ? autoReturnActive
                  ? messages.actions.returnMerchantCountdown(autoReturnLeft!)
                  : messages.actions.returnMerchant
                : messages.actions.returnMerchantResolve}
            </a>
            {autoReturnActive && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="checkout-copy-trigger h-auto min-h-0 px-1 py-0 text-xs font-normal text-muted-foreground hover:bg-transparent! hover:text-foreground"
                data-checkout-cancel-auto-return
                onClick={() => {
                  setAutoReturnCancelled(true);
                  returnLink.current?.focus();
                }}
              >
                {messages.actions.stayOnPage}
              </Button>
            )}
          </div>
        )}
        {(canLaunchAlipay || retryAllowed) && (
          <div
            className={cn(
              "checkout-primary-actions flex w-full flex-col items-stretch gap-2.5 md:gap-2",
              sideBySideTerminalActions && "md:h-full",
            )}
          >
            {canLaunchAlipay &&
              (directLaunchUrl && !state.unavailable ? (
                <a
                  href={directLaunchUrl}
                  className={buttonVariants({
                    variant: "default",
                    size: "lg",
                    className:
                      "checkout-query-action checkout-alipay-launch h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
                  })}
                  data-alipay-launch
                  onClick={handleDirectAlipayLaunch}
                >
                  <ExternalLink aria-hidden="true" data-icon="inline-start" />
                  {messages.actions.openAlipay}
                </a>
              ) : (
                <Button
                  variant="default"
                  size="lg"
                  className="checkout-query-action checkout-alipay-launch h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium"
                  disabled={launchingAlipay || state.unavailable}
                  aria-busy={launchingAlipay || undefined}
                  data-alipay-launch
                  onClick={() => void handleDeferredAlipayLaunch()}
                >
                  {launchingAlipay ? (
                    <Spinner aria-hidden="true" data-icon="inline-start" />
                  ) : (
                    <ExternalLink aria-hidden="true" data-icon="inline-start" />
                  )}
                  {messages.actions.openAlipay}
                </Button>
              ))}
            {retryAllowed &&
              (state.initialized ? (
                <Button
                  key={!order ? "missing-retry" : canPay ? "open-query" : "terminal-refresh"}
                  variant={isPrimaryMobileQuery ? "default" : "secondary"}
                  size="lg"
                  className={cn(
                    "checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
                    desktopQueryIsPrimary && "checkout-desktop-primary",
                    sideBySideTerminalActions && "md:h-full",
                  )}
                  disabled={blocked}
                  aria-busy={state.busy || undefined}
                  onClick={() => {
                    launchToken.current += 1;
                    setLaunchingAlipay(false);
                    setLaunchHint("");
                    void controller.refresh(true);
                  }}
                >
                  {state.busy ? (
                    <Spinner aria-hidden="true" data-icon="inline-start" />
                  ) : (
                    <RefreshCw aria-hidden="true" data-icon="inline-start" />
                  )}
                  {!order
                    ? messages.actions.retryOrder
                    : canPay
                      ? messages.actions.queryOpen
                      : state.visual === "DISPUTED"
                        ? messages.actions.queryDisputed
                        : state.visual === "CLOSED"
                          ? messages.actions.queryClosed
                          : messages.actions.queryTerminal}
                </Button>
              ) : (
                <a
                  href={reloadPath}
                  className={buttonVariants({
                    variant: "secondary",
                    size: "lg",
                    className:
                      "checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
                  })}
                  data-checkout-reload
                >
                  <RefreshCw aria-hidden="true" data-icon="inline-start" />
                  {messages.actions.reloadPage}
                </a>
              ))}
          </div>
        )}
      </div>
      <div className="mt-1 flex min-h-[2.25rem] w-full items-start justify-center">
        <p
          className={cn(
            "checkout-action-feedback text-center text-sm text-muted-foreground transition-opacity duration-(--motion-fast)",
            !(launchHint || (!state.busy && state.feedback)) && "sr-only",
          )}
          role="status"
          data-checkout-action-feedback
        >
          {launchHint || state.feedback}
        </p>
      </div>
    </CardFooter>
  );

  const hasHeader =
    showBrand || (!order && Boolean(statusBadge)) || showLocaleToggle || showThemeToggle;

  // Balanced tracks center the content; intrinsic height keeps short screens scrollable.
  return (
    <div
      className="checkout-stage grid h-svh min-h-min grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto_1fr]"
      data-checkout-page
      data-desktop-layout={desktopLayout}
      data-checkout-accent={brandAccent !== "default" ? brandAccent : undefined}
      data-split-active={isSplitDesktop || undefined}
      data-has-two-columns={useTwoColumns || undefined}
      data-narrow-two-column={(useTwoColumns && !showProductName) || undefined}
    >
      {hasHeader && (
      <header
        className="checkout-topbar flex min-w-0 w-full items-center justify-between gap-3 self-start px-4 pt-3 pb-1 md:gap-4 md:px-6 md:pt-5 md:pb-2 lg:px-8 lg:pt-6"
      >
        {showBrand && (
          <span className="checkout-brand">
            <span className="checkout-brand-mark" aria-hidden="true">
              {logoUrl && !logoFailed ? (
                <img
                  ref={brandLogoImage}
                  src={logoUrl}
                  alt=""
                  width={32}
                  height={32}
                  decoding="async"
                  className="checkout-brand-logo block size-full object-cover"
                  data-checkout-brand-logo
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <WalletCards className="size-4" />
              )}
            </span>
            <span className="truncate text-sm font-semibold tracking-tight text-foreground md:text-base" title={systemName}>
              {systemName}
            </span>
          </span>
        )}
        {((!order && statusBadge) || showLocaleToggle || showThemeToggle) && (
          <div className={cn("flex shrink-0 items-center gap-2", !showBrand && "ml-auto")}>
            {!order && statusBadge && (
              <div
                className="flex shrink-0 items-center"
                data-checkout-status
              >
                {statusBadge}
              </div>
            )}
            {showLocaleToggle && (
              <LocaleControl
                value={locale}
                onChange={handleLocaleChange}
                labels={messages.localeSwitcher}
                className="checkout-theme-control shrink-0"
                menuClassName="checkout-theme-menu"
              />
            )}
            {showThemeToggle && (
              <ThemeControl
                iconOnly
                tooltip={false}
                className="checkout-theme-control shrink-0"
                menuClassName="checkout-theme-menu"
                labels={messages.theme}
              />
            )}
          </div>
        )}
      </header>
      )}
      <main
        className={cn(
          "mx-auto flex min-w-0 w-full flex-col gap-3 px-5 py-6 md:px-4 md:py-5",
          desktopWidth,
        )}
        id="checkout-main"
        data-checkout-root
      >
        <div
          role="status"
          data-checkout-notice-live
          className={state.message ? undefined : "sr-only"}
        >
          {state.message && (
            <Alert
              variant={state.message === messages.controller.online ? "default" : "warning"}
              className={cn(
                "checkout-notice-banner",
                state.message === messages.controller.online &&
                  "bg-muted/80 text-foreground *:data-[slot=alert-description]:text-foreground",
              )}
            >
              {state.message === messages.controller.online ? (
                <Info aria-hidden="true" />
              ) : (
                <AlertCircle aria-hidden="true" />
              )}
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
          )}
        </div>
        <Card
          className={cn(
            "checkout-card relative rounded-none bg-transparent ring-0 md:overflow-hidden md:rounded-2xl md:bg-card md:ring-1 md:ring-foreground/10",
            order
              ? cn(
                  "gap-3 py-0 [--card-spacing:0px] md:gap-3.5 md:py-(--card-spacing) md:[--card-spacing:--spacing(6)]",
                  useTwoColumns &&
                    "md:grid md:grid-cols-[minmax(0,43%)_auto_minmax(0,57%)] md:grid-rows-[auto_1fr_auto] md:gap-0 md:py-0 md:[--card-spacing:--spacing(4)]",
                  isTerminalOrder &&
                    cn(
                      "gap-3.5",
                      useTwoColumns
                        ? "md:min-h-[20rem] lg:min-h-[21rem]"
                        : "md:gap-4",
                    ),
                )
              : "gap-5 py-3 md:gap-5 md:py-9",
          )}
          data-checkout-layout
          data-has-order={!!order}
          data-terminal-order={isTerminalOrder || undefined}
          data-two-column={useTwoColumns || undefined}
        >
          <div
            className={cn(
              "flex min-w-0 flex-col",
              isTerminalOrder ? "gap-2.5 md:gap-3" : "gap-3",
              order &&
                useTwoColumns &&
                (hasActions
                  ? "md:col-start-3 md:row-start-1 md:row-span-2 md:gap-3.5 md:pt-7 md:pb-4 lg:pt-8 lg:pb-5"
                  : "md:col-start-3 md:row-start-1 md:row-span-3 md:gap-3.5 md:py-7 lg:py-8"),
              order && !canPay && useTwoColumns && "md:justify-center",
            )}
            data-checkout-payment
          >
                {canPay ? (
                  <CardHeader
                    className={cn(
                      "checkout-pay-header flex flex-row flex-wrap items-center justify-center gap-2",
                      useTwoColumns && "md:px-6 lg:px-8",
                    )}
                  >
                    <CardTitle className="flex min-w-0 items-center leading-none">
                      <h1
                        tabIndex={-1}
                        ref={heading}
                        className={cn(
                          "flex items-center justify-center gap-2 text-lg leading-snug font-semibold tracking-tight outline-none",
                          useTwoColumns && "md:justify-center lg:text-xl",
                        )}
                        data-status-heading
                      >
                        <AlipayLogo className="size-7 md:size-8" />
                        <span>{headingText}</span>
                      </h1>
                    </CardTitle>
                    {statusBadge && (
                      <div className="flex shrink-0 items-center" data-checkout-status>
                        {statusBadge}
                      </div>
                    )}
                  </CardHeader>
                ) : awaitingStartup ? (
                  <CardHeader
                    className={cn(
                      "checkout-terminal-header flex flex-col items-center gap-2.5 text-center",
                      useTwoColumns && "md:px-6 lg:px-8",
                    )}
                  >
                    <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2">
                      <CardTitle className="min-w-0">
                        <h1
                          tabIndex={-1}
                          ref={heading}
                          className={cn(
                            "flex items-center justify-center gap-2 text-lg font-semibold tracking-tight outline-none",
                            useTwoColumns && "md:justify-center md:text-xl lg:text-2xl",
                          )}
                          data-status-heading
                        >
                          <AlipayLogo className="size-6 md:size-8" />
                          <span>{headingText}</span>
                        </h1>
                      </CardTitle>
                      {statusBadge && (
                        <div className="flex shrink-0 items-center" data-checkout-status>
                          {statusBadge}
                        </div>
                      )}
                    </div>
                    <CardDescription className="max-w-sm text-center text-balance leading-relaxed">
                      {messages.loadingDescription}
                    </CardDescription>
                  </CardHeader>
                ) : order ? (
                  <CardHeader
                    className={cn(
                      "checkout-terminal-header flex flex-row flex-wrap items-center justify-center gap-2 text-center",
                      useTwoColumns && "md:px-6 lg:px-8",
                    )}
                  >
                    <CardTitle className="flex min-w-0 items-center leading-none">
                      <h1
                        tabIndex={-1}
                        ref={heading}
                        className={cn(
                          "flex items-center justify-center gap-2 text-lg leading-snug font-semibold tracking-tight outline-none",
                          useTwoColumns && "md:justify-center lg:text-xl",
                        )}
                        data-status-heading
                      >
                        {terminalIcon}
                        <span>{headingText}</span>
                      </h1>
                    </CardTitle>
                    {statusBadge && (
                      <div className="flex shrink-0 items-center" data-checkout-status>
                        {statusBadge}
                      </div>
                    )}
                  </CardHeader>
                ) : (
                  <CardHeader className="checkout-terminal-header flex flex-col items-center gap-2.5 px-0 text-center md:gap-2.5 md:px-8">
                    <div className="flex w-full min-w-0 flex-col items-center justify-center gap-2">
                      <div className="flex min-w-0 flex-col items-center gap-3">
                        <div className="checkout-state-icon" data-tone={stateTone} aria-hidden="true">
                          <AlertCircle />
                        </div>
                        <CardTitle className="min-w-0">
                          <h1
                            tabIndex={-1}
                            ref={heading}
                            className="text-lg font-semibold tracking-tight outline-none md:text-xl"
                            data-status-heading
                          >
                            {headingText}
                          </h1>
                        </CardTitle>
                      </div>
                    </div>
                    {statusDetail && (
                      <CardDescription className="max-w-xs text-balance text-sm leading-relaxed text-muted-foreground" data-checkout-status-detail>
                        {statusDetail}
                      </CardDescription>
                    )}
                  </CardHeader>
                )}
                {order && (
                  <CardContent className={cn("flex min-w-0 flex-col gap-5 md:gap-4", useTwoColumns && "md:px-6 lg:px-8")}>
                    <div className="checkout-amount-block">
                      <div
                        className="flex w-full min-w-0 flex-wrap items-baseline justify-center gap-x-1 gap-y-1 text-center"
                        data-checkout-amount
                      >
                        <span
                          className="sr-only"
                          data-amount-label
                        >
                          {amountLabel}
                        </span>
                        {canPay ? (
                          <Button
                            type="button"
                            variant="ghost"
                            className="group checkout-copy-trigger inline-flex h-auto min-h-0 min-w-0 max-w-full items-center justify-center rounded-lg border-0 bg-transparent! px-1.5 py-0.5 text-[2.25rem] leading-none font-semibold tracking-tight whitespace-nowrap tabular-nums text-foreground hover:bg-muted/60! lg:text-[2.5rem]"
                            data-payable-amount
                            data-checkout-money-digits={amountIntegerDigits}
                            aria-label={messages.copyAmountAria(formattedAmount)}
                            title={messages.copyAmountTitle}
                            onClick={() =>
                              void handleCopyValue(
                                exactPayableText,
                                messages.copyAmountSuccess(formattedAmount),
                                "amount",
                              )
                            }
                          >
                            <span aria-hidden="true" className="w-[0.56em] shrink-0" />
                            {formattedAmount}
                            {copiedField === "amount" ? (
                              <Check
                                className="ml-[0.18em] size-[0.38em] shrink-0 text-emerald-600 dark:text-emerald-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy
                                className="ml-[0.18em] size-[0.38em] shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                                aria-hidden="true"
                              />
                            )}
                          </Button>
                        ) : (
                          <strong
                            className="min-w-0 text-[2.25rem] leading-none font-semibold tracking-tight whitespace-nowrap tabular-nums lg:text-[2.5rem]"
                            data-payable-amount
                            data-checkout-money-digits={amountIntegerDigits}
                          >
                            {formattedAmount}
                          </strong>
                        )}
                      </div>
                      {showAdjustmentDetails && (
                        <Badge
                          variant={customAdjustmentHint ? "warning" : "secondary"}
                          className="h-auto max-w-full whitespace-normal px-2.5 py-0.5 text-center text-xs leading-snug tabular-nums"
                          data-checkout-amount-hint
                        >
                          {customAdjustmentHint ??
                            messages.summary.adjustmentBadge(formattedAdjustment)}
                        </Badge>
                      )}
                    </div>
                    {canPay && (
                      <>
                        {qrFailed ? (
                          <Alert variant="destructive" data-checkout-qr-failed>
                            <AlertCircle aria-hidden="true" />
                            <AlertTitle>{messages.qr.failedTitle}</AlertTitle>
                            <AlertDescription>
                              <Button
                                ref={qrRetryButton}
                                variant="outline"
                                onClick={() => {
                                  setQrFailed(false);
                                  setQrRetry(retry => retry + 1);
                                }}
                              >
                                {messages.qr.failedRetry}
                              </Button>
                            </AlertDescription>
                          </Alert>
                        ) : (
                          <div className="flex flex-col items-center gap-2">
                            <div className="checkout-qr-frame">
                              <Button
                                type="button"
                                variant="ghost"
                                className="checkout-qr-trigger h-auto min-h-0 border-0 bg-transparent! p-0 hover:bg-transparent!"
                                aria-haspopup="dialog"
                                aria-label={messages.qr.triggerAria}
                                title={messages.qr.triggerTitle}
                                data-qr-trigger
                                onClick={(event) => openQrDialog(event.currentTarget)}
                              >
                                <img
                                  ref={qrImage}
                                  src={qrSource}
                                  width={240}
                                  height={240}
                                  fetchPriority="high"
                                  className="block h-auto max-w-full bg-white"
                                  alt={messages.qr.alt}
                                  data-qr-image
                                  onLoad={() => setQrFailed(false)}
                                  onError={() => {
                                    setQrFailed(true);
                                    setExpanded(false);
                                  }}
                                />
                              </Button>
                            </div>
                            <div
                              className="flex flex-wrap items-center justify-center gap-1.5"
                              data-checkout-qr-actions
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                                disabled={download.busy || download.copying || state.unavailable}
                                aria-busy={download.busy || undefined}
                                onClick={download.save}
                              >
                                {download.busy ? (
                                  <Spinner aria-hidden="true" data-icon="inline-start" />
                                ) : (
                                  <Download aria-hidden="true" data-icon="inline-start" />
                                )}
                                {messages.qr.save}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                                onClick={(event) => openQrDialog(event.currentTarget)}
                              >
                                <Maximize aria-hidden="true" data-icon="inline-start" />
                                {messages.qr.zoom}
                              </Button>
                            </div>
                            {showOpenInstructions && (
                              <p
                                className="mx-auto max-w-[24rem] text-center text-xs leading-relaxed text-pretty text-muted-foreground"
                                data-checkout-payment-instructions
                              >
                                {customPaymentInstructions ? (
                                  customPaymentInstructions
                                ) : (
                                  <>
                                    <span className="checkout-instructions-touch">
                                      {canLaunchAlipay
                                        ? messages.instructions.mobileLaunch(formattedAmount)
                                        : messages.instructions.mobileScan(formattedAmount)}
                                    </span>
                                    <span className="checkout-instructions-desktop">
                                      {messages.instructions.desktop(formattedAmount)}
                                    </span>
                                  </>
                                )}
                              </p>
                            )}
                            <CheckoutQrDialog
                              open={expanded}
                              onOpenChange={setExpanded}
                              qrSource={qrSource}
                              formattedAmount={formattedAmount}
                              amountIntegerDigits={amountIntegerDigits}
                              finalFocus={lastZoomTrigger}
                              onCopy={download.copy}
                              onSave={download.save}
                              copying={download.copying}
                              copied={download.copied}
                              saving={download.busy}
                              actionsDisabled={state.unavailable}
                              actionMessage={download.message}
                              qrMessages={messages.qr}
                              brandAccent={brandAccent}
                              onImageError={() => {
                                setQrFailed(true);
                                setExpanded(false);
                              }}
                            />
                          </div>
                        )}
                      </>
                    )}
                  </CardContent>
                )}
              </div>
          {actions}
          {terminalNoteText && (
            <div
              className={cn(
                "-mt-1 px-(--card-spacing) text-center text-xs leading-relaxed text-muted-foreground",
                useTwoColumns
                  ? "checkout-summary-note md:col-start-1 md:row-start-2 md:row-span-2 md:mt-0 md:flex md:flex-col md:justify-end md:px-6 md:pt-0 md:pb-6 md:text-left md:text-[0.8125rem] lg:px-8 lg:pb-8"
                  : "md:mt-0",
              )}
              data-checkout-terminal-note
            >
              <div className={cn(useTwoColumns && "md:border-t md:border-border/70 md:pt-4")}>
                <p
                  className={cn(
                    "mx-auto max-w-[22rem] text-balance",
                    useTwoColumns && "md:mx-0 md:max-w-none md:text-pretty",
                  )}
                >
                  {terminalNoteText}
                </p>
              </div>
            </div>
          )}
          {order && hasSummaryPanel && (
            <>
              {useTwoColumns && (
                <Separator orientation="vertical" className="hidden md:col-start-2 md:row-start-1 md:row-span-3 md:block" />
              )}
              <section
                aria-label={messages.summary.regionLabel}
                className={cn(
                  "checkout-summary flex min-w-0 flex-col gap-3.5 rounded-2xl bg-muted/70 px-4 py-4",
                  terminalNoteText ? "mt-1.5" : "mt-3",
                  useTwoColumns
                    ? cn(
                        "md:col-start-1 md:row-start-1 md:mt-0 md:flex md:gap-5 md:rounded-none",
                        hasRightFooterNote
                          ? "md:px-6 md:pt-7 md:pb-4 lg:px-8 lg:pt-8"
                          : "md:row-span-3 md:px-6 md:py-7 lg:p-8",
                      )
                    : "md:mx-(--card-spacing) md:mt-1 md:rounded-xl md:bg-muted/70 md:px-4 md:py-3.5",
                )}
                data-checkout-summary
              >
                {useTwoColumns && (
                  <CardHeader className="hidden min-w-0 flex-wrap items-center justify-between gap-2 md:flex md:px-0">
                    <CardTitle className="min-w-0">
                      <h2 className="text-xs font-semibold tracking-wider text-muted-foreground">{messages.summary.heading}</h2>
                    </CardTitle>
                  </CardHeader>
                )}
                <CardContent className={cn("flex min-w-0 flex-1 flex-col gap-3 md:px-0", useTwoColumns && "md:gap-4")}>
                    {hasOrderMeta && (
                      <dl className={cn("checkout-receipt-list flex min-w-0 flex-col gap-2 text-[0.8125rem]", useTwoColumns && "md:gap-4 md:text-sm")}>
                        {hasOrderProduct && (
                          <div className={cn("checkout-receipt-row flex items-baseline justify-between gap-3", useTwoColumns && "md:flex-col md:items-stretch md:gap-1")}>
                            <dt className="shrink-0 text-xs text-muted-foreground">{messages.summary.product}</dt>
                            <dd className={cn("min-w-0 text-right font-medium text-foreground wrap-anywhere", useTwoColumns && "md:text-left")} data-product-name>
                              {order.product_name}
                            </dd>
                          </div>
                        )}
                        {hasOrderNumber && (() => {
                          const isLongOrderNo = order.merchant_order_no.length > 32;
                          return (
                            <div
                              className={cn(
                                "checkout-receipt-row flex gap-1",
                                isLongOrderNo
                                  ? "flex-col items-stretch"
                                  : "items-baseline justify-between gap-3",
                                useTwoColumns && "md:flex-col md:items-stretch md:gap-1",
                              )}
                            >
                              <dt className="shrink-0 text-xs text-muted-foreground">
                                {messages.summary.merchantOrderNo}
                              </dt>
                              <dd
                                className={cn(
                                  "checkout-receipt-value flex min-w-0",
                                  isLongOrderNo ? "justify-start" : "justify-end",
                                  useTwoColumns && "md:justify-start",
                                )}
                              >
                                <Button
                                  type="button"
                                  variant="ghost"
                                  className={cn(
                                    "group checkout-copy-trigger block h-auto min-h-0 min-w-0 max-w-full border-0 bg-transparent! p-0 leading-[inherit] break-all whitespace-normal font-medium text-foreground tabular-nums hover:bg-transparent!",
                                    isLongOrderNo
                                      ? "font-mono text-xs text-left"
                                      : "text-[length:inherit] text-right",
                                    useTwoColumns && "md:text-left",
                                  )}
                                  data-merchant-order-no
                                  aria-label={messages.copyOrderNoAria(order.merchant_order_no)}
                                  title={messages.copyOrderNoTitle}
                                  onClick={() =>
                                    void handleCopyValue(
                                      order.merchant_order_no,
                                      messages.copyOrderNoSuccess,
                                      "orderNo",
                                    )
                                  }
                                >
                                  {order.merchant_order_no}
                                  {copiedField === "orderNo" ? (
                                    <Check
                                      className="ml-1 inline-block size-3 shrink-0 align-[-0.125em] text-emerald-600 dark:text-emerald-400"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Copy
                                      className="ml-1 inline-block size-3 shrink-0 align-[-0.125em] text-muted-foreground transition-colors group-hover:text-foreground"
                                      aria-hidden="true"
                                    />
                                  )}
                                </Button>
                              </dd>
                            </div>
                          );
                        })()}
                      </dl>
                    )}
                    {showAdjustmentDetails && (
                      <div
                        className={cn(
                          "checkout-breakdown",
                          hasOrderMeta && "border-t border-border/60 pt-2.5 md:border-border/70 md:pt-3",
                        )}
                        data-checkout-breakdown
                      >
                        <div className="checkout-breakdown-row">
                          <span className="text-muted-foreground">{messages.summary.originalAmount}</span>
                          <span className="tabular-nums text-foreground">
                            {checkoutMoney(order.requested_amount_cents)}
                          </span>
                        </div>
                        <div className="checkout-breakdown-row">
                          <span className="text-muted-foreground">{messages.summary.adjustment}</span>
                          <span className="tabular-nums text-foreground">
                            +{formattedAdjustment}
                          </span>
                        </div>
                        <div className="checkout-breakdown-row pt-0.5 font-semibold md:mt-1 md:border-t md:border-dashed md:border-border/70 md:pt-2 md:text-sm">
                          <span className="text-foreground">{messages.summary.actualPayable}</span>
                          <span className="tabular-nums text-foreground">
                            {formattedAmount}
                          </span>
                        </div>
                      </div>
                    )}
                    {customNotice && (
                      <div
                        className={cn(
                          "checkout-custom-notice flex items-start gap-2 text-xs leading-relaxed text-muted-foreground",
                          (hasOrderMeta || showAdjustmentDetails) && "border-t border-border/60 pt-2.5 md:border-border/70 md:pt-3",
                        )}
                        data-checkout-custom-notice
                      >
                        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                        <p className="min-w-0 wrap-anywhere">{customNotice}</p>
                      </div>
                    )}
                    {hasRefundAlert && (
                      <Alert className="checkout-refund-alert">
                        <AlertCircle aria-hidden="true" />
                        <AlertTitle>
                          {order.refund.status === "FULL"
                            ? messages.summary.refundFullTitle
                            : messages.summary.refundPartialTitle}
                        </AlertTitle>
                        <AlertDescription>
                          {messages.summary.refundDetail}
                        </AlertDescription>
                      </Alert>
                    )}
                  </CardContent>
              </section>
            </>
          )}
        </Card>
        {helpUrl && (
          <p className="checkout-help-row text-right text-sm text-muted-foreground" data-checkout-help>
            <a
              href={helpUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="checkout-help-link rounded-sm transition-colors duration-(--motion-fast) hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              {helpLabel}
            </a>
          </p>
        )}
        <p className="sr-only" role="status">
          {awaitingStartup
            ? ""
            : state.suspended
              ? messages.suspendedStatusLive
              : copy.heading}
        </p>
      </main>
      <p
        role="status"
        data-qr-toast={(!expanded && Boolean(copyToast || download.message)) || undefined}
        data-qr-toast-live
        className={
          !expanded && (copyToast || download.message)
            ? "checkout-qr-toast rounded-full border border-border bg-popover px-3.5 py-2 text-center text-xs font-medium text-popover-foreground shadow-lg"
            : "sr-only"
        }
      >
        {!expanded ? copyToast || download.message : ""}
      </p>
    </div>
  );
}
