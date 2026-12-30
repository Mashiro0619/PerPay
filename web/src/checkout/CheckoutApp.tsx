import { checkoutHelpUrl } from "../../../src/shared/checkout-help";
import {
  formatCheckoutTemplate,
  resolveCheckoutDisplay,
  DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
  type CheckoutPaymentBlock,
  type CheckoutSummaryBlock,
} from "../../../src/shared/checkout-display";
import {
  getCheckoutMessages,
  isResolvedCheckoutLocale,
  RESOLVED_CHECKOUT_LOCALE_LABELS,
  RESOLVED_CHECKOUT_LOCALES,
  type CheckoutMessages,
  type ResolvedCheckoutLocale,
} from "../../../src/shared/checkout-i18n";
import { alipayQrLaunchUrl } from "../../../src/shared/collection-code";
import { cn } from "cn";
import {
  Fragment,
  useEffect,
  useMemo,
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
  Check,
  ChevronDown,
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
  checkoutState,
  type CheckoutInitial,
} from "../../../src/shared/checkout-view";
import {
  copyCheckoutAmount,
  isAlipaySchemeBlockedBrowser,
  navigateToAlipayScheme,
  navigateToReturnUrl,
} from "./alipay-launch";
import { checkoutCountdown, createCheckoutController, initialSnapshot } from "./controller";
import { checkoutLocale, paymentView } from "./payment-view";
import { useQrDownload } from "./use-qr-download";
import { AlipayLogo } from "./AlipayLogo";
import type { CheckoutStudioTarget } from "./studio-preview-protocol";
import "./checkout-layout.css";

import CheckoutQrDialog from "./CheckoutQrDialog";

const CHECKOUT_LOCALE_STORAGE_KEY = "perpay:checkout-locale";

function countdownText(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return (hours ? pad(hours) + ":" : "") + pad(minutes) + ":" + pad(seconds % 60);
}

type Controller = ReturnType<typeof createCheckoutController>;

function PaymentCountdown({ controller }: { controller: Controller }) {
  const seconds = useSyncExternalStore(
    controller.subscribe,
    () => checkoutCountdown(controller.getSnapshot()).seconds,
    () => checkoutCountdown(controller.getServerSnapshot()).seconds,
  );
  return countdownText(seconds);
}

function ReturnCountdown({ controller, seconds, format }: {
  controller: Controller;
  seconds: number;
  format: (seconds: number) => string;
}) {
  const left = useSyncExternalStore(controller.subscribe, controller.getReturnSeconds, () => null);
  return format(left ?? seconds);
}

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

function actionIcon(Icon: typeof RefreshCw, busy = false): ReactNode {
  return busy
    ? <Spinner aria-hidden="true" data-icon="inline-start" />
    : <Icon aria-hidden="true" data-icon="inline-start" />;
}

