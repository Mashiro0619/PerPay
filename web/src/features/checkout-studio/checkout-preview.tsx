import {
  AlertCircleIcon,
  ArrowLeftIcon,
  BanIcon,
  CheckCircle2Icon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  InfoIcon,
  LanguagesIcon,
  MaximizeIcon,
  MoonIcon,
  RefreshCwIcon,
  SunIcon,
  WalletCardsIcon,
} from "lucide-react";
import { cn } from "cn";
import type { SitePolicy } from "@/api/client";
import { AlipayLogo } from "@/checkout/AlipayLogo";
import { LogoPngCanvas } from "@/components/logo-png-canvas";
import { QrCode } from "@/components/qr-code";
import { parseCheckoutLogoPngStructure } from "../../../../src/shared/checkout-logo";
import {
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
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
const SAMPLE_OFFSET = "¥0.01";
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
  const logoBase64 =
    display.checkout_logo_png_base64 &&
    parseCheckoutLogoPngStructure(display.checkout_logo_png_base64)
      ? display.checkout_logo_png_base64
      : null;

  const brandName = display.checkout_name.trim() || "PerPay";
  const helpLabel = display.checkout_help_label?.trim() || msg.helpDefaultLabel;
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
    : viewport === "mobile"
      ? display.checkout_show_alipay_launch
        ? msg.instructions.mobileLaunch(SAMPLE_AMOUNT)
        : msg.instructions.mobileScan(SAMPLE_AMOUNT)
      : msg.instructions.desktop(SAMPLE_AMOUNT);

  const hasCustomAdjustmentHint = Boolean(display.checkout_adjustment_hint?.trim());
  const adjustmentBadge = hasCustomAdjustmentHint
    ? formatCheckoutTemplate(display.checkout_adjustment_hint!.trim(), {
        amount: SAMPLE_AMOUNT,
        offset: SAMPLE_OFFSET,
      })
    : msg.summary.adjustmentBadge(SAMPLE_OFFSET);

  const stateMeta = {
    UNPAID: {
      badge: msg.states.UNPAID.badge,
      heading: msg.states.UNPAID.heading,
      detail: msg.states.UNPAID.detail,
      icon: null,
      iconCls: "",
      badgeCls: "bg-secondary text-secondary-foreground",
    },
    CONFIRMED: {
      badge: msg.states.CONFIRMED.badge,
      heading: msg.states.CONFIRMED.heading,
      detail: display.checkout_confirmed_detail?.trim() || msg.states.CONFIRMED.detail,
      icon: CheckCircle2Icon,
      iconCls: "bg-success text-success-foreground",
      badgeCls: "bg-success text-success-foreground",
    },
    EXPIRED: {
      badge: msg.states.EXPIRED.badge,
      heading: msg.states.EXPIRED.heading,
      detail: display.checkout_show_expired_detail
        ? display.checkout_expired_detail?.trim() || msg.states.EXPIRED.detail
        : null,
      icon: ClockIcon,
      iconCls: "bg-warning text-warning-foreground",
      badgeCls: "bg-secondary text-secondary-foreground",
    },
    DISPUTED: {
      badge: msg.states.DISPUTED.badge,
      heading: msg.states.DISPUTED.heading,
      detail: display.checkout_show_disputed_detail
        ? display.checkout_disputed_detail?.trim() || msg.states.DISPUTED.detail
        : null,
      icon: AlertCircleIcon,
      iconCls: "bg-danger text-danger-foreground",
      badgeCls: "bg-danger text-danger-foreground",
    },
    CLOSED: {
      badge: msg.states.CLOSED.badge,
      heading: msg.states.CLOSED.heading,
      detail: display.checkout_show_closed_detail
        ? display.checkout_closed_detail?.trim() || msg.states.CLOSED.detail
        : null,
      icon: BanIcon,
      iconCls: "bg-muted text-muted-foreground",
      badgeCls: "bg-secondary text-secondary-foreground",
    },
  }[state];

  const StateIcon = stateMeta.icon;
  const hasHeader =
    display.checkout_show_brand ||
    display.checkout_show_locale_toggle ||
    display.checkout_show_theme_toggle;
  const hasSummary =
    display.checkout_show_product_name ||
    display.checkout_show_merchant_order_no ||
    (state === "UNPAID" && display.checkout_show_amount_adjustment) ||
    Boolean(display.checkout_notice?.trim());
  const effectiveLayout = hasSummary ? layout : "compact";

  const headerBar = hasHeader ? (
    <div className="flex items-center justify-between gap-2 pb-3">
      {display.checkout_show_brand ? (
        <div className="flex min-w-0 items-center gap-2">
          {logoBase64 ? (
            <LogoPngCanvas
              base64={logoBase64}
              alt=""
              fit="cover"
              className="size-6 shrink-0 rounded-md border border-border bg-card"
            />
          ) : (
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-muted text-foreground">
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
          <span className="inline-flex size-5 items-center justify-center rounded-md border border-border bg-card">
            <LanguagesIcon className="size-3" aria-hidden="true" />
          </span>
        )}
        {display.checkout_show_theme_toggle && (
          <span className="inline-flex size-5 items-center justify-center rounded-md border border-border bg-card">
            {theme === "dark" ? (
              <MoonIcon className="size-3" aria-hidden="true" />
            ) : (
              <SunIcon className="size-3" aria-hidden="true" />
            )}
          </span>
        )}
      </div>
    </div>
  ) : null;

  const summaryPane = (
    <div className="flex flex-col gap-2.5">
      <div className="text-[10px] font-semibold tracking-wider text-muted-foreground">
        {msg.summary.heading}
      </div>

      {(display.checkout_show_product_name || display.checkout_show_merchant_order_no) && (
        <div className="flex flex-col gap-1.5 text-[11px]">
          {display.checkout_show_product_name && (
            <div className="flex flex-col gap-0.5">
              <span className="text-[10px] text-muted-foreground">{msg.summary.product}</span>
              <span className="truncate font-medium text-foreground">{productName}</span>
            </div>
          )}
          {display.checkout_show_merchant_order_no && (
            <div className="flex flex-col gap-0.5">
              <span className="text-[10px] text-muted-foreground">
                {msg.summary.merchantOrderNo}
              </span>
              <span className="truncate font-mono text-[10px] text-foreground tabular-nums">
                {orderNo}
              </span>
            </div>
          )}
        </div>
      )}

      {state === "UNPAID" && display.checkout_show_amount_adjustment && (
        <div className="flex flex-col gap-1 border-t border-border pt-2 text-[10px] tabular-nums">
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span>{msg.summary.originalAmount}</span>
            <span className="text-foreground">{SAMPLE_ORIGINAL}</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span>{msg.summary.adjustment}</span>
            <span className="text-foreground">+{SAMPLE_OFFSET}</span>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-dashed border-border pt-1 font-semibold text-foreground">
            <span>{msg.summary.actualPayable}</span>
            <span>{SAMPLE_AMOUNT}</span>
          </div>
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

  const paymentHeader = (
    <div className="flex flex-wrap items-center justify-center gap-1.5">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
        {state === "UNPAID" ? (
          <AlipayLogo className="size-4 md:size-4" />
        ) : StateIcon ? (
          <span
            className={cn(
              "inline-flex size-4.5 items-center justify-center rounded-md",
              stateMeta.iconCls,
            )}
          >
            <StateIcon className="size-3" aria-hidden="true" />
          </span>
        ) : null}
        {stateMeta.heading}
      </span>
      {(state !== "UNPAID" || display.checkout_show_countdown) && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
            stateMeta.badgeCls,
          )}
        >
          {state === "UNPAID" ? `${msg.countdownPrefix}14:28` : stateMeta.badge}
        </span>
      )}
    </div>
  );

  const amountHero = (
    <div className="flex flex-col items-center gap-1">
      <div className="flex items-center justify-center gap-1">
        {state === "UNPAID" && <span aria-hidden="true" className="size-3 shrink-0" />}
        <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
          {SAMPLE_AMOUNT}
        </span>
        {state === "UNPAID" && (
          <CopyIcon className="size-3 text-muted-foreground" aria-hidden="true" />
        )}
      </div>
      {state === "UNPAID" && display.checkout_show_amount_adjustment && (
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[10px] leading-snug tabular-nums",
            hasCustomAdjustmentHint
              ? "bg-warning text-warning-foreground"
              : "bg-secondary text-secondary-foreground",
          )}
        >
          {adjustmentBadge}
        </span>
      )}
    </div>
  );

  const terminalActionLabel =
    state === "DISPUTED"
      ? msg.actions.queryDisputed
      : state === "CLOSED"
        ? msg.actions.queryClosed
        : state === "EXPIRED"
          ? msg.actions.queryTerminal
          : null;

  const actionPane =
    state === "UNPAID" ? (
      <div className="flex w-full flex-col items-center gap-2 text-center">
        {paymentHeader}
        {amountHero}
        <div className="rounded-xl border border-border bg-white p-2 shadow-xs">
          <QrCode value={SAMPLE_QR} className="size-24" label="收款码预览" />
        </div>
        <div className="flex items-center justify-center gap-2 text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <DownloadIcon className="size-2.5" aria-hidden="true" />
            {msg.qr.save}
          </span>
          <span className="inline-flex items-center gap-1">
            <MaximizeIcon className="size-2.5" aria-hidden="true" />
            {msg.qr.zoom}
          </span>
        </div>
        {display.checkout_show_payment_instructions && (
          <p className="max-w-56 text-[10px] leading-relaxed text-muted-foreground">
            {paymentInstructions}
          </p>
        )}
        <div className="flex w-full flex-col gap-1.5 pt-0.5">
          {display.checkout_show_alipay_launch && viewport === "mobile" && (
            <div className="flex h-7 w-full items-center justify-center gap-1 rounded-lg bg-primary text-[11px] font-medium text-primary-foreground">
              <ExternalLinkIcon className="size-2.5" aria-hidden="true" />
              {msg.actions.openAlipay}
            </div>
          )}
          <div
            className={cn(
              "flex h-7 w-full items-center justify-center gap-1 rounded-lg px-2 text-[10px] font-medium",
              display.checkout_show_alipay_launch && viewport === "mobile"
                ? "border border-border bg-secondary text-secondary-foreground"
                : "bg-primary text-primary-foreground",
            )}
          >
            <RefreshCwIcon className="size-2.5" aria-hidden="true" />
            {msg.actions.queryOpen}
          </div>
        </div>
      </div>
    ) : (
      <div className="flex w-full flex-col items-center justify-center gap-2 py-4 text-center">
        {paymentHeader}
        {amountHero}
        {stateMeta.detail && (
          <p className="max-w-56 text-[10px] leading-relaxed text-muted-foreground wrap-anywhere">
            {stateMeta.detail}
          </p>
        )}
        {terminalActionLabel && (
          <div className="mt-1 flex h-7 w-full max-w-44 items-center justify-center gap-1 rounded-lg border border-border bg-secondary px-2 text-[10px] font-medium text-secondary-foreground">
            <RefreshCwIcon className="size-2.5" aria-hidden="true" />
            {terminalActionLabel}
          </div>
        )}
        {state === "CONFIRMED" && (
          <div className="mt-1 flex w-full max-w-44 flex-col items-center gap-1">
            <div className="flex h-7 w-full items-center justify-center gap-1 rounded-lg bg-primary px-2 text-[10px] font-medium text-primary-foreground tabular-nums">
              <ArrowLeftIcon className="size-2.5" aria-hidden="true" />
              {display.checkout_auto_return_seconds
                ? msg.actions.returnMerchantCountdown(display.checkout_auto_return_seconds)
                : msg.actions.returnMerchant}
            </div>
            {display.checkout_auto_return_seconds && (
              <span className="text-[10px] text-muted-foreground">{msg.actions.stayOnPage}</span>
            )}
          </div>
        )}
      </div>
    );

  return (
    <div
      data-preview-theme={theme}
      data-preview-accent={accent}
      aria-label="收银台实时效果预览"
      className={cn(
        "checkout-preview-frame mx-auto w-full overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-sm transition-[max-width] duration-(--motion-base) ease-(--motion-ease-move) select-none",
        viewport === "mobile" ? "max-w-[290px]" : "max-w-[540px]",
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
          "relative min-h-[320px]",
          effectiveLayout === "split"
            ? "flex flex-col bg-background"
            : "flex flex-col items-center justify-center bg-(--preview-canvas) p-4",
        )}
      >
        {effectiveLayout === "split" ? (
          <>
            {hasHeader && (
              <div className="relative z-10 flex items-center justify-between gap-2 px-4 pt-3 pb-0">
                <div className="w-full">{headerBar}</div>
              </div>
            )}
            <div className="grid flex-1 grid-cols-12">
              <div className="col-span-6 flex flex-col justify-between border-r border-border bg-(--preview-split-left) p-4">
                {summaryPane}
              </div>
              <div className="col-span-6 flex flex-col items-center justify-between bg-(--preview-split-right) p-4">
                <div className="flex w-full flex-1 items-center justify-center">{actionPane}</div>
                {display.checkout_help_url?.trim() && (
                  <div className="self-end pt-3 text-[10px] text-muted-foreground underline underline-offset-2">
                    {helpLabel}
                  </div>
                )}
              </div>
            </div>
          </>
        ) : effectiveLayout === "card" ? (
          <div className="w-full max-w-[460px]">
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              {hasHeader && <div className="border-b border-border px-4 pt-3">{headerBar}</div>}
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
                {actionPane}
                {hasSummary && <div className="border-t border-border pt-3">{summaryPane}</div>}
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
