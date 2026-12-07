import {
  AlertCircleIcon,
  BanIcon,
  CheckCircle2Icon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  InfoIcon,
  LanguagesIcon,
  MoonIcon,
  RefreshCwIcon,
  SunIcon,
  WalletCardsIcon,
} from "lucide-react";
import { cn } from "cn";
import type { SitePolicy } from "@/api/client";
import { QrCode } from "@/components/qr-code";
import { checkoutLogoDataUrl } from "@/lib/logo-png";
import {
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_CHECKOUT_HELP_LABEL,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  formatCheckoutTemplate,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import {
  getCheckoutMessages,
  type ResolvedCheckoutLocale,
} from "../../../../src/shared/checkout-i18n";

export type PreviewCheckoutState = "UNPAID" | "CONFIRMED" | "EXPIRED" | "DISPUTED" | "CLOSED";
export type PreviewViewport = "desktop" | "mobile";
export type PreviewTheme = "light" | "dark";

export function normalizeSiteDisplay(
  raw: SitePolicy["display"],
): SiteCheckoutDisplay {
  return {
    ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
    ...raw,
    checkout_name: raw.checkout_name ?? "PerPay",
    checkout_help_url: raw.checkout_help_url ?? null,
    checkout_show_product_name: raw.checkout_show_product_name !== false,
  };
}

const SAMPLE_AMOUNT = "¥29.01";
const SAMPLE_ORIGINAL = "¥29.00";
const SAMPLE_OFFSET = "+¥0.01";
const SAMPLE_QR = "PerPay checkout live preview - not a real payment code";

/**
 * Isolated-theme, high-fidelity preview of the buyer checkout mirroring all 3 desktop layouts
 * (`split` / `card` / `compact`), mobile viewport, all 7 WCAG-AA brand accents, custom PNG logo,
 * localized UI strings, visibility toggles, and live `{amount}` / `{offset}` template interpolation.
 */
export function CheckoutLivePreview({
  display,
  viewport,
  theme,
  state,
  localeOverride,
}: {
  display: SiteCheckoutDisplay;
  viewport: PreviewViewport;
  theme: PreviewTheme;
  state: PreviewCheckoutState;
  localeOverride?: ResolvedCheckoutLocale;
}) {
  const layout =
    viewport === "mobile"
      ? "compact"
      : (display.checkout_desktop_layout ?? DEFAULT_CHECKOUT_DESKTOP_LAYOUT);
  const accent = display.checkout_brand_accent ?? DEFAULT_CHECKOUT_BRAND_ACCENT;
  const resolvedLocale: ResolvedCheckoutLocale =
    localeOverride ??
    (display.checkout_locale === "auto" ? "zh-CN" : display.checkout_locale);
  const msg = getCheckoutMessages(resolvedLocale);
  const logoSrc = checkoutLogoDataUrl(display.checkout_logo_png_base64);

  const brandName = display.checkout_name.trim() || "PerPay";
  const helpLabel = display.checkout_help_label?.trim() || DEFAULT_CHECKOUT_HELP_LABEL;
  const productName =
    resolvedLocale === "en"
      ? "Minimal Icon Pack · Commercial"
      : resolvedLocale === "zh-TW"
        ? "簡約圖示素材包 · 商用授權"
        : "简约图标素材包 · 商用授权";
  const orderNo = "ORD-20261015-042";

  const paymentInstructions = display.checkout_payment_instructions?.trim()
    ? formatCheckoutTemplate(display.checkout_payment_instructions.trim(), {
        amount: SAMPLE_AMOUNT,
        offset: SAMPLE_OFFSET,
      })
    : resolvedLocale === "en"
      ? `Scan with Alipay and pay exactly ${SAMPLE_AMOUNT}. Do not alter the amount.`
      : resolvedLocale === "zh-TW"
        ? `打開支付寶「掃一掃」，嚴格按 ${SAMPLE_AMOUNT} 付款，切勿修改金額。`
        : `打开支付宝「扫一扫」，严格按 ${SAMPLE_AMOUNT} 付款，切勿修改金额。`;

  const adjustmentHint = display.checkout_adjustment_hint?.trim()
    ? formatCheckoutTemplate(display.checkout_adjustment_hint.trim(), {
        amount: SAMPLE_AMOUNT,
        offset: SAMPLE_OFFSET,
      })
    : resolvedLocale === "en"
      ? `Original ${SAMPLE_ORIGINAL} (${SAMPLE_OFFSET} added for auto-matching)`
      : resolvedLocale === "zh-TW"
        ? `原價 ${SAMPLE_ORIGINAL}，已自動微調 ${SAMPLE_OFFSET} 用於精準核銷`
        : `原价 ${SAMPLE_ORIGINAL}，已自动微调 ${SAMPLE_OFFSET} 用于精准核销`;

  const stateMeta = {
    UNPAID: {
      badge: msg.states.UNPAID.badge,
      heading: msg.states.UNPAID.heading,
      detail: msg.states.UNPAID.detail,
      icon: ClockIcon,
      toneCls: "bg-secondary text-secondary-foreground",
    },
    CONFIRMED: {
      badge: msg.states.CONFIRMED.badge,
      heading: msg.states.CONFIRMED.heading,
      detail: display.checkout_confirmed_detail?.trim() || msg.states.CONFIRMED.detail,
      icon: CheckCircle2Icon,
      toneCls: "bg-success text-success-foreground",
    },
    EXPIRED: {
      badge: msg.states.EXPIRED.badge,
      heading: msg.states.EXPIRED.heading,
      detail: display.checkout_show_expired_detail
        ? display.checkout_expired_detail?.trim() || msg.states.EXPIRED.detail
        : null,
      icon: AlertCircleIcon,
      toneCls: "bg-muted text-muted-foreground",
    },
    DISPUTED: {
      badge: msg.states.DISPUTED.badge,
      heading: msg.states.DISPUTED.heading,
      detail: display.checkout_show_disputed_detail
        ? display.checkout_disputed_detail?.trim() || msg.states.DISPUTED.detail
        : null,
      icon: AlertCircleIcon,
      toneCls: "bg-danger text-danger-foreground",
    },
    CLOSED: {
      badge: msg.states.CLOSED.badge,
      heading: msg.states.CLOSED.heading,
      detail: display.checkout_show_closed_detail
        ? display.checkout_closed_detail?.trim() || msg.states.CLOSED.detail
        : null,
      icon: BanIcon,
      toneCls: "bg-muted text-muted-foreground",
    },
  }[state];

  const StateIcon = stateMeta.icon;

  const headerBar = (
    <div className="flex items-center justify-between gap-2 pb-3">
      {display.checkout_show_brand ? (
        <div className="flex min-w-0 items-center gap-2">
          {logoSrc ? (
            <img
              src={logoSrc}
              alt=""
              className="size-6 shrink-0 rounded-md border border-border bg-card object-contain"
            />
          ) : (
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <WalletCardsIcon className="size-3.5" aria-hidden="true" />
            </span>
          )}
          <span className="truncate text-xs font-semibold tracking-tight text-foreground">
            {brandName}
          </span>
        </div>
      ) : (
        <span />
      )}
      <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
        {display.checkout_show_locale_toggle && (
          <span className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[10px]">
            <LanguagesIcon className="size-3" aria-hidden="true" />
            {resolvedLocale === "en" ? "EN" : resolvedLocale === "zh-TW" ? "繁" : "简"}
          </span>
        )}
        {display.checkout_show_theme_toggle && (
          <span className="inline-flex size-5 items-center justify-center rounded-md border border-border">
            {theme === "dark" ? (
              <MoonIcon className="size-3" aria-hidden="true" />
            ) : (
              <SunIcon className="size-3" aria-hidden="true" />
            )}
          </span>
        )}
      </div>
    </div>
  );

  const summaryPane = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium",
            stateMeta.toneCls,
          )}
        >
          <StateIcon className="size-2.5" aria-hidden="true" />
          {stateMeta.badge}
        </span>
        {state === "UNPAID" && display.checkout_show_countdown && (
          <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
            14:28
          </span>
        )}
      </div>

      <div className="flex flex-col gap-0.5">
        <span className="text-[10px] text-muted-foreground">
          {resolvedLocale === "en"
            ? "Amount due"
            : resolvedLocale === "zh-TW"
              ? "應付金額"
              : "应付金额"}
        </span>
        <div className="flex items-center gap-1.5">
          <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
            {SAMPLE_AMOUNT}
          </span>
          {state === "UNPAID" && (
            <span className="inline-flex size-5 items-center justify-center rounded border border-border text-muted-foreground">
              <CopyIcon className="size-2.5" aria-hidden="true" />
            </span>
          )}
        </div>
        {display.checkout_show_amount_adjustment && (
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            {adjustmentHint}
          </p>
        )}
      </div>

      {(display.checkout_show_product_name || display.checkout_show_merchant_order_no) && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2.5 text-[11px]">
          {display.checkout_show_product_name && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {resolvedLocale === "en" ? "Item" : "商品"}
              </span>
              <span className="truncate font-medium text-foreground">{productName}</span>
            </div>
          )}
          {display.checkout_show_merchant_order_no && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">
                {resolvedLocale === "en" ? "Order" : resolvedLocale === "zh-TW" ? "單號" : "单号"}
              </span>
              <span className="truncate font-mono text-[10px] text-foreground tabular-nums">
                {orderNo}
              </span>
            </div>
          )}
        </div>
      )}

      {display.checkout_notice?.trim() && (
        <div className="flex items-start gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 py-2 text-[10px] leading-relaxed text-foreground">
          <InfoIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="wrap-anywhere">{display.checkout_notice.trim()}</span>
        </div>
      )}
    </div>
  );

  const actionPane =
    state === "UNPAID" ? (
      <div className="flex flex-col items-center gap-2.5 text-center">
        <div className="rounded-xl border border-border bg-white p-2.5 shadow-xs">
          <QrCode value={SAMPLE_QR} className="size-28" label="收款码预览" />
        </div>
        {display.checkout_show_payment_instructions && (
          <p className="max-w-56 text-[10px] leading-relaxed text-muted-foreground">
            {paymentInstructions}
          </p>
        )}
        <div className="flex w-full flex-col gap-1.5 pt-0.5">
          {display.checkout_show_alipay_launch && viewport === "mobile" && (
            <div className="flex h-7 w-full items-center justify-center rounded-lg bg-primary text-[11px] font-medium text-primary-foreground">
              {resolvedLocale === "en"
                ? "Open Alipay"
                : resolvedLocale === "zh-TW"
                  ? "打開支付寶付款"
                  : "打开支付宝付款"}
            </div>
          )}
          <div className="flex w-full items-center gap-1.5">
            <div
              className={cn(
                "flex h-7 flex-1 items-center justify-center gap-1 rounded-lg px-2 text-[10px] font-medium",
                display.checkout_show_alipay_launch && viewport === "mobile"
                  ? "border border-border bg-background text-foreground"
                  : "bg-primary text-primary-foreground",
              )}
            >
              <RefreshCwIcon className="size-2.5" aria-hidden="true" />
              {resolvedLocale === "en"
                ? "Check status"
                : resolvedLocale === "zh-TW"
                  ? "我已付款，重新整理"
                  : "我已付款，刷新"}
            </div>
            <div className="flex h-7 items-center justify-center gap-1 rounded-lg border border-border bg-background px-2 text-[10px] text-foreground">
              <DownloadIcon className="size-2.5" aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    ) : (
      <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
        <span
          className={cn(
            "inline-flex size-9 items-center justify-center rounded-full",
            stateMeta.toneCls,
          )}
        >
          <StateIcon className="size-4.5" aria-hidden="true" />
        </span>
        <div className="text-xs font-semibold text-foreground">{stateMeta.heading}</div>
        {stateMeta.detail && (
          <p className="max-w-56 text-[10px] leading-relaxed text-muted-foreground wrap-anywhere">
            {stateMeta.detail}
          </p>
        )}
        {state === "CONFIRMED" && display.checkout_auto_return_seconds && (
          <span className="mt-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-foreground tabular-nums">
            {resolvedLocale === "en"
              ? `Redirecting in ${display.checkout_auto_return_seconds}s…`
              : resolvedLocale === "zh-TW"
                ? `${display.checkout_auto_return_seconds} 秒後自動返回商家…`
                : `${display.checkout_auto_return_seconds} 秒后自动返回商家…`}
          </span>
        )}
      </div>
    );

  return (
    <div
      data-preview-theme={theme}
      data-preview-accent={accent}
      aria-label="收银台实时效果预览"
      className={cn(
        "checkout-preview-frame mx-auto overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-sm transition-[width,max-width,background-color,border-color] duration-200 select-none",
        viewport === "mobile" ? "w-[280px]" : "w-full min-w-[440px] max-w-[540px]",
      )}
    >
      {/* Minimal browser chrome bar (solid opaque bg-muted avoids radial-gradient bleed) */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted px-3 py-1.5">
        <div className="flex items-center gap-1" aria-hidden="true">
          <span className="size-2 rounded-full bg-muted-foreground/30" />
          <span className="size-2 rounded-full bg-muted-foreground/30" />
          <span className="size-2 rounded-full bg-muted-foreground/30" />
        </div>
        <span className="truncate font-mono text-[10px] text-muted-foreground">
          /checkout/pct1_preview…
        </span>
        <span className="w-6" aria-hidden="true" />
      </div>

      {/* Stage body mirroring split / card / compact */}
      <div
        className={cn(
          "min-h-[320px] transition-colors",
          layout === "split"
            ? "grid grid-cols-12 bg-background"
            : "flex flex-col items-center justify-center bg-(--preview-canvas) p-4",
        )}
      >
        {layout === "split" ? (
          <>
            <div className="col-span-6 flex flex-col justify-between border-r border-border bg-(--preview-split-left) p-4">
              <div>
                {headerBar}
                {summaryPane}
              </div>
              {display.checkout_help_url?.trim() && (
                <div className="pt-4 text-[10px] text-muted-foreground underline underline-offset-2">
                  {helpLabel}
                </div>
              )}
            </div>
            <div className="col-span-6 flex flex-col items-center justify-center bg-(--preview-split-right) p-4">
              {actionPane}
            </div>
          </>
        ) : layout === "card" ? (
          <div className="w-full max-w-[460px]">
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              <div className="border-b border-border px-4 pt-3">{headerBar}</div>
              <div className="grid grid-cols-12">
                <div className="col-span-6 border-r border-border bg-(--preview-pane) p-4">
                  {summaryPane}
                </div>
                <div className="col-span-6 flex items-center justify-center p-4">
                  {actionPane}
                </div>
              </div>
            </div>
            {display.checkout_help_url?.trim() && (
              <div className="mt-2 text-right text-[10px] text-muted-foreground underline underline-offset-2">
                {helpLabel}
              </div>
            )}
          </div>
        ) : (
          <div className="w-full max-w-[260px]">
            <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
              {headerBar}
              <div className="flex flex-col gap-3">
                {summaryPane}
                <div className="border-t border-border pt-3">{actionPane}</div>
              </div>
            </div>
            {display.checkout_help_url?.trim() && (
              <div className="mt-2 text-right text-[10px] text-muted-foreground underline underline-offset-2">
                {helpLabel}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