function copyIcon(copied: boolean, sizeClass: string): ReactNode {
  return copied
    ? <Check className={cn(sizeClass, "text-emerald-600 dark:text-emerald-400")} aria-hidden="true" />
    : <Copy className={cn(sizeClass, "text-muted-foreground transition-colors group-hover:text-foreground")} aria-hidden="true" />;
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

const BRAND_MARKS = {
  topbar: {
    size: 32, className: "", icon: "size-4",
    groupClass: "checkout-brand",
    title: "checkout-brand-name text-sm font-semibold tracking-tight text-foreground md:text-base",
    subtitle: "checkout-brand-subtitle truncate text-[0.6875rem] leading-tight text-muted-foreground",
  },
  banner: {
    size: 40, className: "checkout-banner-mark", icon: "size-5",
    groupClass: "checkout-banner-brand",
    title: "checkout-banner-title checkout-brand-name",
    subtitle: "checkout-banner-subtitle truncate",
  },
  terminal: { size: 20, className: "size-5 rounded-[4px]", icon: null },
  cashier: {
    size: 32, className: "checkout-cashier-mark", icon: "size-4",
    groupClass: "checkout-cashier-brand flex min-w-0 items-center gap-2.5",
    title: "checkout-brand-name text-sm font-semibold text-foreground",
    subtitle: "truncate text-[0.6875rem] text-muted-foreground",
  },
  receipt: { size: 28, className: "size-7", icon: "size-3.5" },
  showcase: {
    size: 36, className: "checkout-showcase-mark", icon: "size-4",
    groupClass: "checkout-showcase-brand",
    title: "checkout-showcase-name checkout-brand-name",
    subtitle: "checkout-showcase-subtitle truncate",
  },
} as const;

const NOTICE_ICONS = { info: Info, warning: AlertTriangle, danger: ShieldAlert, success: Sparkles };

const ACTION_BUTTON_CLASS =
  "checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium";
const LAUNCH_BUTTON_CLASS =
  "checkout-query-action checkout-primary-btn checkout-alipay-launch h-auto min-h-9 w-full rounded-lg py-1.5 text-sm font-medium";

function paymentBlocks(
  order: readonly CheckoutPaymentBlock[],
  twoColumns: boolean,
  blocks: Record<CheckoutPaymentBlock, ReactNode> & { guide: ReactNode },
) {
  const { header, amount, guide, qr, instructions } = blocks;
  const inset = twoColumns && "md:px-6 lg:px-8";
  // The default layout groups the amount and QR into a single card body.
  if (DEFAULT_CHECKOUT_PAYMENT_BLOCKS.every((block, i) => order[i] === block)) {
    return (
      <>
        {header}
        {(amount || guide || qr) && (
          <CardContent className={cn("flex min-w-0 flex-col gap-5 md:gap-4", inset)}>
            {amount}
            {guide}
            {qr && (
              <div className="flex flex-col items-center gap-3.5">
                {qr}
                {instructions}
              </div>
            )}
          </CardContent>
        )}
      </>
    );
  }

  return order.map((block) => {
    if (block === "header") return <Fragment key={block}>{header}</Fragment>;
    const content = block === "amount" && guide ? <>{amount}{guide}</> : blocks[block];
    if (!content) return null;
    return (
      <div
        key={block}
        className={cn(
          "px-(--card-spacing)",
          block === "amount" && "flex min-w-0 flex-col gap-3",
          block === "qr" && "flex min-w-0 flex-col items-center",
          inset,
        )}
      >
        {content}
      </div>
    );
  });
}

type LaunchHint =
  | { status: "wechatBlocked" | "unsupported" | "unavailable"; amount?: never }
  | { status: "launching" | "launchingCopied"; amount: string };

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
    controller.getViewSnapshot,
    controller.getServerSnapshot,
  );
  const preview = isPreview ? initialSnapshot(initial, true) : null;
  const state = preview ?? liveState;

  const [expanded, setExpanded] = useState(false),
    [supportQrOpen, setSupportQrOpen] = useState(false),
    [qrFailed, setQrFailed] = useState(false),
    [qrRetry, setQrRetry] = useState(0),
    [logoFailed, setLogoFailed] = useState(false),
    [launch, setLaunch] = useState<"idle" | "checking" | "attempted">("idle"),
    [blockedBrowser] = useState(() =>
      !isPreview && typeof navigator !== "undefined" && isAlipaySchemeBlockedBrowser(navigator.userAgent),
    ),
    [launchHint, setLaunchHint] = useState<LaunchHint | null>(null),
    [copyResult, setCopyResult] = useState<{
      field: "amount" | "orderNo";
      copied: boolean;
      value: string;
    } | null>(null),
    [autoReturnCancelled, setAutoReturnCancelled] = useState(false),
    [manualLocale, setManualLocale] = useState<ResolvedCheckoutLocale | null>(null);
  const qrImage = useRef<HTMLImageElement>(null),
    brandLogoImage = useRef<HTMLImageElement>(null),
    lastZoomTrigger = useRef<HTMLButtonElement | null>(null),
    qrRetryButton = useRef<HTMLButtonElement>(null),
    returnLink = useRef<HTMLAnchorElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    wasExpanded = useRef(false),
    launchToken = useRef(0),
    copyToken = useRef(0);

  const order = state.order;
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
  const { phase, openPayment, copy, returnUrl, Icon: StatusIcon } = status;
  const systemName = display.name;
  const {
    show_brand: showBrand,
    show_product_name: showProductName,
    show_merchant_order_no: showMerchantOrderNo,
    show_countdown: showCountdown,
    show_theme_toggle: showThemeToggle,
  } = display;

  const awaitingStartup = phase === "loading";
  const paymentPaused = phase === "paused";
  const canPay = phase === "pay";
  const isTerminalOrder = Boolean(order && phase === "terminal");

  // Keep the last verified order and amount when a 503 changes the heading.
  const orderState = order && checkoutState(order);
  const payable = orderState === "UNPAID" ? order?.payment_instructions : null;
  const paidAmount = orderState === "CONFIRMED" ? order?.payment.received_amount_cents : null;
  const cents = payable?.payable_amount_cents ?? paidAmount ?? order?.requested_amount_cents ?? 0;
  const formattedAmount = checkoutMoney(cents);
  const showHeroAmount = orderState === "UNPAID" || orderState === "CONFIRMED";
  const amountIntegerDigits = Math.floor(cents / 100).toString().length;
  const amountLabel = payable
    ? messages.amountLabels.payable
    : paidAmount != null
      ? messages.amountLabels.paid
      : messages.amountLabels.order;
  const adjustmentCents = payable && order ? cents - order.requested_amount_cents : 0;
  const formattedAdjustment = adjustmentCents === 0
    ? ""
    : (adjustmentCents < 0 ? "-" : "") + checkoutMoney(Math.abs(adjustmentCents));
  const showAdjustmentDetails =
    canPay && adjustmentCents !== 0 && display.show_amount_adjustment;

  const hasOrderProduct = Boolean(order && showProductName && order.product_name);
  const hasOrderNumber = Boolean(order && showMerchantOrderNo && order.merchant_order_no);
  const orderNo = order?.merchant_order_no ?? "";
  const suffix = orderNo.slice(-8);
  const shortOrderNo = orderNo.length <= 14 ? orderNo : "…" + (suffix.replace(/^[._-]+/u, "") || suffix);
  const hasOrderMeta = hasOrderProduct || hasOrderNumber;
  const hasRefundAlert = Boolean(order && order.refund.status !== "NONE");
  const visibleSummary: Record<CheckoutSummaryBlock, unknown> = {
    notice: display.notice,
    order_meta: hasOrderMeta,
    breakdown: showAdjustmentDetails,
    highlights: display.highlights.length,
    trust_badges: display.trust_badges.length,
    faq: display.faq.length,
  };
  const summaryBlocks = order ? display.summary_blocks.filter((block) => visibleSummary[block]) : [];
  const hasSummaryBody = hasRefundAlert || summaryBlocks.length > 0;

  const assetUrl = (kind: "logo" | "banner" | "background" | "support_qr") => {
    if (isPreview) return initial.previewAssetUrls?.[kind] ?? null;
    const version = display[`${kind}_version`];
    if (!version) return null;
    if (kind === "logo") return initial.logoBaseUrl ? `${initial.logoBaseUrl}?v=${version}` : null;
    return initial.assetBaseUrl ? `${initial.assetBaseUrl}/${kind}?v=${version}` : null;
  };
  const logoUrl = assetUrl("logo");
  const bannerUrl = assetUrl("banner");
  const backgroundUrl = assetUrl("background");
  const supportQrUrl = assetUrl("support_qr");
  const brandAccent = display.brand_accent;
  const hasCustomBrandColor = Boolean(display.brand_color);
  const helpUrl = checkoutHelpUrl(display.help_url);
  const helpLabel = display.has_custom_help_label ? display.help_label : messages.helpDefaultLabel;

  const isPreviewLoadingQr = canPay && !initial.qrUrl;
  const showQrBlock = canPay || (paymentPaused && expanded);
  const directLaunchUrl = order?.payment_instructions?.collection_code_payload
    ? alipayQrLaunchUrl(order.payment_instructions.collection_code_payload)
    : null;
  const canLaunchAlipay =
    display.show_alipay_launch &&
    !blockedBrowser &&
    canPay &&
    (directLaunchUrl !== null || Boolean(initial.alipayLaunchAvailable));
  const canSaveQr = canPay && !isPreviewLoadingQr && !qrFailed;
  const launchingAlipay = launch === "checking";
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
    if (awaitingStartup || state.suspended) return "pay_header";
    if (!canPay || !showCountdown) return null;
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

  const showMobileSave = canSaveQr && (!canLaunchAlipay || launch !== "idle");
  const countdown = preview
    ? countdownText(checkoutCountdown(preview).seconds)
    : <PaymentCountdown controller={controller} />;
  const countdownUrgent = canPay && showCountdown && checkoutCountdown(state).urgent;
  const retryAllowed = status.query !== null;
  const blocked = !isPreview && (state.busy || state.unavailable || state.retryAt > Date.now());
  const reloadPath = initial.apiUrl.startsWith("/api/public/v1/checkouts/")
    ? "/checkout/" + initial.apiUrl.slice("/api/public/v1/checkouts/".length)
    : "";
  const hasActions = Boolean(canLaunchAlipay || showMobileSave || retryAllowed || returnUrl);
  const hasFooterActions = hasActions && !actionsInline;
  const terminalNoteText = isTerminalOrder ? status.detail : "";
  const sideBySideTerminalActions = Boolean(!canPay && returnUrl && retryAllowed);
  const hasFooterRow = Boolean(helpUrl || supportQrUrl || display.footer_text);

  const autoReturnSeconds = state.visual === "CONFIRMED" && returnUrl &&
    state.initialized && !state.revalidatingAfterRestore && !state.message && !autoReturnCancelled
    ? display.auto_return_seconds
    : null;

  const copyValue = copyResult?.field === "orderNo"
    ? order?.merchant_order_no
    : canPay ? (cents / 100).toFixed(2) : null;
  const displayedCopy = copyResult?.value === copyValue ? copyResult : null;
  const copiedField = displayedCopy?.copied ? displayedCopy.field : null;
  const copyMessage = !displayedCopy
    ? download.message
    : !displayedCopy.copied ? messages.copyUnsupported
    : copiedField === "amount" ? messages.copyAmountSuccess(formattedAmount) : messages.copyOrderNoSuccess;
  const toast = expanded ? "" : copyMessage;
  const templateValues = { amount: formattedAmount, offset: formattedAdjustment };
  const customPaymentInstructions = display.payment_instructions
    ? formatCheckoutTemplate(display.payment_instructions, templateValues)
    : null;
  const customAdjustmentHint = showAdjustmentDetails && display.adjustment_hint
    ? formatCheckoutTemplate(display.adjustment_hint, templateValues)
    : null;
  const actionFeedback = !launchHint
    ? status.feedback
    : launchHint.amount === undefined
      ? messages.alipayLaunch[launchHint.status]
      : messages.alipayLaunch[launchHint.status](launchHint.amount);

  function openQrDialog(trigger: HTMLButtonElement | null) {
    if (isPreview && previewInteractive) return;
    lastZoomTrigger.current = trigger;
    setExpanded(true);
  }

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

  const interactive = isPreview && previewInteractive;
  function studioTargetProps(target: CheckoutStudioTarget) {
    if (!interactive) return {};
    return {
      tabIndex: 0,
      "data-studio-target": target,
      "data-studio-label": STUDIO_TARGET_LABELS[target],
      "data-studio-active": previewActiveTarget === target ? "true" : undefined,
    };
  }

  // Capture pointer activation before buttons and links, including nested preview targets.
  function activateTarget(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof Element)) return;
    const hit = event.target.closest<HTMLElement>("[data-studio-target]");
    const target = hit?.dataset.studioTarget as CheckoutStudioTarget | undefined;
    if (!target || !Object.hasOwn(STUDIO_TARGET_LABELS, target)) return;
    const key = "key" in event ? event.key : undefined;
    if (key !== undefined && (hit !== event.target || (key !== "Enter" && key !== " "))) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Enter" || event.type === "dblclick") onPreviewEdit?.(target);
    else onPreviewSelect?.(target);
  }

  async function copyField(field: "amount" | "orderNo" | "launch", amount = cents) {
    if (isPreview) return false;
    const token = ++copyToken.current;
    const value = field === "orderNo" ? order?.merchant_order_no : (amount / 100).toFixed(2);
    const attempt = launchToken.current;
    const current = () => {
      if (token !== copyToken.current || document.hidden) return false;
      if (field === "orderNo") return controller.getSnapshot().order?.merchant_order_no === value;
      return attempt === launchToken.current && controller.currentPayment()?.payable_amount_cents === amount;
    };
    if (!value || !current()) return false;
    const copied = await copyCheckoutAmount(value, current);
    if (!current()) return false;
    if (field !== "launch") {
      download.clearMessage();
      setCopyResult({ field, copied, value });
    }
    return copied;
  }

  async function launchAlipay(event?: MouseEvent<HTMLAnchorElement>) {
    const payment = !isPreview && canLaunchAlipay && controller.currentPayment();
    if (
      !payment ||
      payment.payable_amount_cents !== cents ||
      payment.collection_code_payload !== payable?.collection_code_payload
    ) {
      event?.preventDefault();
      return;
    }
    if (!event && launchingAlipay) return;
    const token = ++launchToken.current;
    // Both paths need the clipboard request inside the user gesture.
    const copying = copyField("launch");
    const blocked = isAlipaySchemeBlockedBrowser(navigator.userAgent);
    setLaunch(event || blocked ? "attempted" : "checking");
    if (blocked) {
      event?.preventDefault();
      setLaunchHint({ status: "wechatBlocked" });
      return;
    }
    if (event) {
      // The browser follows the validated link directly.
      setLaunchHint({ status: "launching", amount: formattedAmount });
      if (await copying && launchToken.current === token) {
        setLaunchHint({ status: "launchingCopied", amount: formattedAmount });
      }
      return;
    }

    try {
      await controller.ensureLatest();
      if (launchToken.current !== token) return;
      const latest = controller.currentPayment();
      if (!latest) return;
      const payload = latest.collection_code_payload;
      const url = payload && alipayQrLaunchUrl(payload);
      if (!url) {
        setLaunchHint({ status: "unsupported" });
        return;
      }
      const amount = latest.payable_amount_cents;
      const copied = await (amount === cents ? copying : copyField("launch", amount));
      // A slow clipboard may span another poll, a pause or local expiry.
      const current = controller.currentPayment();
      if (
        launchToken.current !== token ||
        current?.payable_amount_cents !== amount ||
        current.collection_code_payload !== payload
      ) return;
      setLaunchHint({ status: copied ? "launchingCopied" : "launching", amount: checkoutMoney(amount) });
      navigateToAlipayScheme(url);
    } catch {
      if (launchToken.current === token && controller.currentPayment()) {
        setLaunchHint({ status: "unavailable" });
      }
    } finally {
      if (launchToken.current === token) setLaunch("attempted");
    }
  }

  useEffect(() => {
    if (isPreview) return;
    return controller.start(() => {
      copyToken.current++;
      launchToken.current++;
    });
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
  useEffect(() => {
    if (showLocaleToggle) setLocaleToggleSeen(true);
  }, [showLocaleToggle]);
  useEffect(() => {
    if (!canPay) {
      launchToken.current += 1;
      if (!paymentPaused) setExpanded(false);
      setQrFailed(false);
      setLaunch("idle");
      setLaunchHint(null);
      if (wasExpanded.current && !paymentPaused) heading.current?.focus();
    } else if (qrFailed && wasExpanded.current) {
      qrRetryButton.current?.focus();
    }
    wasExpanded.current = showQrBlock && expanded;
  }, [canPay, expanded, paymentPaused, qrFailed, showQrBlock]);
  useEffect(() => {
    if (state.feedback) {
      setLaunchHint(null);
      copyToken.current++;
      setCopyResult(null);
      download.clearMessage();
    }
  }, [state.feedback, download.clearMessage]);
  useEffect(() => {
    if (!launchHint?.status) return;
    setCopyResult(null);
    download.clearMessage();
    const timer = window.setTimeout(() => setLaunchHint(null), 5000);
    return () => window.clearTimeout(timer);
  }, [launchHint?.status, launchHint?.amount, download.clearMessage]);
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
    if (download.message) {
      copyToken.current++;
      setCopyResult(null);
    }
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
  useEffect(() => {
    if (!copyResult) return;
    if (!displayedCopy) {
      setCopyResult(null);
      return;
    }
    const timer = window.setTimeout(() => setCopyResult(null), 2400);
    return () => window.clearTimeout(timer);
  }, [copyResult, displayedCopy]);

  const stateIcon = (
    <div className="checkout-state-icon" data-tone={status.tone} aria-hidden="true">
      <StatusIcon />
    </div>
  );

  function brandMark(variant: keyof typeof BRAND_MARKS) {
    const { size, className, icon } = BRAND_MARKS[variant];
    const topbar = variant === "topbar";
    if (!icon && (!logoUrl || logoFailed)) return null;
    return (
      <span
        className={cn("checkout-brand-mark", className)}
        data-logo-shape={display.logo_shape}
        aria-hidden="true"
      >
        {logoUrl && !logoFailed ? (
          <img
            ref={!topbar || showTopbarBrand ? brandLogoImage : undefined}
            src={logoUrl}
            alt=""
            width={size}
            height={size}
            decoding={topbar ? "async" : undefined}
            className={cn(topbar && "checkout-brand-logo", "block size-full object-cover")}
            data-checkout-brand-logo
            onError={() => setLogoFailed(true)}
          />
        ) : (
          <WalletCards className={icon ?? undefined} />
        )}
      </span>
    );
  }

  function renderBrand(variant: "topbar" | "banner" | "cashier" | "showcase") {
    const { groupClass, title, subtitle } = BRAND_MARKS[variant];
    const topbar = variant === "topbar";
    const Group = topbar ? "span" : "div";
    const Text = topbar ? "span" : "p";
    // Cashier and showcase select the entire surrounding area in the studio.
    const hotspot = topbar || variant === "banner" ? studioTargetProps("brand") : {};
    return (
      <Group className={groupClass} {...hotspot}>
        {brandMark(variant)}
        <Group className={topbar ? "flex min-w-0 flex-col" : "min-w-0"}>
          <Text className={title} title={systemName}>{systemName}</Text>
          {display.subtitle && (
            <Text className={subtitle} data-checkout-subtitle>{display.subtitle}</Text>
          )}
        </Group>
      </Group>
    );
  }

  function renderCountdownTime(terminal = false) {
    if (!order) return null;
    return (
      <time
        className={terminal ? "checkout-terminal-ttl tabular-nums" : "tabular-nums"}
        dateTime={order.checkout.expires_at}
        role="timer"
        aria-live="off"
        data-countdown
        data-countdown-urgent={terminal ? countdownUrgent || undefined : undefined}
      >
        {terminal ? messages.countdownPrefix : <span>{messages.countdownPrefix}</span>}
        {countdown}
      </time>
    );
  }

  function renderStatusBadge(wrapperClass?: string) {
    return (
      <div className={wrapperClass} data-checkout-status>
        <Badge
          className="checkout-status-badge h-auto min-h-6 max-w-full whitespace-normal px-2.5 py-1 leading-none"
          data-countdown-urgent={countdownUrgent || undefined}
          variant={state.visual === "NOT_FOUND" ? "destructive" : countdownUrgent ? "warning" : "secondary"}
        >
          {canPay && order ? (
            <>
              <span className="sr-only">{copy.badge}</span>
              {renderCountdownTime()}
            </>
          ) : awaitingStartup ? (
            messages.loadingBadge
          ) : state.suspended ? (
            messages.suspendedBadge
          ) : (
            copy.badge
          )}
        </Badge>
      </div>
    );
  }

  function renderBanner() {
    return (
      <div
        className="checkout-banner"
        data-checkout-banner
        data-banner-height={display.banner_height}
        data-banner-align={display.banner_align}
        data-has-banner-image={bannerUrl ? "true" : undefined}
        {...studioTargetProps("banner")}
      >
        {bannerUrl && (
          <img src={bannerUrl} alt="" className="checkout-banner-image" data-checkout-banner-image />
        )}
        <div className="checkout-banner-scrim" aria-hidden="true" />
        {layout === "banner" && (
          <div className="checkout-banner-content">
            {showBrand && renderBrand("banner")}
            {display.banner_align === "left" && !showBrand && showHeroAmount && (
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
    );
  }

  function renderCardChrome(): ReactNode {
    if (!order) return null;
    switch (layout) {
      case "terminal":
        return (
          <div className="checkout-terminal-chrome" {...studioTargetProps("brand")}>
            <div className={cn("flex min-w-0 items-center gap-2.5", showBrand && "checkout-terminal-brand")}>
              <span className="checkout-terminal-dot" data-tone={status.tone} aria-hidden="true" />
              {showBrand && (
                <span className="flex min-w-0 items-center gap-2">
                  {brandMark("terminal")}
                  <span className="checkout-brand-name font-semibold text-foreground" title={systemName}>{systemName}</span>
                </span>
              )}
            </div>
            <div className="checkout-terminal-meta flex shrink-0 items-center gap-2.5 tabular-nums text-[0.6875rem] text-muted-foreground">
              {hasOrderNumber && (
                <span className="hidden max-w-[11rem] truncate md:inline">#{order.merchant_order_no}</span>
              )}
              {statusLocation === "terminal" && renderCountdownTime(true)}
            </div>
          </div>
        );
      case "cashier":
        return showBrand ? (
          <div className="checkout-cashier-ribbon" {...studioTargetProps("brand")}>
            {renderBrand("cashier")}
            {statusLocation === "cashier" &&
              renderStatusBadge("checkout-cashier-status flex shrink-0 items-center")}
          </div>
        ) : null;
      case "receipt":
        return showBrand ? (
          <div className="checkout-receipt-stamp" {...studioTargetProps("brand")}>
            <div className="flex min-w-0 max-w-full items-center justify-center gap-2">
              {brandMark("receipt")}
              <span className="checkout-brand-name text-sm font-bold tracking-wide text-foreground" title={systemName}>
                {systemName}
              </span>
            </div>
            {display.subtitle && (
              <p className="text-[0.6875rem] text-muted-foreground" data-checkout-subtitle>{display.subtitle}</p>
            )}
            {hasOrderNumber && (
              <span className={cn("checkout-receipt-serial", openPayment && "max-md:hidden")}>#{order.merchant_order_no}</span>
            )}
          </div>
        ) : null;
      default:
        return null;
    }
  }

  function renderPayHeader(): ReactNode {
    const renderHeading = (className: string, content: ReactNode, titleClass = "min-w-0") => (
      <CardTitle className={titleClass}>
        <h1 tabIndex={-1} ref={heading} className={className} data-status-heading>
          {content}
        </h1>
      </CardTitle>
    );

    if (order && !awaitingStartup) {
      return (
        <CardHeader
          className={cn(
            openPayment ? "checkout-pay-header" : "checkout-terminal-header",
            "flex flex-row flex-wrap items-center justify-center gap-2",
            !openPayment && "text-center",
            twoColumns && "md:px-6 lg:px-8",
          )}
          {...studioTargetProps("pay_header")}
        >
          {renderHeading(
            cn(
              "flex items-center justify-center",
              openPayment
                ? "gap-1.5 text-[0.8125rem] leading-snug font-medium text-muted-foreground outline-none"
                : "gap-2 text-lg leading-snug font-semibold tracking-tight outline-none",
              twoColumns && "md:justify-center",
              twoColumns && !openPayment && "lg:text-xl",
            ),
            <>
              {openPayment ? <AlipayLogo className="size-4 md:size-4" /> : stateIcon}
              <span>{status.heading}</span>
            </>,
            "flex min-w-0 items-center leading-none",
          )}
          {statusLocation === "pay_header" && renderStatusBadge("flex shrink-0 items-center")}
        </CardHeader>
      );
    }
    if (awaitingStartup) {
      return (
        <CardHeader
          className={cn(
            "checkout-terminal-header flex flex-col items-center gap-2.5 text-center",
            twoColumns && "md:px-6 lg:px-8",
          )}
        >
          <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-2">
            {renderHeading(
              cn(
                "flex items-center justify-center gap-2 text-lg font-semibold tracking-tight outline-none",
                twoColumns && "md:justify-center md:text-xl lg:text-2xl",
              ),
              <>
                <AlipayLogo className="size-6 md:size-8" />
                <span>{status.heading}</span>
              </>,
            )}
            {renderStatusBadge("flex shrink-0 items-center")}
          </div>
          <CardDescription className="max-w-sm text-center text-balance leading-relaxed">
            {messages.loadingDescription}
          </CardDescription>
        </CardHeader>
      );
    }
    return (
      <CardHeader className="checkout-terminal-header flex flex-col items-center gap-2.5 px-0 text-center md:gap-2.5 md:px-8">
        <div className="flex w-full min-w-0 flex-col items-center justify-center gap-2">
          <div className="flex min-w-0 flex-col items-center gap-3">
            {stateIcon}
            {renderHeading("text-lg font-semibold tracking-tight outline-none md:text-xl", status.heading)}
          </div>
        </div>
        {statusLocation === "rate_limited" && renderStatusBadge()}
        {status.detail && (
          <CardDescription className="max-w-xs text-balance text-sm leading-relaxed text-muted-foreground" data-checkout-status-detail>
            {status.detail}
          </CardDescription>
        )}
      </CardHeader>
    );
  }

  function renderAmountBlock(): ReactNode {
    if (!order || !showHeroAmount) return null;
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
          <span className="sr-only" data-amount-label>{amountLabel}</span>
          {canPay ? (
            <Button
              type="button"
              variant="ghost"
              className="group checkout-copy-trigger inline-flex h-auto min-h-0 min-w-0 max-w-full items-baseline justify-center gap-0 rounded-lg border-0 bg-transparent! px-1.5 py-0.5 text-[2.25rem] leading-none font-bold tracking-[-0.035em] whitespace-nowrap tabular-nums text-foreground hover:bg-muted/60! lg:text-[2.625rem]"
              data-payable-amount
              data-checkout-money-digits={amountIntegerDigits}
              aria-label={messages.copyAmountAria(formattedAmount)}
              title={messages.copyAmountTitle}
              onClick={() => void copyField("amount")}
            >
              <span aria-hidden="true" className="w-[0.56em] shrink-0" />
              {renderCheckoutAmount(formattedAmount)}
              {copyIcon(copiedField === "amount", "ml-[0.18em] size-[0.38em] shrink-0 self-center")}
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
        {customAdjustmentHint && (
          <p className="checkout-adjustment-pill text-center text-xs text-muted-foreground" data-checkout-amount-hint>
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
        {canPay && (
          <div className="checkout-qr-frame" data-qr-frame-style={display.qr_frame_style}>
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
              <div className="checkout-qr-standee-foot">{messages.summary.standeeFooter}</div>
            )}
          </div>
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
          merchantName={showBrand ? systemName : null}
          orderSuffix={hasOrderNumber ? shortOrderNo : null}
          countdown={showCountdown ? <>{messages.countdownPrefix}{countdown}</> : null}
          pauseMessage={paymentPaused ? status.message || messages.suspendedHeading : null}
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

  function renderActions(): ReactNode {
    if (!hasActions) return null;
    const body = (
      <>
        <div
          className={cn(
            "flex w-full flex-col items-stretch gap-2.5",
            sideBySideTerminalActions
              ? "md:mx-auto md:grid md:max-w-[22rem] md:grid-cols-2"
              : order && !twoColumns
                ? "md:mx-auto md:max-w-[15rem]"
                : "md:mx-auto md:max-w-[16rem]",
          )}
        >
          {phase === "review" && (
            <p className="checkout-review-feedback" role="status" data-checkout-action-feedback>
              {status.feedback || messages.controller.syncing}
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
                {actionIcon(ArrowLeft)}
                {autoReturnSeconds !== null ? (
                  <ReturnCountdown
                    controller={controller}
                    seconds={autoReturnSeconds}
                    format={messages.actions.returnMerchantCountdown}
                  />
                ) : state.visual === "CONFIRMED" ? messages.actions.returnMerchant : messages.actions.returnMerchantResolve}
              </a>
              {autoReturnSeconds !== null && (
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
                        className={buttonVariants({ variant: "default", size: "lg", className: LAUNCH_BUTTON_CLASS })}
                        data-alipay-launch
                        onClick={(event) => void launchAlipay(event)}
                      >
                        {actionIcon(ExternalLink)}
                        {messages.actions.openAlipay}
                      </a>
                    ) : (
                      <Button
                        variant="default"
                        size="lg"
                        className={LAUNCH_BUTTON_CLASS}
                        disabled={launchingAlipay || state.unavailable}
                        aria-busy={launchingAlipay || undefined}
                        data-alipay-launch
                        onClick={() => void launchAlipay()}
                      >
                        {actionIcon(ExternalLink, launchingAlipay)}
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
                        setLaunchHint(null);
                        download.save();
                      }}
                    >
                      {actionIcon(Download, download.busy)}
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
                      ACTION_BUTTON_CLASS,
                      !order && !returnUrl && "checkout-primary-btn",
                      sideBySideTerminalActions && "md:h-full",
                    )}
                    disabled={blocked}
                    aria-busy={state.busy || undefined}
                    onClick={() => {
                      if (isPreview) return;
                      launchToken.current += 1;
                      setLaunch((current) => current === "checking" ? "attempted" : current);
                      setLaunchHint(null);
                      void controller.refresh(true);
                    }}
                  >
                    {actionIcon(RefreshCw, state.busy)}
                    {status.query}
                  </Button>
                ) : (
                  <a
                    href={reloadPath}
                    className={buttonVariants({ variant: "secondary", size: "lg", className: ACTION_BUTTON_CLASS })}
                    data-checkout-reload
                  >
                    {actionIcon(RefreshCw)}
                    {messages.actions.reloadPage}
                  </a>
                ))}
              {phase === "review" && (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="checkout-query-action h-auto min-h-9 w-full rounded-lg py-1.5 text-sm"
                  onClick={controller.returnToPayment}
                >
                  {actionIcon(QrCode)}
                  {messages.actions.resumePayment}
                </Button>
              )}
            </div>
          )}
        </div>
        {phase !== "review" && (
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
        )}
      </>
    );

    if (actionsInline) {
      return (
        <div
          className="checkout-inline-actions flex w-full flex-col items-stretch gap-2"
          data-checkout-actions
          data-checkout-inline-actions="true"
          {...studioTargetProps("actions")}
        >
          {body}
        </div>
      );
    }

    return (
      <CardFooter
        className={cn(
          "checkout-actions flex flex-col items-stretch gap-2 border-t-0 bg-transparent md:gap-2.5",
          order
            ? cn(
                isTerminalOrder
                  ? "px-(--card-spacing) pt-1 pb-0 md:pb-(--card-spacing)"
                  : cn("mt-1 pt-0 md:mt-0", hasSummaryBody ? "pb-0 md:pb-1" : "pb-(--card-spacing)"),
                twoColumns &&
                  "md:col-start-3 md:row-start-3 md:rounded-none md:px-6 md:pt-0 md:pb-7 lg:px-8 lg:pb-8",
              )
            : "px-0 pt-0 pb-0 md:px-8 md:pb-8",
        )}
        data-checkout-actions
        {...studioTargetProps("actions")}
      >
        {body}
      </CardFooter>
    );
  }

  function renderSummaryHeader(): ReactNode {
    if (layout === "showcase") {
      return (
        <>
          {bannerUrl && (
            <div className="checkout-showcase-cover" aria-hidden="true">
              <img src={bannerUrl} alt="" className="checkout-showcase-cover-img" />
              <div className="checkout-showcase-cover-scrim" />
            </div>
          )}
          <div className="checkout-showcase-hero" {...studioTargetProps("brand")}>
            {showBrand && renderBrand("showcase")}
            {!canPay && showHeroAmount && (
              <div className="checkout-showcase-amount-hero">
                <span className="checkout-showcase-amount-label">{amountLabel}</span>
                <span className="checkout-showcase-amount-value tabular-nums">
                  {renderCheckoutAmount(formattedAmount)}
                </span>
              </div>
            )}
          </div>
        </>
      );
    }
    if (layout === "terminal") {
      return (
        <span className="checkout-terminal-index">
          <span className="hidden md:inline">01 </span>// {messages.summary.heading}
        </span>
      );
    }
    if (!twoColumns) return null;
    return (
      <>
        {showBanner && splitActive && renderBanner()}
        <CardHeader className="hidden min-w-0 flex-wrap items-center justify-between gap-2 md:flex md:px-0">
          <CardTitle className="min-w-0">
            <h2 className="text-xs font-semibold tracking-wider text-muted-foreground">
              {messages.summary.heading}
            </h2>
          </CardTitle>
        </CardHeader>
      </>
    );
  }

  function renderSummaryBlock(block: CheckoutSummaryBlock, index: number): ReactNode {
    if (!order) return null;
    const dividerClass = index > 0
      ? "border-t border-border/60 pt-2.5 md:border-border/70 md:pt-3"
      : undefined;

    switch (block) {
      case "notice": {
        const NoticeIcon = NOTICE_ICONS[display.notice_tone];
        return (
          <div
            key="notice"
            className={cn("checkout-custom-notice", dividerClass && "checkout-custom-notice-spaced")}
            data-checkout-custom-notice
            data-notice-tone={display.notice_tone}
            {...studioTargetProps("notice")}
          >
            <NoticeIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0 wrap-anywhere">{display.notice}</p>
          </div>
        );
      }
      case "order_meta":
        return (
          <dl
            key="order_meta"
            className={cn(
              "checkout-receipt-list flex min-w-0 flex-col gap-2 text-[0.8125rem]",
              twoColumns && "md:gap-4 md:text-sm",
              dividerClass,
            )}
            {...studioTargetProps("order_meta")}
          >
            {hasOrderProduct && (
              <div
                className={cn(
                  "checkout-receipt-row flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1",
                  twoColumns && "md:flex-col md:items-stretch md:gap-1",
                )}
              >
                <dt className={cn("shrink-0 text-xs text-muted-foreground", twoColumns && "md:sr-only")}>
                  {messages.summary.product}
                </dt>
                <dd
                  className={cn(
                    "min-w-0 max-w-full text-left font-medium text-foreground wrap-anywhere",
                    twoColumns && "md:text-[1.25rem] md:font-semibold md:leading-snug md:tracking-[-0.02em]",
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
                  twoColumns && "md:flex-col md:items-stretch",
                )}
              >
                <dt className="shrink-0 text-xs text-muted-foreground">
                  {messages.summary.merchantOrderNo}
                </dt>
                <dd className={cn("checkout-receipt-value flex min-w-0 max-w-full", twoColumns && "md:justify-start")}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="group checkout-copy-trigger inline-flex items-start gap-1 h-auto min-h-0 min-w-0 max-w-full border-0 bg-transparent! p-0 text-left text-[length:inherit] leading-[inherit] font-medium break-all whitespace-normal tabular-nums hover:bg-transparent!"
                    data-merchant-order-no
                    aria-label={messages.copyOrderNoAria(order.merchant_order_no)}
                    title={messages.copyOrderNoTitle}
                    onClick={() => void copyField("orderNo")}
                  >
                    <span className="min-w-0 font-mono text-balance">{order.merchant_order_no}</span>
                    {copyIcon(copiedField === "orderNo", "mt-[0.2em] size-3")}
                  </Button>
                </dd>
              </div>
            )}
          </dl>
        );
      case "breakdown":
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
      case "highlights":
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
      case "trust_badges":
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
      case "faq":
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
  }

  return (
    <div
      className="checkout-page checkout-stage grid min-h-svh grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto_1fr]"
      data-checkout-page
      onClickCapture={interactive ? activateTarget : undefined}
      onDoubleClickCapture={interactive ? activateTarget : undefined}
      onKeyDown={interactive ? activateTarget : undefined}
      data-payment-paused={paymentPaused || undefined}
      data-desktop-layout={layout}
      data-split-reverse={fullBleedSplit && display.split_reverse ? "true" : undefined}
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
      data-has-showcase-cover={layout === "showcase" && bannerUrl ? "true" : undefined}
      data-split-active={splitActive || undefined}
      data-showcase-active={showcaseActive || undefined}
      data-has-two-columns={twoColumns || undefined}
      data-narrow-two-column={(twoColumns && !showProductName) || undefined}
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
          {showTopbarBrand && renderBrand("topbar")}
          {(statusLocation === "topbar" || showLocaleToggle || showThemeToggle) && (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {statusLocation === "topbar" && renderStatusBadge("flex shrink-0 items-center")}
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
          "mx-auto flex min-w-0 w-full flex-col gap-3 px-5 py-6 md:px-4 md:py-5 max-w-[27.5rem]",
          desktopWidth(),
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
              variant={state.message === "online" ? "default" : "warning"}
              className={cn(
                "checkout-notice-banner",
                state.message === "online" &&
                  "bg-muted/80 text-foreground *:data-[slot=alert-description]:text-foreground",
              )}
            >
              {state.message === "online" ? (
                <Info aria-hidden="true" />
              ) : (
                <AlertCircle aria-hidden="true" />
              )}
              <AlertDescription>{status.message}</AlertDescription>
            </Alert>
          )}
        </div>
        <Card
          className={cn(
            "checkout-card relative shrink-0 rounded-none bg-transparent ring-0 md:overflow-hidden md:rounded-2xl md:bg-card md:ring-1 md:ring-foreground/10",
            order
              ? cn(
                  "gap-3 py-0 [--card-spacing:0px] md:gap-3.5 md:py-(--card-spacing) md:[--card-spacing:--spacing(6)]",
                  !twoColumns && (cardBanner || hasChrome) && "md:pt-0",
                  twoColumns &&
                    "md:grid md:grid-cols-[minmax(0,43%)_auto_minmax(0,57%)] md:grid-rows-[auto_1fr_auto] md:gap-0 md:py-0 md:[--card-spacing:--spacing(4)]",
                  isTerminalOrder &&
                    cn(
                      "gap-3.5",
                      twoColumns ? "md:min-h-[20rem] lg:min-h-[21rem]" : "md:gap-4",
                    ),
                )
              : "gap-5 py-3 md:gap-5 md:py-9",
          )}
          data-checkout-layout
          data-has-order={!!order}
          data-terminal-order={isTerminalOrder || undefined}
          data-two-column={twoColumns || undefined}
          data-has-banner={cardBanner ? "true" : undefined}
          data-has-chrome={hasChrome ? "true" : undefined}
        >
          {cardBanner && renderBanner()}
          {renderCardChrome()}
          <div
            className={cn(
              "flex min-w-0 flex-col",
              isTerminalOrder ? "gap-2.5 md:gap-3" : "gap-3",
              order &&
                twoColumns &&
                (hasFooterActions
                  ? "md:col-start-3 md:row-start-1 md:row-span-2 md:gap-3.5 md:pt-7 md:pb-4 lg:pt-8 lg:pb-5"
                  : "md:col-start-3 md:row-start-1 md:row-span-3 md:gap-3.5 md:py-7 lg:py-8"),
              order && !canPay && twoColumns && "md:justify-center",
            )}
            data-checkout-payment
          >
            {showcaseActive && showBrand && (
              <div className="flex min-w-0 justify-center md:hidden">{renderBrand("topbar")}</div>
            )}
            {hasChrome && twoColumns && (
              <span className="checkout-terminal-index">
                <span className="hidden md:inline">02 </span>// {messages.summary.paymentHeading}
              </span>
            )}
            {paymentBlocks(display.payment_blocks, twoColumns, {
              header: renderPayHeader(),
              amount: renderAmountBlock(),
              guide: renderConfirmedGuide(),
              qr: renderQrBlock(),
              instructions: canPay && !qrFailed && display.show_payment_instructions && (
                <p
                  className="mx-auto max-w-full text-center text-[0.8125rem] leading-relaxed text-balance text-muted-foreground md:max-w-[24rem]"
                  data-checkout-payment-instructions
                  {...studioTargetProps("instructions")}
                >
                  <span className="checkout-instructions-touch">
                    {canLaunchAlipay
                      ? messages.instructions.mobileLaunch(formattedAmount)
                      : messages.instructions.mobileScan(formattedAmount)}
                  </span>
                  <span className="checkout-instructions-desktop">
                    {messages.instructions.desktop(formattedAmount)}
                  </span>
                  {customPaymentInstructions && <span className="block">{customPaymentInstructions}</span>}
                </p>
              ),
              actions: actionsInline ? renderActions() : null,
            })}
          </div>
          {hasFooterActions && renderActions()}
          {terminalNoteText && (
            <div
              className={cn(
                "-mt-1 px-(--card-spacing) text-center text-xs leading-relaxed text-muted-foreground",
                twoColumns
                  ? "checkout-summary-note md:col-start-1 md:row-start-2 md:row-span-2 md:mt-0 md:flex md:flex-col md:justify-end md:px-6 md:pt-0 md:pb-6 md:text-left md:text-[0.8125rem] lg:px-8 lg:pb-8"
                  : "md:mt-0",
              )}
              data-checkout-terminal-note
            >
              <div className={cn(twoColumns && "md:border-t md:border-border/70 md:pt-4")}>
                <p
                  className={cn(
                    "mx-auto max-w-[22rem] text-balance",
                    twoColumns && "md:mx-0 md:max-w-none md:text-pretty",
                  )}
                >
                  {terminalNoteText}
                </p>
              </div>
            </div>
          )}
          {order && hasSummaryBody && (
            <>
              {twoColumns && (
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
                  twoColumns
                    ? cn(
                        "md:col-start-1 md:row-start-1 md:mt-0 md:flex md:gap-5 md:rounded-none",
                        terminalNoteText
                          ? "md:px-6 md:pt-7 md:pb-4 lg:px-8 lg:pt-8"
                          : "md:row-span-3 md:px-6 md:py-7 lg:p-8",
                      )
                    : "md:mx-(--card-spacing) md:mt-1 md:rounded-xl md:bg-muted/70 md:px-4 md:py-3.5",
                )}
                data-checkout-summary
              >
                {renderSummaryHeader()}
                <CardContent
                  className={cn(
                    "flex min-w-0 flex-1 flex-col gap-3 md:px-0",
                    twoColumns && "md:gap-4",
                  )}
                >
                  {summaryBlocks.map(renderSummaryBlock)}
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
              : status.heading}
        </p>
      </main>
      <p
        role="status"
        data-qr-toast={Boolean(toast) || undefined}
        data-qr-toast-live
        className={
          toast
            ? "checkout-qr-toast rounded-full border border-border bg-popover px-3.5 py-2 text-center text-xs font-medium text-popover-foreground shadow-lg"
            : "sr-only"
        }
      >
        {toast}
      </p>
    </div>
  );
}
