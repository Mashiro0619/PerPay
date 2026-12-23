import { checkoutHelpUrl } from "../../../src/shared/checkout-help";
import {
  formatCheckoutTemplate,
  resolveCheckoutDisplay,
  type CheckoutPaymentBlock,
  type CheckoutSummaryBlock,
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
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Info,
  Languages,
  MessageSquare,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  WalletCards,
  X,
} from "lucide-react";
import { Button, buttonVariants } from "../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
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
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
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
  initialCheckoutState,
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
import type { CheckoutStudioTarget } from "./studio-preview-protocol";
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

// Only the currency symbol is secondary. The cents identify the order.
function renderCheckoutAmount(formatted: string): ReactNode {
  return (
    <span>
      <span className="checkout-money-symbol">{formatted[0]}</span>
      {formatted.slice(1)}
    </span>
  );
}

const STUDIO_TARGET_LABELS: Readonly<Record<CheckoutStudioTarget, string>> = {
  brand: "品牌标识",
  banner: "顶部横幅",
  notice: "公告条",
  order_meta: "商品与订单号",
  breakdown: "金额明细",
  highlights: "权益与须知",
  trust_badges: "信任标签",
  faq: "常见问题",
  pay_header: "付款标题",
  amount: "应付金额",
  qr: "付款二维码",
  instructions: "扫码指引",
  actions: "操作按钮",
  confirmed_guide: "成功引导卡",
  footer: "页脚与帮助",
};

export function CheckoutApp({
  initial,
  previewActiveTarget = null,
  previewInteractive = false,
  onPreviewSelect,
  onPreviewEdit,
}: {
  initial: CheckoutInitial;
  previewActiveTarget?: CheckoutStudioTarget | null;
  previewInteractive?: boolean;
  onPreviewSelect?: (target: CheckoutStudioTarget) => void;
  onPreviewEdit?: (target: CheckoutStudioTarget) => void;
}) {
  const isPreview = Boolean(initial.previewMode);
  const [controller] = useState(() => createCheckoutController(initial));
  const liveState = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  const state = isPreview
    ? {
        order: initial.checkout,
        visual: initialCheckoutState(initial),
        initialized: true,
        qrAvailable: initial.qrAvailable,
        now: initial.serverTime,
        suspended: false,
        busy: false,
        reviewing: false,
        unavailable: false,
        feedback: "",
        message: "",
        retryAt: 0,
        revalidatingAfterRestore: false,
      }
    : liveState;

  const [expanded, setExpanded] = useState(false),
    [supportQrOpen, setSupportQrOpen] = useState(false),
    [qrFailed, setQrFailed] = useState(false),
    [qrRetry, setQrRetry] = useState(0),
    [logoFailed, setLogoFailed] = useState(false),
    [launchingAlipay, setLaunchingAlipay] = useState(false),
    [launchAttempted, setLaunchAttempted] = useState(false),
    [blockedBrowser] = useState(() =>
      !isPreview && typeof navigator !== "undefined" && isAlipaySchemeBlockedBrowser(navigator.userAgent),
    ),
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
    if (isPreview && previewInteractive) return;
    lastZoomTrigger.current = trigger;
    setExpanded(true);
  }

  useEffect(() => {
    if (isPreview) return;
    return controller.start();
  }, [controller, isPreview]);

  useEffect(() => {
    if (isPreview) return;
    try {
      const saved = window.sessionStorage.getItem(CHECKOUT_LOCALE_STORAGE_KEY);
      if (isResolvedCheckoutLocale(saved)) setManualLocale(saved);
    } catch {
      // Session storage may be unavailable in restricted contexts.
    }
  }, [isPreview]);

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
    !isPreview && state.initialized && (showLocaleToggle || (!order && localeToggleSeen))
      ? manualLocale
      : null;
  const configuredLocale = order?.display?.locale;
  const initialLocaleWasAuto = initial.checkout?.display?.locale === "auto";
  const baseLocale = isPreview
    ? (initial.resolvedLocale ?? "zh-CN")
    : !state.initialized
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
    if (isPreview) return;
    controller.setLocaleOverride(effectiveManualLocale);
  }, [controller, effectiveManualLocale, isPreview]);

  function handleLocaleChange(next: ResolvedCheckoutLocale) {
    setManualLocale(next);
    if (!isPreview) {
      controller.setLocaleOverride(next);
      try {
        window.sessionStorage.setItem(CHECKOUT_LOCALE_STORAGE_KEY, next);
      } catch {
        // Session persistence is optional.
      }
    }
  }

  const messages = getCheckoutMessages(locale);
  const copy = messages.states[state.visual];
  const systemName = display.name;
  const helpLabel = display.has_custom_help_label
    ? display.help_label
    : messages.helpDefaultLabel;
  const brandAccent = display.brand_accent;
  const hasCustomBrandColor = Boolean(display.brand_color);

  const logoUrl = isPreview
    ? (initial.previewAssetUrls?.logo ?? null)
    : initial.logoBaseUrl && display.logo_version
      ? `${initial.logoBaseUrl}?v=${display.logo_version}`
      : null;
  const bannerUrl = isPreview
    ? (initial.previewAssetUrls?.banner ?? null)
    : initial.assetBaseUrl && display.banner_version
      ? `${initial.assetBaseUrl}/banner?v=${display.banner_version}`
      : null;
  const backgroundUrl = isPreview
    ? (initial.previewAssetUrls?.background ?? null)
    : initial.assetBaseUrl && display.background_version
      ? `${initial.assetBaseUrl}/background?v=${display.background_version}`
      : null;
  const supportQrUrl = isPreview
    ? (initial.previewAssetUrls?.support_qr ?? null)
    : initial.assetBaseUrl && display.support_qr_version
      ? `${initial.assetBaseUrl}/support_qr?v=${display.support_qr_version}`
      : null;

  const showBrand = display.show_brand;
  const showProductName = display.show_product_name;
  const showMerchantOrderNo = display.show_merchant_order_no;
  const showCountdown = display.show_countdown;
  const showAmountAdjustment = display.show_amount_adjustment;
  const showAlipayLaunch = display.show_alipay_launch;
  const showThemeToggle = display.show_theme_toggle;
  const awaitingStartup =
    state.visual === "UNPAID" &&
    (!state.initialized || state.revalidatingAfterRestore);
  const isPreviewLoadingQr = Boolean(
    isPreview &&
      state.visual === "UNPAID" &&
      !state.suspended &&
      order?.payment_instructions &&
      state.qrAvailable &&
      !initial.qrUrl,
  );
  const openPayment =
    state.initialized &&
    !state.revalidatingAfterRestore &&
    state.visual === "UNPAID" &&
    !state.suspended &&
    !!order?.payment_instructions &&
    (!!initial.qrUrl || isPreviewLoadingQr);
  const reviewing = openPayment && state.reviewing;
  const paymentPaused = openPayment && (state.unavailable || !state.qrAvailable);
  const canPay = openPayment && !reviewing && !paymentPaused;
  const showQrBlock = canPay || (paymentPaused && expanded);
  const isFixedAmountCode = Boolean(canPay && order?.payment_instructions?.fixed_amount_code);
  const directLaunchUrl = order?.payment_instructions?.collection_code_payload
    ? alipayQrLaunchUrl(order.payment_instructions.collection_code_payload)
    : null;
  const canLaunchAlipay =
    showAlipayLaunch &&
    !blockedBrowser &&
    canPay &&
    (directLaunchUrl !== null || Boolean(initial.alipayLaunchAvailable));
  const canSaveQr = canPay && !isPreviewLoadingQr && !qrFailed;
  const showMobileSave = canSaveQr && (!canLaunchAlipay || launchAttempted);
  const isInlineQrUri =
    initial.qrUrl.startsWith("blob:") || initial.qrUrl.startsWith("data:");
  const qrSource =
    initial.qrUrl +
    (qrRetry && !isInlineQrUri
      ? (initial.qrUrl.includes("?") ? "&" : "?") + "retry=" + qrRetry
      : "");
  const qrLogoOverlayUrl =
    display.qr_center_badge === "logo" && logoUrl && !logoFailed ? logoUrl : null;
  const download = useQrDownload(
    qrImage,
    canSaveQr,
    systemName,
    messages.qr,
    {
      enabled: Boolean(qrLogoOverlayUrl),
      image: brandLogoImage,
    },
  );

  function studioTargetProps(target: CheckoutStudioTarget) {
    if (!isPreview || !previewInteractive) return {};
    return {
      tabIndex: 0,
      "data-studio-target": target,
      "data-studio-label": STUDIO_TARGET_LABELS[target],
      "data-studio-active": previewActiveTarget === target ? "true" : undefined,
      onClick: (event: MouseEvent<HTMLElement>) => {
        const hit =
          event.target instanceof Element
            ? event.target.closest("[data-studio-target]")
            : null;
        if (hit && hit !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        onPreviewSelect?.(target);
      },
      onDoubleClick: (event: MouseEvent<HTMLElement>) => {
        const hit =
          event.target instanceof Element
            ? event.target.closest("[data-studio-target]")
            : null;
        if (hit && hit !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        onPreviewEdit?.(target);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          onPreviewEdit?.(target);
        } else if (event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          onPreviewSelect?.(target);
        }
      },
    };
  }

  function showCopyToast(message: string, field: "amount" | "orderNo" | null = null) {
    if (!mounted.current || isPreview) return;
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
    if (isPreview) return;
    const copied = await copyCheckoutAmount(value);
    showCopyToast(copied ? successMessage : messages.copyUnsupported, copied ? field : null);
  }

  useEffect(() => {
    if (!canPay) {
      launchToken.current += 1;
      if (!paymentPaused) setExpanded(false);
      setQrFailed(false);
      setLaunchingAlipay(false);
      setLaunchAttempted(false);
      setLaunchHint("");
      if (wasExpanded.current && !paymentPaused) heading.current?.focus();
    } else if (qrFailed && wasExpanded.current) {
      qrRetryButton.current?.focus();
    }
    wasExpanded.current = showQrBlock && expanded;
  }, [canPay, expanded, paymentPaused, qrFailed, showQrBlock]);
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
    setQrFailed(false);
    setQrRetry(0);
  }, [initial.qrUrl]);
  useEffect(() => {
    if (download.message) setCopyToast("");
  }, [download.message]);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    if (isPreview) return;
    if (state.visual === "CONFIRMED") {
      document.title = messages.confirmedTabTitle(systemName);
      return;
    }
    const subject =
      state.visual !== "UNAVAILABLE" && order && showMerchantOrderNo && order.merchant_order_no
        ? order.merchant_order_no
        : copy.heading;
    document.title = messages.pageTitle(subject, systemName);
  }, [isPreview, state.visual, order, showMerchantOrderNo, copy.heading, systemName, messages]);

  const paidAmount = state.visual === "CONFIRMED" ? order?.payment.received_amount_cents : null;
  const isDemotedAmountState = Boolean(
    order &&
      !openPayment &&
      !awaitingStartup &&
      (state.visual === "DISPUTED" ||
        state.visual === "EXPIRED" ||
        state.visual === "CLOSED"),
  );
  const cents =
    (!isDemotedAmountState ? order?.payment_instructions?.payable_amount_cents : null) ??
    paidAmount ??
    order?.requested_amount_cents ??
    0;
  const formattedAmount = checkoutMoney(cents);
  const amountIntegerDigits = Math.floor(cents / 100).toString().length;
  const amountLabel =
    !isDemotedAmountState && order?.payment_instructions
      ? messages.amountLabels.payable
      : paidAmount != null
        ? messages.amountLabels.paid
        : messages.amountLabels.order;
  const adjustmentCents = order?.payment_instructions
    ? order.payment_instructions.payable_amount_cents -
      order.requested_amount_cents
    : 0;
  const formattedAdjustment = adjustmentCents === 0
    ? ""
    : (adjustmentCents < 0 ? "-" : "") + checkoutMoney(Math.abs(adjustmentCents));
  const showAdjustmentDetails =
    canPay && adjustmentCents !== 0 && showAmountAdjustment;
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
      isPreview ||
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
    isPreview,
    state.initialized,
    state.revalidatingAfterRestore,
    state.visual,
    returnUrl,
    autoReturnSeconds,
    autoReturnCancelled,
  ]);

  const autoReturnActive = Boolean(
    !isPreview &&
      state.visual === "CONFIRMED" &&
      !state.revalidatingAfterRestore &&
      returnUrl &&
      autoReturnSeconds !== null &&
      !autoReturnCancelled &&
      autoReturnLeft !== null &&
      autoReturnLeft > 0,
  );
  const previewAutoReturn =
    isPreview && state.visual === "CONFIRMED" && returnUrl && autoReturnSeconds !== null
      ? autoReturnSeconds
      : null;

  const helpUrl = checkoutHelpUrl(display.help_url);
  const retryAllowed =
    state.visual !== "NOT_FOUND" &&
    (!order ||
      ["UNPAID", "EXPIRED", "CLOSED", "DISPUTED", "UNAVAILABLE", "RATE_LIMITED"].includes(
        state.visual,
      ));
  const blocked = !isPreview && (state.busy || state.unavailable || state.retryAt > Date.now());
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

  const terminalIcon = order && !openPayment && !awaitingStartup ? (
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
      : paymentPaused
        ? messages.suspendedHeading
        : reviewing
          ? messages.actions.reviewPayment
          : canPay && display.pay_heading
            ? display.pay_heading
            : copy.heading;

  const statusDetail =
    state.visual === "CONFIRMED"
      ? [copy.detail, display.confirmed_detail].filter(Boolean).join(" ")
      : state.visual === "EXPIRED"
        ? (display.show_expired_detail ? (display.expired_detail ?? copy.detail) : "")
        : state.visual === "DISPUTED"
          ? (display.show_disputed_detail ? (display.disputed_detail ?? copy.detail) : "")
          : state.visual === "CLOSED"
            ? (display.show_closed_detail ? (display.closed_detail ?? copy.detail) : "")
            : state.visual === "NOT_FOUND"
              ? (initial.notFoundDetail ?? copy.detail)
              : copy.detail;

  const showStatusBadge = !order || awaitingStartup || state.suspended || (canPay && showCountdown);
  const countdownUrgent = Boolean(
    canPay && order && showCountdown && remaining > 0 && remaining < 60,
  );
  const statusBadge = showStatusBadge ? (
    <Badge
      className="checkout-status-badge h-auto min-h-6 max-w-full whitespace-normal px-2.5 py-1 leading-none"
      data-countdown-urgent={countdownUrgent || undefined}
      variant={state.visual === "NOT_FOUND" ? "destructive" : countdownUrgent ? "warning" : "secondary"}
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
    if (isPreview) {
      event.preventDefault();
      return;
    }
    if (state.unavailable) {
      event.preventDefault();
      return;
    }
    setLaunchAttempted(true);
    const token = ++launchToken.current;
    setLaunchingAlipay(false);
    if (isAlipaySchemeBlockedBrowser(navigator.userAgent)) {
      event.preventDefault();
      if (!isFixedAmountCode) void copyCheckoutAmount(exactPayableText);
      setLaunchHint(messages.alipayLaunch.wechatBlocked);
      return;
    }
    if (isFixedAmountCode) {
      setLaunchHint(messages.alipayLaunch.launchingFixed(formattedAmount));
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
    if (isPreview || launchingAlipay || !canLaunchAlipay || state.unavailable || !initial.apiUrl) return;
    setLaunchAttempted(true);
    const token = ++launchToken.current;
    if (isAlipaySchemeBlockedBrowser(navigator.userAgent)) {
      if (!isFixedAmountCode) void copyCheckoutAmount(exactPayableText);
      setLaunchHint(messages.alipayLaunch.wechatBlocked);
      return;
    }
    const copyPromise = isFixedAmountCode ? null : copyCheckoutAmount(exactPayableText);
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
      const latestFixedAmount = Boolean(latest.payment_instructions?.fixed_amount_code);
      const latestExact = (latestCents / 100).toFixed(2);
      const latestFormatted = checkoutMoney(latestCents);
      if (latestFixedAmount) {
        setLaunchHint(messages.alipayLaunch.launchingFixed(latestFormatted));
      } else {
        const copied =
          copyPromise !== null && latestExact === exactPayableText
            ? await copyPromise
            : await copyCheckoutAmount(latestExact);
        if (launchToken.current !== token) return;
        setLaunchHint(
          copied
            ? messages.alipayLaunch.launchingCopied(latestFormatted)
            : messages.alipayLaunch.launching(latestFormatted),
        );
      }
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

  const hasActions = Boolean(canLaunchAlipay || showMobileSave || retryAllowed || returnUrl);
  const isTerminalOrder = Boolean(order && !openPayment && !awaitingStartup);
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
  const orderNo = order?.merchant_order_no ?? "";
  const suffix = orderNo.slice(-8);
  const shortOrderNo = orderNo.length <= 14 ? orderNo : "…" + (suffix.replace(/^[._-]+/u, "") || suffix);
  const hasOrderMeta = hasOrderProduct || hasOrderNumber;
  const hasRefundAlert = Boolean(order && order.refund.status !== "NONE");
  const customNotice = order ? display.notice : null;
  const hasHighlights = Boolean(order && display.highlights.length > 0);
  const hasTrustBadges = Boolean(order && display.trust_badges.length > 0);
  const hasFaq = Boolean(order && display.faq.length > 0);
  const hasSummaryBody = Boolean(
    order &&
      (hasOrderMeta ||
        showAdjustmentDetails ||
        customNotice ||
        hasRefundAlert ||
        hasHighlights ||
        hasTrustBadges ||
        hasFaq),
  );
  const hasSummaryPanel = hasSummaryBody;
  const desktopLayout = display.desktop_layout;
  const isShowcaseLayout = desktopLayout === "showcase";
  const isTerminalLayout = desktopLayout === "terminal";
  const isCashierLayout = desktopLayout === "cashier";
  const isReceiptLayout = desktopLayout === "receipt";
  const isBannerLayout = desktopLayout === "banner";
  const isSingleColumnLayout =
    desktopLayout === "compact" || isReceiptLayout || isCashierLayout;
  const useTwoColumns = hasSummaryPanel && !isSingleColumnLayout;
  const isSplitDesktop = desktopLayout === "split" && useTwoColumns;
  const isShowcaseDesktop = isShowcaseLayout && useTwoColumns;
  const isFullBleedSplit = isSplitDesktop || isShowcaseDesktop;
  const showBannerArea = Boolean(order && (isBannerLayout || (bannerUrl && !isShowcaseLayout)));
  const hasRightFooterNote = Boolean(useTwoColumns && terminalNoteText);
  const actionsInlineInPayment =
    display.payment_blocks[display.payment_blocks.length - 1] !== "actions";

  const desktopWidth = isFullBleedSplit
    ? "max-w-[27.5rem] md:max-w-none md:px-0 md:py-0"
    : order
      ? isCashierLayout
        ? "max-w-[27.5rem] md:max-w-[40rem]"
        : !useTwoColumns
          ? isReceiptLayout
            ? "max-w-[27.5rem] md:max-w-[28.5rem]"
            : "max-w-[27.5rem]"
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

  const queryOpenLabel = display.query_button_label ?? messages.actions.queryOpen;
  const actionFeedback = launchHint || state.feedback;

  const actionsContent = hasActions && (
    <div
      className={cn(
        "flex w-full flex-col items-stretch gap-2.5",
        sideBySideTerminalActions
          ? "md:mx-auto md:grid md:max-w-[22rem] md:grid-cols-2"
          : order
            ? useTwoColumns
              ? "md:mx-auto md:max-w-[16rem]"
              : "md:mx-auto md:max-w-[15rem]"
            : "md:mx-auto md:max-w-[16rem]",
      )}
    >
      {reviewing && !paymentPaused && (
        <p className="checkout-review-feedback" role="status" data-checkout-action-feedback>
          {state.feedback || messages.controller.syncing}
        </p>
      )}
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
                "checkout-query-action checkout-primary-btn h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium tabular-nums",
                sideBySideTerminalActions && "md:h-full",
              ),
            })}
            data-checkout-return-link
            onClick={(event) => {
              if (isPreview) {
                event.preventDefault();
                return;
              }
              setAutoReturnCancelled(true);
            }}
          >
            <ArrowLeft aria-hidden="true" data-icon="inline-start" />
            {state.visual === "CONFIRMED"
              ? autoReturnActive
                ? messages.actions.returnMerchantCountdown(autoReturnLeft!)
                : previewAutoReturn !== null
                  ? messages.actions.returnMerchantCountdown(previewAutoReturn)
                  : messages.actions.returnMerchant
              : messages.actions.returnMerchantResolve}
          </a>
          {(autoReturnActive || previewAutoReturn !== null) && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="checkout-copy-trigger h-auto min-h-0 px-1 py-0 text-xs font-normal text-muted-foreground hover:bg-transparent! hover:text-foreground"
              data-checkout-cancel-auto-return
              onClick={() => {
                if (isPreview) return;
                setAutoReturnCancelled(true);
                returnLink.current?.focus();
              }}
            >
              {messages.actions.stayOnPage}
            </Button>
          )}
        </div>
      )}
      {(canLaunchAlipay || showMobileSave || retryAllowed) && (
        <div
          className={cn(
            "checkout-primary-actions flex w-full flex-col items-stretch gap-2.5 md:gap-2",
            sideBySideTerminalActions && "md:h-full",
          )}
        >
          {(canLaunchAlipay || showMobileSave) && (
            <div className="checkout-mobile-actions w-full">
              {canLaunchAlipay &&
                (directLaunchUrl && !state.unavailable ? (
                  <a
                    href={directLaunchUrl}
                    className={buttonVariants({
                      variant: "default",
                      size: "lg",
                      className:
                        "checkout-query-action checkout-primary-btn checkout-alipay-launch h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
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
                    className="checkout-query-action checkout-primary-btn checkout-alipay-launch h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium"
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
              {showMobileSave && (
                <Button
                  type="button"
                  variant={canLaunchAlipay ? "outline" : "default"}
                  size="lg"
                  className={cn(
                    "checkout-query-action min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
                    !canLaunchAlipay && "checkout-primary-btn",
                  )}
                  data-save-payment-qr
                  disabled={download.busy || download.copying}
                  aria-busy={download.busy || undefined}
                  onClick={() => {
                    if (isPreview) return;
                    setLaunchHint("");
                    download.save();
                  }}
                >
                  {download.busy ? (
                    <Spinner aria-hidden="true" data-icon="inline-start" />
                  ) : (
                    <Download aria-hidden="true" data-icon="inline-start" />
                  )}
                  {messages.qr.save}
                </Button>
              )}
            </div>
          )}
          {retryAllowed &&
            (state.initialized ? (
              <Button
                key={!order ? "missing-retry" : openPayment ? "open-query" : "terminal-refresh"}
                variant={!order && !returnUrl ? "default" : canPay ? "outline" : "secondary"}
                size="lg"
                className={cn(
                  "checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium",
                  !order && !returnUrl && "checkout-primary-btn",
                  sideBySideTerminalActions && "md:h-full",
                )}
                disabled={blocked}
                aria-busy={state.busy || undefined}
                onClick={() => {
                  if (isPreview) return;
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
                  : openPayment && !reviewing && (!paymentPaused || state.unavailable)
                    ? queryOpenLabel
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
          {reviewing && !paymentPaused && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm"
              onClick={controller.returnToPayment}
            >
              <QrCode aria-hidden="true" data-icon="inline-start" />
              {messages.actions.resumePayment}
            </Button>
          )}
        </div>
      )}
    </div>
  );

  const feedback = !reviewing && (
    <p
      className={cn(
        "checkout-action-feedback text-center text-sm text-muted-foreground",
        !actionFeedback && "sr-only",
      )}
      role="status"
      data-checkout-action-feedback
    >
      {actionFeedback}
    </p>
  );

  const actions = hasActions && !actionsInlineInPayment && (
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
      {...studioTargetProps("actions")}
    >
      {actionsContent}
      {feedback}
    </CardFooter>
  );

  const embedsBrandInCard = Boolean(
    order &&
      (isBannerLayout ||
        (isShowcaseLayout && hasSummaryPanel) ||
        isTerminalLayout ||
        isCashierLayout ||
        isReceiptLayout),
  );
  const showTopbarBrand = showBrand && !embedsBrandInCard;
  const topbarStatus = !order && state.visual !== "RATE_LIMITED" ? statusBadge : null;
  const hasHeader =
    showTopbarBrand || Boolean(topbarStatus) || showLocaleToggle || showThemeToggle;

  const brandBlock = showTopbarBrand || (isShowcaseDesktop && showBrand) ? (
    <span className="checkout-brand" {...studioTargetProps("brand")}>
      <span
        className="checkout-brand-mark"
        data-logo-shape={display.logo_shape}
        aria-hidden="true"
      >
        {logoUrl && !logoFailed ? (
          <img
            ref={showTopbarBrand ? brandLogoImage : undefined}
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
      <span className="flex min-w-0 flex-col">
        <span
          className="checkout-brand-name text-sm font-semibold tracking-tight text-foreground md:text-base"
          title={systemName}
        >
          {systemName}
        </span>
        {display.subtitle && (
          <span
            className="checkout-brand-subtitle truncate text-[0.6875rem] leading-tight text-muted-foreground"
            data-checkout-subtitle
          >
            {display.subtitle}
          </span>
        )}
      </span>
    </span>
  ) : null;

  const bannerElement = showBannerArea ? (
    <div
      className="checkout-banner"
      data-checkout-banner
      data-banner-height={display.banner_height}
      data-banner-align={display.banner_align}
      data-has-banner-image={bannerUrl ? "true" : undefined}
      {...studioTargetProps("banner")}
    >
      {bannerUrl && (
        <img
          src={bannerUrl}
          alt=""
          className="checkout-banner-image"
          data-checkout-banner-image
        />
      )}
      <div className="checkout-banner-scrim" aria-hidden="true" />
      {isBannerLayout && (
        <div className="checkout-banner-content">
          {showBrand && (
            <div className="checkout-banner-brand" {...studioTargetProps("brand")}>
              <span
                className="checkout-brand-mark checkout-banner-mark"
                data-logo-shape={display.logo_shape}
                aria-hidden="true"
              >
                {logoUrl && !logoFailed ? (
                  <img
                    ref={brandLogoImage}
                    src={logoUrl}
                    alt=""
                    width={40}
                    height={40}
                    className="block size-full object-cover"
                    data-checkout-brand-logo
                    onError={() => setLogoFailed(true)}
                  />
                ) : (
                  <WalletCards className="size-5" />
                )}
              </span>
              <div className="min-w-0">
                <p className="checkout-banner-title checkout-brand-name" title={systemName}>{systemName}</p>
                {display.subtitle && (
                  <p className="checkout-banner-subtitle truncate" data-checkout-subtitle>
                    {display.subtitle}
                  </p>
                )}
              </div>
            </div>
          )}
          {display.banner_align === "left" && !showBrand && order && !isDemotedAmountState && (
            <div className="checkout-banner-meta">
              <span className="checkout-banner-pill tabular-nums">{formattedAmount}</span>
              {canPay && showCountdown && (
                <span className="checkout-banner-timer tabular-nums">{countdown}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  const terminalChromeElement =
    isTerminalLayout && order ? (
      <div className="checkout-terminal-chrome" {...studioTargetProps("brand")}>
        <div className={cn("flex min-w-0 items-center gap-2.5", showBrand && "checkout-terminal-brand")}>
          <span className="checkout-terminal-dot" data-tone={stateTone} aria-hidden="true" />
          {showBrand && (
            <span className="flex min-w-0 items-center gap-2">
              {logoUrl && !logoFailed && (
                <span
                  className="checkout-brand-mark size-5 rounded-[4px]"
                  data-logo-shape={display.logo_shape}
                  aria-hidden="true"
                >
                  <img
                    ref={brandLogoImage}
                    src={logoUrl}
                    alt=""
                    width={20}
                    height={20}
                    className="block size-full object-cover"
                    data-checkout-brand-logo
                    onError={() => setLogoFailed(true)}
                  />
                </span>
              )}
              <span className="checkout-brand-name font-semibold text-foreground" title={systemName}>{systemName}</span>
            </span>
          )}
        </div>
        <div className="checkout-terminal-meta flex shrink-0 items-center gap-2.5 tabular-nums text-[0.6875rem] text-muted-foreground">
          {showMerchantOrderNo && order.merchant_order_no && (
            <span className="hidden max-w-[11rem] truncate md:inline">
              #{order.merchant_order_no}
            </span>
          )}
          {canPay && showCountdown && (
            <time
              className="checkout-terminal-ttl tabular-nums"
              dateTime={order.checkout.expires_at}
              role="timer"
              aria-live="off"
              data-countdown
              data-countdown-urgent={countdownUrgent || undefined}
            >
              {messages.countdownPrefix}
              {countdown}
            </time>
          )}
        </div>
      </div>
    ) : null;

  const cashierRibbonElement =
    isCashierLayout && order && showBrand ? (
      <div
        className="checkout-cashier-ribbon"
        {...studioTargetProps("brand")}
      >
        <div className="checkout-cashier-brand flex min-w-0 items-center gap-2.5">
          <span
            className="checkout-brand-mark checkout-cashier-mark"
            data-logo-shape={display.logo_shape}
            aria-hidden="true"
          >
            {logoUrl && !logoFailed ? (
              <img
                ref={brandLogoImage}
                src={logoUrl}
                alt=""
                width={32}
                height={32}
                className="block size-full object-cover"
                data-checkout-brand-logo
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <WalletCards className="size-4" />
            )}
          </span>
          <div className="min-w-0">
            <p className="checkout-brand-name text-sm font-semibold text-foreground" title={systemName}>
              {systemName}
            </p>
            {display.subtitle && (
              <p className="truncate text-[0.6875rem] text-muted-foreground" data-checkout-subtitle>
                {display.subtitle}
              </p>
            )}
          </div>
        </div>
        {canPay && statusBadge ? (
          <div className="checkout-cashier-status flex shrink-0 items-center" data-checkout-status>
            {statusBadge}
          </div>
        ) : null}
      </div>
    ) : null;

  const receiptStampElement =
    isReceiptLayout && order && showBrand ? (
      <div className="checkout-receipt-stamp" {...studioTargetProps("brand")}>
        <div className="flex min-w-0 max-w-full items-center justify-center gap-2">
          <span
            className="checkout-brand-mark size-7"
            data-logo-shape={display.logo_shape}
            aria-hidden="true"
          >
            {logoUrl && !logoFailed ? (
              <img
                ref={brandLogoImage}
                src={logoUrl}
                alt=""
                width={28}
                height={28}
                className="block size-full object-cover"
                data-checkout-brand-logo
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <WalletCards className="size-3.5" />
            )}
          </span>
          <span className="checkout-brand-name text-sm font-bold tracking-wide text-foreground" title={systemName}>
            {systemName}
          </span>
        </div>
        {display.subtitle && (
          <p className="text-[0.6875rem] text-muted-foreground" data-checkout-subtitle>
            {display.subtitle}
          </p>
        )}
        {hasOrderNumber && (
          <span className={cn("checkout-receipt-serial", openPayment && "max-md:hidden")}>#{order.merchant_order_no}</span>
        )}
      </div>
    ) : null;

  const countdownInHeader = canPay && (terminalChromeElement || cashierRibbonElement);

  function renderPayHeader(): ReactNode {
    if (openPayment) {
      return (
        <CardHeader
          className={cn(
            "checkout-pay-header flex flex-row flex-wrap items-center justify-center gap-2",
            useTwoColumns && "md:px-6 lg:px-8",
          )}
          {...studioTargetProps("pay_header")}
        >
          <CardTitle className="flex min-w-0 items-center leading-none">
            <h1
              tabIndex={-1}
              ref={heading}
              className={cn(
                "flex items-center justify-center gap-1.5 text-[0.8125rem] leading-snug font-medium text-muted-foreground outline-none",
                useTwoColumns && "md:justify-center",
              )}
              data-status-heading
            >
              <AlipayLogo className="size-4 md:size-4" />
              <span>{headingText}</span>
            </h1>
          </CardTitle>
          {statusBadge && !countdownInHeader && (
            <div className="flex shrink-0 items-center" data-checkout-status>
              {statusBadge}
            </div>
          )}
        </CardHeader>
      );
    }
    if (awaitingStartup) {
      return (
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
      );
    }
    if (order) {
      return (
        <CardHeader
          className={cn(
            "checkout-terminal-header flex flex-row flex-wrap items-center justify-center gap-2 text-center",
            useTwoColumns && "md:px-6 lg:px-8",
          )}
          {...studioTargetProps("pay_header")}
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
          {statusBadge && !countdownInHeader && (
            <div className="flex shrink-0 items-center" data-checkout-status>
              {statusBadge}
            </div>
          )}
        </CardHeader>
      );
    }
    return (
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
        {state.visual === "RATE_LIMITED" && <div data-checkout-status>{statusBadge}</div>}
        {statusDetail && (
          <CardDescription className="max-w-xs text-balance text-sm leading-relaxed text-muted-foreground" data-checkout-status-detail>
            {statusDetail}
          </CardDescription>
        )}
      </CardHeader>
    );
  }

  function renderAmountBlock(): ReactNode {
    if (!order || isDemotedAmountState) return null;
    return (
      <div className="checkout-amount-block" {...studioTargetProps("amount")}>
        {openPayment && hasOrderMeta && (
          <div className="checkout-mobile-order" data-checkout-mobile-order>
            {hasOrderProduct && <span className="truncate">{order.product_name}</span>}
            {hasOrderNumber && (
              <span className="shrink-0 font-mono text-muted-foreground" title={order.merchant_order_no}>
                #{shortOrderNo}
              </span>
            )}
          </div>
        )}
        <div
          className="flex w-full min-w-0 flex-wrap items-baseline justify-center gap-x-1 gap-y-1 text-center"
          data-checkout-amount
        >
          <span className="sr-only" data-amount-label>
            {amountLabel}
          </span>
          {canPay ? (
            <Button
              type="button"
              variant="ghost"
              className="group checkout-copy-trigger inline-flex h-auto min-h-0 min-w-0 max-w-full items-baseline justify-center gap-0 rounded-lg border-0 bg-transparent! px-1.5 py-0.5 text-[2.25rem] leading-none font-bold tracking-[-0.035em] whitespace-nowrap tabular-nums text-foreground hover:bg-muted/60! lg:text-[2.625rem]"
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
              {renderCheckoutAmount(formattedAmount)}
              {copiedField === "amount" ? (
                <Check
                  className="ml-[0.18em] size-[0.38em] shrink-0 self-center text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
              ) : (
                <Copy
                  className="ml-[0.18em] size-[0.38em] shrink-0 self-center text-muted-foreground transition-colors group-hover:text-foreground"
                  aria-hidden="true"
                />
              )}
            </Button>
          ) : (
            <strong
              className="min-w-0 text-[2.25rem] leading-none font-bold tracking-[-0.035em] whitespace-nowrap tabular-nums lg:text-[2.625rem]"
              data-payable-amount
              data-checkout-money-digits={amountIntegerDigits}
            >
              {formattedAmount}
            </strong>
          )}
        </div>
        {isFixedAmountCode && (
          <div className="flex justify-center">
            <Badge
              variant="secondary"
              className="h-5 gap-1 px-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
              data-checkout-fixed-amount-badge
            >
              <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
              <span>{messages.fixedAmountBadge}</span>
            </Badge>
          </div>
        )}
        {customAdjustmentHint && (
          <p
            className="checkout-adjustment-pill text-center text-xs text-muted-foreground"
            data-checkout-amount-hint
          >
            {customAdjustmentHint}
          </p>
        )}
      </div>
    );
  }

  function renderConfirmedGuide(): ReactNode {
    if (state.visual !== "CONFIRMED" || !display.confirmed_guide) return null;
    const guide = display.confirmed_guide;
    const safeCtaUrl = checkoutHelpUrl(guide.cta_url);
    return (
      <div
        className="checkout-confirmed-guide mx-auto w-full max-w-[22rem]"
        data-checkout-confirmed-guide
        {...studioTargetProps("confirmed_guide")}
      >
        <p className="checkout-confirmed-guide-title">{guide.title}</p>
        {guide.body && <p className="checkout-confirmed-guide-body">{guide.body}</p>}
        {safeCtaUrl && (
          <a
            href={safeCtaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "mt-2.5 w-full justify-center gap-1.5",
            })}
          >
            <span>{guide.cta_label ?? messages.summary.confirmedGuideCta}</span>
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </a>
        )}
      </div>
    );
  }

  function renderQrBlock(): ReactNode {
    if (!showQrBlock) return null;
    if (qrFailed) {
      return (
        <Alert variant="destructive" data-checkout-qr-failed>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>{messages.qr.failedTitle}</AlertTitle>
          <AlertDescription>
            <Button
              ref={qrRetryButton}
              variant="outline"
              onClick={() => {
                setQrFailed(false);
                setQrRetry((retry) => retry + 1);
              }}
            >
              {messages.qr.failedRetry}
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    const isStandee = display.qr_frame_style === "standee";
    return (
      <div className="flex flex-col items-center gap-2" {...studioTargetProps("qr")}>
        {canPay && <div
          className="checkout-qr-frame"
          data-qr-frame-style={display.qr_frame_style}
        >
          {isStandee && (
            <div className="checkout-qr-standee-head">
              <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-white p-[1.5px] shadow-xs">
                <AlipayLogo className="size-3.5" />
              </span>
              <span>{messages.summary.standeeHeader}</span>
            </div>
          )}
          <div className="checkout-qr-box">
            {isPreviewLoadingQr ? (
              <div
                className="flex size-[200px] items-center justify-center rounded-md bg-muted/40 text-muted-foreground md:size-[224px]"
                aria-hidden="true"
              >
                <QrCode className="size-10 opacity-35" />
              </div>
            ) : (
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
            )}
            {qrLogoOverlayUrl && !isPreviewLoadingQr && (
              <span className="checkout-qr-logo-badge" aria-hidden="true">
                <img
                  ref={!showBrand ? brandLogoImage : undefined}
                  src={qrLogoOverlayUrl}
                  alt=""
                  onError={() => setLogoFailed(true)}
                />
              </span>
            )}
          </div>
          {isStandee && (
            <div className="checkout-qr-standee-foot">
              {isFixedAmountCode ? messages.summary.standeeFooterFixed : messages.summary.standeeFooter}
            </div>
          )}
        </div>}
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
          merchantName={showBrand ? systemName : null}
          orderSuffix={hasOrderNumber ? shortOrderNo : null}
          countdown={showCountdown ? messages.countdownPrefix + countdown : null}
          pauseMessage={paymentPaused ? state.message || messages.suspendedHeading : null}
          pauseHeading={messages.suspendedHeading}
          actionMessage={download.message}
          qrMessages={messages.qr}
          brandAccent={brandAccent}
          customBrandColor={hasCustomBrandColor}
          logoCenterUrl={qrLogoOverlayUrl}
          onImageError={() => {
            setQrFailed(true);
            setExpanded(false);
          }}
          onLogoError={() => setLogoFailed(true)}
        />
      </div>
    );
  }

  function renderInstructionsBlock(): ReactNode {
    if (!showOpenInstructions) return null;
    return (
      <p
        className="mx-auto max-w-full text-center text-[0.8125rem] leading-relaxed text-balance text-muted-foreground md:max-w-[24rem]"
        data-checkout-payment-instructions
        {...studioTargetProps("instructions")}
      >
        <span className="checkout-instructions-touch">
          {canLaunchAlipay
            ? isFixedAmountCode
              ? messages.instructions.mobileLaunchFixed(formattedAmount)
              : messages.instructions.mobileLaunch(formattedAmount)
            : isFixedAmountCode
              ? messages.instructions.mobileScanFixed(formattedAmount)
              : messages.instructions.mobileScan(formattedAmount)}
        </span>
        <span className="checkout-instructions-desktop">
          {isFixedAmountCode
            ? messages.instructions.desktopFixed(formattedAmount)
            : messages.instructions.desktop(formattedAmount)}
        </span>
        {customPaymentInstructions && <span className="block">{customPaymentInstructions}</span>}
      </p>
    );
  }

  function renderInlineActionsBlock(): ReactNode {
    if (!hasActions || !actionsInlineInPayment) return null;
    return (
      <div
        className="checkout-inline-actions flex w-full flex-col items-stretch gap-2"
        data-checkout-actions
        data-checkout-inline-actions="true"
        {...studioTargetProps("actions")}
      >
        {actionsContent}
        {feedback}
      </div>
    );
  }

  const showHeroAmount = Boolean(order && !isDemotedAmountState);
  const showConfirmedGuide = Boolean(state.visual === "CONFIRMED" && display.confirmed_guide);
  const hasPaymentContent = Boolean(
    showHeroAmount || showConfirmedGuide || showQrBlock,
  );

  const orderedPaymentBlocks = ((): ReactNode => {
    const isDefaultOrder =
      display.payment_blocks[0] === "header" &&
      display.payment_blocks[1] === "amount" &&
      display.payment_blocks[2] === "qr" &&
      display.payment_blocks[3] === "instructions" &&
      display.payment_blocks[4] === "actions";

    if (isDefaultOrder) {
      return (
        <>
          {renderPayHeader()}
          {order && hasPaymentContent && (
            <CardContent
              className={cn(
                "flex min-w-0 flex-col gap-5 md:gap-4",
                useTwoColumns && "md:px-6 lg:px-8",
              )}
            >
              {renderAmountBlock()}
              {renderConfirmedGuide()}
              {showQrBlock && (
                <div className="flex flex-col items-center gap-3.5">
                  {renderQrBlock()}
                  {renderInstructionsBlock()}
                </div>
              )}
            </CardContent>
          )}
        </>
      );
    }

    const nodes: ReactNode[] = [];
    for (const block of display.payment_blocks as readonly CheckoutPaymentBlock[]) {
      if (block === "header") {
        nodes.push(<Fragment key="header">{renderPayHeader()}</Fragment>);
      } else if (
        block === "amount" &&
        order &&
        (showHeroAmount || showConfirmedGuide)
      ) {
        nodes.push(
          <div
            key="amount"
            className={cn(
              "px-(--card-spacing) flex min-w-0 flex-col gap-3",
              useTwoColumns && "md:px-6 lg:px-8",
            )}
          >
            {renderAmountBlock()}
            {renderConfirmedGuide()}
          </div>,
        );
      } else if (block === "qr" && showQrBlock) {
        nodes.push(
          <div
            key="qr"
            className={cn(
              "px-(--card-spacing) flex min-w-0 flex-col items-center",
              useTwoColumns && "md:px-6 lg:px-8",
            )}
          >
            {renderQrBlock()}
          </div>,
        );
      } else if (block === "instructions" && showOpenInstructions) {
        nodes.push(
          <div
            key="instructions"
            className={cn("px-(--card-spacing)", useTwoColumns && "md:px-6 lg:px-8")}
          >
            {renderInstructionsBlock()}
          </div>,
        );
      } else if (block === "actions" && hasActions && actionsInlineInPayment) {
        nodes.push(
          <div
            key="actions"
            className={cn("px-(--card-spacing)", useTwoColumns && "md:px-6 lg:px-8")}
          >
            {renderInlineActionsBlock()}
          </div>,
        );
      }
    }
    return nodes;
  })();

  function renderSummaryBlock(block: CheckoutSummaryBlock, hasPriorBlock: boolean): ReactNode {
    const dividerClass = hasPriorBlock
      ? "border-t border-border/60 pt-2.5 md:border-border/70 md:pt-3"
      : undefined;

    if (block === "notice") {
      if (!customNotice) return null;
      const NoticeIcon =
        display.notice_tone === "warning"
          ? AlertTriangle
          : display.notice_tone === "danger"
            ? ShieldAlert
            : display.notice_tone === "success"
              ? Sparkles
              : Info;
      return (
        <div
          key="notice"
          className={cn("checkout-custom-notice", dividerClass && "checkout-custom-notice-spaced")}
          data-checkout-custom-notice
          data-notice-tone={display.notice_tone}
          {...studioTargetProps("notice")}
        >
          <NoticeIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <p className="min-w-0 wrap-anywhere">{customNotice}</p>
        </div>
      );
    }

    if (block === "order_meta") {
      if (!hasOrderMeta || !order) return null;
      return (
        <dl
          key="order_meta"
          className={cn(
            "checkout-receipt-list flex min-w-0 flex-col gap-2 text-[0.8125rem]",
            useTwoColumns && "md:gap-4 md:text-sm",
            dividerClass,
          )}
          {...studioTargetProps("order_meta")}
        >
          {hasOrderProduct && (
            <div
              className={cn(
                "checkout-receipt-row flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1",
                useTwoColumns && "md:flex-col md:items-stretch md:gap-1",
              )}
            >
              <dt className={cn("shrink-0 text-xs text-muted-foreground", useTwoColumns && "md:sr-only")}>
                {messages.summary.product}
              </dt>
              <dd
                className={cn(
                  "min-w-0 max-w-full text-left font-medium text-foreground wrap-anywhere",
                  useTwoColumns && "md:text-[1.25rem] md:font-semibold md:leading-snug md:tracking-[-0.02em]",
                )}
                data-product-name
              >
                {order.product_name}
              </dd>
            </div>
          )}
          {hasOrderNumber && (
            <div
              className={cn(
                "checkout-receipt-row flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1",
                useTwoColumns && "md:flex-col md:items-stretch",
              )}
            >
              <dt className="shrink-0 text-xs text-muted-foreground">
                {messages.summary.merchantOrderNo}
              </dt>
              <dd className={cn("checkout-receipt-value flex min-w-0 max-w-full", useTwoColumns && "md:justify-start")}>
                <Button
                  type="button"
                  variant="ghost"
                  className="group checkout-copy-trigger inline-flex items-start gap-1 h-auto min-h-0 min-w-0 max-w-full border-0 bg-transparent! p-0 text-left text-[length:inherit] leading-[inherit] font-medium break-all whitespace-normal tabular-nums hover:bg-transparent!"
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
                  <span className="min-w-0 font-mono text-balance">{order.merchant_order_no}</span>
                  {copiedField === "orderNo" ? (
                    <Check className="mt-[0.2em] size-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Copy className="mt-[0.2em] size-3 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
                  )}
                </Button>
              </dd>
            </div>
          )}
        </dl>
      );
    }

    if (block === "breakdown") {
      if (!showAdjustmentDetails || !order) return null;
      return (
        <div
          key="breakdown"
          className={cn("checkout-breakdown", dividerClass)}
          data-checkout-breakdown
          {...studioTargetProps("breakdown")}
        >
          <div className="checkout-breakdown-row">
            <span className="checkout-breakdown-label text-muted-foreground">{messages.summary.originalAmount}</span>
            <span className="checkout-breakdown-value tabular-nums text-foreground">
              {checkoutMoney(order.requested_amount_cents)}
            </span>
          </div>
          <div className="checkout-breakdown-row">
            <span className="checkout-breakdown-label text-muted-foreground">{messages.summary.adjustment}</span>
            <span className="checkout-breakdown-value checkout-breakdown-adjustment tabular-nums font-medium">
              {adjustmentCents > 0 ? "+" : ""}{formattedAdjustment}
            </span>
          </div>
          <div className="checkout-breakdown-row pt-0.5 font-semibold md:mt-1 md:border-t md:border-border/80 md:pt-2.5 md:text-[0.9375rem]">
            <span className="checkout-breakdown-label text-foreground">{messages.summary.actualPayable}</span>
            <span className="checkout-breakdown-value tabular-nums text-foreground">{formattedAmount}</span>
          </div>
        </div>
      );
    }

    if (block === "highlights") {
      if (!hasHighlights) return null;
      return (
        <div
          key="highlights"
          className={cn("checkout-highlights", dividerClass)}
          data-checkout-highlights
          {...studioTargetProps("highlights")}
        >
          <p className="checkout-section-label">{messages.summary.highlightsHeading}</p>
          <ul className="checkout-highlights-list">
            {display.highlights.map((item, idx) => (
              <li key={`${idx}-${item}`} className="checkout-highlight-item">
                <Check className="mt-0.5 size-3.5 shrink-0 checkout-accent-icon" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    if (block === "trust_badges") {
      if (!hasTrustBadges) return null;
      return (
        <ul
          key="trust_badges"
          className={cn("checkout-trust-badges", dividerClass)}
          data-checkout-trust-badges
          {...studioTargetProps("trust_badges")}
        >
          {display.trust_badges.map((badge, idx) => (
            <li key={`${idx}-${badge}`} className="checkout-trust-badge">
              <ShieldCheck className="size-3 shrink-0 checkout-accent-icon" aria-hidden="true" />
              <span>{badge}</span>
            </li>
          ))}
        </ul>
      );
    }

    if (block === "faq") {
      if (!hasFaq) return null;
      return (
        <div
          key="faq"
          className={cn("checkout-faq", dividerClass)}
          data-checkout-faq
          {...studioTargetProps("faq")}
        >
          <p className="checkout-section-label">{messages.summary.faqHeading}</p>
          <div className="checkout-faq-list">
            {display.faq.map((entry, idx) => (
              <Collapsible key={`${idx}-${entry.q}`} className="checkout-faq-item">
                <CollapsibleTrigger className="checkout-faq-summary">
                  <span>{entry.q}</span>
                  <ChevronDown className="checkout-faq-chevron size-3.5 shrink-0" aria-hidden="true" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <p className="checkout-faq-answer">{entry.a}</p>
                </CollapsibleContent>
              </Collapsible>
            ))}
          </div>
        </div>
      );
    }

    return null;
  }

  const renderedSummaryBlocks: ReactNode[] = [];
  for (const block of display.summary_blocks) {
    const node = renderSummaryBlock(block, renderedSummaryBlocks.length > 0);
    if (node) renderedSummaryBlocks.push(node);
  }

  const hasFooterRow = Boolean(helpUrl || supportQrUrl || display.footer_text);

  return (
    <div
      className="checkout-page checkout-stage grid min-h-svh grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto_1fr]"
      data-checkout-page
      data-payment-paused={paymentPaused || undefined}
      data-desktop-layout={desktopLayout}
      data-split-reverse={isFullBleedSplit && display.split_reverse ? "true" : undefined}
      data-checkout-accent={
        hasCustomBrandColor ? "custom" : brandAccent !== "default" ? brandAccent : undefined
      }
      data-surface-style={display.surface_style}
      data-card-style={display.card_style}
      data-card-width={display.card_width}
      data-density={display.density}
      data-corner-style={display.corner_style}
      data-font-style={display.font_style}
      data-amount-emphasis={display.amount_emphasis}
      data-button-style={display.button_style}
      data-button-pill={display.button_pill ? "true" : undefined}
      data-qr-frame-style={display.qr_frame_style}
      data-qr-size={display.qr_size}
      data-banner-align={display.banner_align}
      data-has-bg-image={backgroundUrl ? "true" : undefined}
      data-has-showcase-cover={isShowcaseLayout && bannerUrl ? "true" : undefined}
      data-split-active={isSplitDesktop || undefined}
      data-showcase-active={isShowcaseDesktop || undefined}
      data-has-two-columns={useTwoColumns || undefined}
      data-narrow-two-column={(useTwoColumns && !showProductName) || undefined}
      data-studio-preview={isPreview ? "true" : undefined}
    >
      {backgroundUrl && (
        <div className="checkout-bg-layer" aria-hidden="true">
          <img src={backgroundUrl} alt="" className="checkout-bg-image" />
          <div className="checkout-bg-scrim" />
        </div>
      )}
      {hasHeader && (
        <header className="checkout-topbar flex min-w-0 w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 self-start px-4 pt-3 pb-1 md:gap-x-4 md:px-6 md:pt-5 md:pb-2 lg:px-8 lg:pt-6">
          {showTopbarBrand && brandBlock}
          {(topbarStatus || showLocaleToggle || showThemeToggle) && (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {topbarStatus && (
                <div className="flex shrink-0 items-center" data-checkout-status>
                  {topbarStatus}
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
            "checkout-card relative shrink-0 rounded-none bg-transparent ring-0 md:overflow-hidden md:rounded-2xl md:bg-card md:ring-1 md:ring-foreground/10",
            order
              ? cn(
                  "gap-3 py-0 [--card-spacing:0px] md:gap-3.5 md:py-(--card-spacing) md:[--card-spacing:--spacing(6)]",
                  !useTwoColumns &&
                    ((showBannerArea && !isSplitDesktop) || isTerminalLayout) &&
                    "md:pt-0",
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
          data-has-banner={showBannerArea && !isSplitDesktop ? "true" : undefined}
          data-has-chrome={isTerminalLayout && Boolean(order) ? "true" : undefined}
        >
          {showBannerArea && !isSplitDesktop && bannerElement}
          {terminalChromeElement}
          {cashierRibbonElement}
          {receiptStampElement}
          <div
            className={cn(
              "flex min-w-0 flex-col",
              isTerminalOrder ? "gap-2.5 md:gap-3" : "gap-3",
              order &&
                useTwoColumns &&
                (hasActions && !actionsInlineInPayment
                  ? "md:col-start-3 md:row-start-1 md:row-span-2 md:gap-3.5 md:pt-7 md:pb-4 lg:pt-8 lg:pb-5"
                  : "md:col-start-3 md:row-start-1 md:row-span-3 md:gap-3.5 md:py-7 lg:py-8"),
              order && !canPay && useTwoColumns && "md:justify-center",
            )}
            data-checkout-payment
          >
            {isShowcaseDesktop && brandBlock && (
              <div className="flex min-w-0 justify-center md:hidden">{brandBlock}</div>
            )}
            {isTerminalLayout && order && useTwoColumns && (
              <span className="checkout-terminal-index"><span className="hidden md:inline">02 </span>// {messages.summary.paymentHeading}</span>
            )}
            {orderedPaymentBlocks}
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
                <Separator
                  orientation="vertical"
                  className="checkout-column-divider hidden md:col-start-2 md:row-start-1 md:row-span-3 md:block"
                />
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
                {isShowcaseLayout && bannerUrl && (
                  <div className="checkout-showcase-cover" aria-hidden="true">
                    <img src={bannerUrl} alt="" className="checkout-showcase-cover-img" />
                    <div className="checkout-showcase-cover-scrim" />
                  </div>
                )}
                {isShowcaseLayout && order && (
                  <div className="checkout-showcase-hero" {...studioTargetProps("brand")}>
                    {showBrand && (
                      <div className="checkout-showcase-brand">
                        <span
                          className="checkout-brand-mark checkout-showcase-mark"
                          data-logo-shape={display.logo_shape}
                          aria-hidden="true"
                        >
                          {logoUrl && !logoFailed ? (
                            <img
                              ref={brandLogoImage}
                              src={logoUrl}
                              alt=""
                              width={36}
                              height={36}
                              className="block size-full object-cover"
                              data-checkout-brand-logo
                              onError={() => setLogoFailed(true)}
                            />
                          ) : (
                            <WalletCards className="size-4" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="checkout-showcase-name checkout-brand-name" title={systemName}>{systemName}</p>
                          {display.subtitle && (
                            <p className="checkout-showcase-subtitle truncate" data-checkout-subtitle>
                              {display.subtitle}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                    {!canPay && !isDemotedAmountState && (
                      <div className="checkout-showcase-amount-hero">
                        <span className="checkout-showcase-amount-label">{amountLabel}</span>
                        <span className="checkout-showcase-amount-value tabular-nums">
                          {renderCheckoutAmount(formattedAmount)}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {showBannerArea && isSplitDesktop && bannerElement}
                {isTerminalLayout && (
                  <span className="checkout-terminal-index"><span className="hidden md:inline">01 </span>// {messages.summary.heading}</span>
                )}
                {useTwoColumns && !isShowcaseLayout && !isTerminalLayout && (
                  <CardHeader className="hidden min-w-0 flex-wrap items-center justify-between gap-2 md:flex md:px-0">
                    <CardTitle className="min-w-0">
                      <h2 className="text-xs font-semibold tracking-wider text-muted-foreground">
                        {messages.summary.heading}
                      </h2>
                    </CardTitle>
                  </CardHeader>
                )}
                <CardContent
                  className={cn(
                    "flex min-w-0 flex-1 flex-col gap-3 md:px-0",
                    useTwoColumns && "md:gap-4",
                  )}
                >
                  {renderedSummaryBlocks}
                  {hasRefundAlert && (
                    <Alert className="checkout-refund-alert">
                      <AlertCircle aria-hidden="true" />
                      <AlertTitle>
                        {order.refund.status === "FULL"
                          ? messages.summary.refundFullTitle
                          : messages.summary.refundPartialTitle}
                      </AlertTitle>
                      <AlertDescription>{messages.summary.refundDetail}</AlertDescription>
                    </Alert>
                  )}
                </CardContent>
              </section>
            </>
          )}
        </Card>
        {hasFooterRow && (
          <div
            className="checkout-help-row flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 text-right text-sm text-muted-foreground"
            data-checkout-help
            {...studioTargetProps("footer")}
          >
            {display.footer_text && (
              <span
                className="checkout-footer-text mr-auto text-left text-xs text-muted-foreground"
                data-checkout-footer-text
              >
                {display.footer_text}
              </span>
            )}
            {supportQrUrl && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="checkout-help-link checkout-support-trigger h-auto gap-1 rounded-sm px-1 py-0.5 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                data-checkout-support-trigger
                onClick={() => {
                  if (!isPreview) setSupportQrOpen(true);
                }}
              >
                <QrCode className="size-3.5" aria-hidden="true" />
                <span>{display.support_qr_label ?? messages.summary.supportQrTrigger}</span>
              </Button>
            )}
            {helpUrl && (
              <a
                href={helpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="checkout-help-link rounded-sm transition-colors duration-(--motion-fast) hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              >
                {helpLabel}
              </a>
            )}
          </div>
        )}
        {supportQrUrl && !isPreview && (
          <Dialog open={supportQrOpen} onOpenChange={setSupportQrOpen}>
            <DialogContent className="max-w-xs" showCloseButton={false}>
              <DialogHeader className="flex flex-row items-center justify-between gap-2">
                <DialogTitle className="flex items-center gap-1.5 text-base">
                  <MessageSquare className="size-4" aria-hidden="true" />
                  <span>{display.support_qr_label ?? messages.summary.supportQrTitle}</span>
                </DialogTitle>
                <DialogClose
                  render={<Button variant="ghost" size="icon-sm" aria-label={messages.qr.dialogCloseAria} />}
                >
                  <X aria-hidden="true" />
                </DialogClose>
              </DialogHeader>
              <div className="flex flex-col items-center gap-3 pt-1">
                <div className="rounded-xl border border-border bg-white p-3">
                  <img
                    src={supportQrUrl}
                    alt={display.support_qr_label ?? messages.summary.supportQrTitle}
                    width={220}
                    height={220}
                    className="block size-[220px] object-contain"
                    data-checkout-support-qr-image
                  />
                </div>
                <DialogDescription className="text-center text-xs leading-relaxed">
                  {messages.summary.supportQrHint}
                </DialogDescription>
              </div>
            </DialogContent>
          </Dialog>
        )}
        <p className="sr-only" role="status">
          {awaitingStartup
            ? ""
            : state.suspended
              ? messages.suspendedStatusLive
              : headingText}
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
