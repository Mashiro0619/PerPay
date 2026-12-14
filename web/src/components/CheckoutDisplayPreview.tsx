import { useState, type ReactNode } from "react";
import { encode } from "uqr";
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Languages,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Smartphone,
  Sun,
  WalletCards,
} from "lucide-react";
import type { SitePolicy } from "@/api/client";
import { AlipayLogo } from "@/checkout/AlipayLogo";
import { CheckoutLogoCanvas } from "@/components/CheckoutLogoUpload";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  formatCheckoutTemplate,
  isCheckoutBrandAccent,
} from "../../../src/shared/checkout-display";
import {
  getCheckoutMessages,
  isResolvedCheckoutLocale,
} from "../../../src/shared/checkout-i18n";
import { checkoutHelpUrl } from "../../../src/shared/checkout-help";
import { checkoutMoney, checkoutMoneyOffset } from "../../../src/shared/checkout-view";

export type CheckoutPreviewState =
  | "UNPAID"
  | "CONFIRMED"
  | "EXPIRED"
  | "DISPUTED"
  | "CLOSED";

export type CheckoutPreviewViewport = "desktop" | "mobile";
export type CheckoutPreviewTheme = "auto" | "light" | "dark";

export type CheckoutDisplayTarget =
  | "checkout_desktop_layout"
  | "checkout_brand_accent"
  | "checkout_logo_png_base64"
  | "checkout_locale"
  | "checkout_auto_return_seconds"
  | "checkout_name"
  | "checkout_help_url"
  | "checkout_help_label"
  | "checkout_show_brand"
  | "checkout_show_product_name"
  | "checkout_show_merchant_order_no"
  | "checkout_show_countdown"
  | "checkout_show_amount_adjustment"
  | "checkout_show_alipay_launch"
  | "checkout_show_locale_toggle"
  | "checkout_show_theme_toggle"
  | "checkout_payment_instructions"
  | "checkout_adjustment_hint"
  | "checkout_notice"
  | "checkout_confirmed_detail"
  | "checkout_expired_detail"
  | "checkout_disputed_detail"
  | "checkout_closed_detail";

export const CHECKOUT_PREVIEW_STATES: ReadonlyArray<{
  readonly value: CheckoutPreviewState;
  readonly label: string;
}> = [
  { value: "UNPAID", label: "待付款" },
  { value: "CONFIRMED", label: "付款成功" },
  { value: "EXPIRED", label: "已过期" },
  { value: "DISPUTED", label: "待核实" },
  { value: "CLOSED", label: "已关闭" },
];

const PREVIEW_QR = (() => {
  const qr = encode("https://qr.alipay.com/perpay-preview", {
    ecc: "M",
    boostEcc: true,
    border: 3,
  });
  const segments: string[] = [];
  for (let y = 0; y < qr.size; y += 1) {
    const row = qr.data[y];
    if (!row) continue;
    let x = 0;
    while (x < qr.size) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < qr.size && row[x]) x += 1;
      segments.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
    }
  }
  return { size: qr.size, path: segments.join("") };
})();

const SAMPLE_REQUESTED_CENTS = 1900;
const SAMPLE_ORDER_NO = "DEMO_20261124_001";

function PreviewHotspot({
  target,
  matchTargets,
  label,
  activeTarget,
  onSelectTarget,
  tagAlign,
  tagSide,
  className,
  children,
}: {
  target: CheckoutDisplayTarget;
  matchTargets?: readonly CheckoutDisplayTarget[];
  label: string;
  activeTarget?: CheckoutDisplayTarget | null;
  onSelectTarget?: (target: CheckoutDisplayTarget) => void;
  tagAlign?: "start" | "end";
  tagSide?: "top" | "bottom";
  className?: string;
  children: ReactNode;
}) {
  if (!onSelectTarget) {
    return <div className={className}>{children}</div>;
  }
  const active =
    activeTarget === target ||
    Boolean(activeTarget && matchTargets?.includes(activeTarget));
  return (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        "checkout-preview-hotspot h-auto justify-start whitespace-normal p-0 font-normal hover:bg-transparent!",
        className,
      )}
      data-preview-target={target}
      data-active={active || undefined}
      data-tag-align={tagAlign}
      data-tag-side={tagSide}
      aria-pressed={active}
      aria-label={`定位配置：${label}`}
      onClick={() => onSelectTarget(target)}
    >
      <span className="checkout-preview-hotspot-tag" aria-hidden="true">
        {label}
      </span>
      {children}
    </Button>
  );
}

export function CheckoutDisplayPreview({
  display,
  orderPolicy,
  previewState,
  onPreviewStateChange,
  viewport,
  onViewportChange,
  previewTheme: controlledPreviewTheme,
  onPreviewThemeChange,
  activeTarget,
  onSelectTarget,
  compact = false,
  hideToolbar = false,
  fullscreen = false,
}: {
  display: SitePolicy["display"];
  orderPolicy?: Pick<SitePolicy["orders"], "amount_offset_direction" | "amount_offset_maximum_cents">;
  previewState: CheckoutPreviewState;
  onPreviewStateChange: (state: CheckoutPreviewState) => void;
  viewport: CheckoutPreviewViewport;
  onViewportChange: (viewport: CheckoutPreviewViewport) => void;
  previewTheme?: CheckoutPreviewTheme;
  onPreviewThemeChange?: (theme: CheckoutPreviewTheme) => void;
  activeTarget?: CheckoutDisplayTarget | null;
  onSelectTarget?: (target: CheckoutDisplayTarget) => void;
  compact?: boolean;
  hideToolbar?: boolean;
  fullscreen?: boolean;
}) {
  const [internalPreviewTheme, setInternalPreviewTheme] =
    useState<CheckoutPreviewTheme>("auto");
  const previewTheme = controlledPreviewTheme ?? internalPreviewTheme;
  const handlePreviewThemeChange = (next: CheckoutPreviewTheme) => {
    if (onPreviewThemeChange) onPreviewThemeChange(next);
    else setInternalPreviewTheme(next);
  };

  const previewLocale = isResolvedCheckoutLocale(display.checkout_locale)
    ? display.checkout_locale
    : "zh-CN";
  const messages = getCheckoutMessages(previewLocale);
  const name = display.checkout_name.trim() || messages.preview.unnamed;
  const showBrand = display.checkout_show_brand !== false;
  const showProductName = display.checkout_show_product_name !== false;
  const showMerchantOrderNo = display.checkout_show_merchant_order_no !== false;
  const showCountdown = display.checkout_show_countdown !== false;
  const showAmountAdjustment = display.checkout_show_amount_adjustment !== false;
  const showAlipayLaunch = display.checkout_show_alipay_launch !== false;
  const showLocaleToggle = display.checkout_show_locale_toggle === true;
  const showThemeToggle = display.checkout_show_theme_toggle !== false;
  const showPaymentInstructions =
    display.checkout_show_payment_instructions !== false;
  const showExpiredDetail = display.checkout_show_expired_detail !== false;
  const showDisputedDetail = display.checkout_show_disputed_detail !== false;
  const showClosedDetail = display.checkout_show_closed_detail !== false;
  const autoReturnSeconds =
    typeof display.checkout_auto_return_seconds === "number"
      ? display.checkout_auto_return_seconds
      : null;
  const helpUrl = checkoutHelpUrl(display.checkout_help_url ?? null);
  const helpLabel = display.checkout_help_label?.trim() || messages.helpDefaultLabel;

  const isUnpaid = previewState === "UNPAID";
  const isTerminal = !isUnpaid;
  const isMobile = viewport === "mobile";

  const offsetCents = orderPolicy?.amount_offset_maximum_cents === 0
    ? 0
    : orderPolicy?.amount_offset_direction === "DECREASE" ? -1 : 1;
  const sampleRequested = checkoutMoney(SAMPLE_REQUESTED_CENTS);
  const samplePayable = checkoutMoney(SAMPLE_REQUESTED_CENTS + offsetCents);
  const sampleOffset = checkoutMoneyOffset(offsetCents);
  const showAdjustmentDetails = isUnpaid && showAmountAdjustment && offsetCents !== 0;
  const customAdjustmentHint =
    showAdjustmentDetails && display.checkout_adjustment_hint?.trim()
      ? formatCheckoutTemplate(display.checkout_adjustment_hint.trim(), {
          amount: samplePayable,
          offset: sampleOffset,
        })
      : null;

  const customPaymentInstructions = display.checkout_payment_instructions?.trim()
    ? formatCheckoutTemplate(display.checkout_payment_instructions.trim(), {
        amount: samplePayable,
        offset: sampleOffset,
      })
    : null;

  const defaultPaymentInstructions = isMobile
    ? showAlipayLaunch
      ? messages.instructions.mobileLaunch(samplePayable)
      : messages.instructions.mobileScan(samplePayable)
    : messages.instructions.desktop(samplePayable);

  const paymentInstructionsText =
    customPaymentInstructions ?? defaultPaymentInstructions;

  const terminalMeta = {
    CONFIRMED: {
      heading: messages.states.CONFIRMED.heading,
      badge: messages.states.CONFIRMED.badge,
      badgeVariant: "success" as const,
      tone: "success" as const,
      amountLabel: messages.amountLabels.paid,
      amount: samplePayable,
      detail: display.checkout_confirmed_detail?.trim() ?? messages.states.CONFIRMED.detail,
      detailTarget: "checkout_confirmed_detail" as const,
      detailLabel: "付款成功说明",
      returnLabel:
        autoReturnSeconds !== null
          ? messages.actions.returnMerchantCountdown(autoReturnSeconds)
          : messages.actions.returnMerchant,
      showRefresh: false,
    },
    EXPIRED: {
      heading: messages.states.EXPIRED.heading,
      badge: messages.states.EXPIRED.badge,
      badgeVariant: "secondary" as const,
      tone: "warning" as const,
      amountLabel: messages.amountLabels.order,
      amount: sampleRequested,
      detail: showExpiredDetail
        ? display.checkout_expired_detail?.trim() || messages.states.EXPIRED.detail
        : "",
      detailTarget: "checkout_expired_detail" as const,
      detailLabel: "付款时间已过说明",
      returnLabel: messages.actions.returnMerchantResolve,
      showRefresh: true,
    },
    DISPUTED: {
      heading: messages.states.DISPUTED.heading,
      badge: messages.states.DISPUTED.badge,
      badgeVariant: "destructive" as const,
      tone: "danger" as const,
      amountLabel: messages.amountLabels.paid,
      amount: samplePayable,
      detail: showDisputedDetail
        ? display.checkout_disputed_detail?.trim() || messages.states.DISPUTED.detail
        : "",
      detailTarget: "checkout_disputed_detail" as const,
      detailLabel: "付款待商家核实说明",
      returnLabel: messages.actions.returnMerchantResolve,
      showRefresh: false,
    },
    CLOSED: {
      heading: messages.states.CLOSED.heading,
      badge: messages.states.CLOSED.badge,
      badgeVariant: "secondary" as const,
      tone: "neutral" as const,
      amountLabel: messages.amountLabels.order,
      amount: sampleRequested,
      detail: showClosedDetail
        ? display.checkout_closed_detail?.trim() || messages.states.CLOSED.detail
        : "",
      detailTarget: "checkout_closed_detail" as const,
      detailLabel: "订单已关闭说明",
      returnLabel: messages.actions.returnMerchantResolve,
      showRefresh: true,
    },
  };

  const currentTerminal = isTerminal ? terminalMeta[previewState] : null;
  const terminalNoteText = currentTerminal?.detail ?? "";
  const showConfirmedOptionalSlot = Boolean(
    previewState === "CONFIRMED" && !terminalNoteText && onSelectTarget,
  );
  const customNotice = display.checkout_notice?.trim() || null;

  const desktopLayout =
    display.checkout_desktop_layout ?? DEFAULT_CHECKOUT_DESKTOP_LAYOUT;
  const brandAccent = isCheckoutBrandAccent(display.checkout_brand_accent)
    ? display.checkout_brand_accent
    : DEFAULT_CHECKOUT_BRAND_ACCENT;
  const logoBase64 = display.checkout_logo_png_base64 ?? null;
  const hasOrderMeta = showProductName || showMerchantOrderNo;
  const hasSummaryBody = hasOrderMeta || showAdjustmentDetails || Boolean(customNotice);
  const hasSummaryPanel = hasSummaryBody;
  const useTwoColumns = !isMobile && hasSummaryPanel && desktopLayout !== "compact";
  const isSplitDesktop = !isMobile && desktopLayout === "split" && useTwoColumns;
  const isCardDesktop = !isMobile && desktopLayout === "card";
  const hasRightFooterNote =
    useTwoColumns &&
    (Boolean(terminalNoteText) ||
      showConfirmedOptionalSlot ||
      (isUnpaid && showPaymentInstructions));

  const showStatusBadge = !isUnpaid || showCountdown;
  const badgeNode = showStatusBadge ? (
    <Badge
      className="h-auto min-h-5 max-w-full whitespace-normal px-2 py-0.5 leading-none"
      variant={isUnpaid ? "secondary" : currentTerminal!.badgeVariant}
    >
      {isUnpaid ? (
        <>
          <span className="sr-only">{messages.states.UNPAID.badge}</span>
          <span className="tabular-nums">{messages.preview.expiresSample}</span>
        </>
      ) : (
        currentTerminal!.badge
      )}
    </Badge>
  ) : null;

  const statusBadgeElement = !badgeNode ? null : isUnpaid ? (
    <PreviewHotspot
      target="checkout_show_countdown"
      label="剩余支付倒计时"
      activeTarget={activeTarget}
      onSelectTarget={onSelectTarget}
      tagAlign="end"
      tagSide="bottom"
      className="inline-flex rounded-full"
    >
      {badgeNode}
    </PreviewHotspot>
  ) : (
    badgeNode
  );

  const terminalIconNode = currentTerminal ? (
    <div
      className="checkout-preview-state-icon"
      data-tone={currentTerminal.tone}
      aria-hidden="true"
    >
      {previewState === "CONFIRMED" ? (
        <CheckCircle2 />
      ) : previewState === "EXPIRED" ? (
        <Clock />
      ) : previewState === "CLOSED" ? (
        <Ban />
      ) : (
        <AlertCircle />
      )}
    </div>
  ) : null;

  const paymentInstructionsBlock = isUnpaid && showPaymentInstructions && (
    <div
      className={cn(
        "checkout-preview-note",
        useTwoColumns
          ? "checkout-preview-note-desktop"
          : cn(
              isMobile ? "px-0 pt-0 pb-2" : "px-4 pb-2.5",
              "text-center text-xs",
              isMobile ? "-mt-1" : "pt-0",
            ),
      )}
      data-preview-instructions
    >
      <div className={cn(useTwoColumns && "border-t border-border/70 pt-3")}>
        <PreviewHotspot
          target="checkout_payment_instructions"
          label="待付款指引文案"
          activeTarget={activeTarget}
          onSelectTarget={onSelectTarget}
          className={cn("w-full rounded-md", useTwoColumns ? "text-left" : "text-center")}
        >
          <span className="block text-xs leading-relaxed text-muted-foreground">
            {paymentInstructionsText}
          </span>
        </PreviewHotspot>
      </div>
    </div>
  );

  const terminalNoteBlock = currentTerminal && (terminalNoteText || showConfirmedOptionalSlot) && (
    <div
      className={cn(
        "checkout-preview-note",
        useTwoColumns
          ? "checkout-preview-note-desktop"
          : cn(isMobile ? "px-0 pt-2.5 pb-0" : "px-4 pt-2 pb-2.5", "text-center text-xs"),
      )}
      data-preview-terminal-note={terminalNoteText ? true : undefined}
      data-preview-confirmed-optional={showConfirmedOptionalSlot || undefined}
    >
      <div className={cn(useTwoColumns && "border-t border-border/70 pt-3")}>
        {terminalNoteText ? (
          <PreviewHotspot
            target={currentTerminal.detailTarget}
            label={currentTerminal.detailLabel}
            activeTarget={activeTarget}
            onSelectTarget={onSelectTarget}
            className={cn("w-full rounded-md", useTwoColumns ? "text-left" : "text-center")}
          >
            <span className="block text-xs leading-relaxed text-muted-foreground">
              {terminalNoteText}
            </span>
          </PreviewHotspot>
        ) : (
          <Button
            type="button"
            variant="ghost"
            className={cn(
              "checkout-preview-optional-slot h-auto",
              !useTwoColumns && "justify-center text-center",
            )}
            data-preview-target="checkout_confirmed_detail"
            data-active={activeTarget === "checkout_confirmed_detail" || undefined}
            aria-pressed={activeTarget === "checkout_confirmed_detail"}
            aria-label="启用并编辑付款成功说明（可选，默认关闭无文案）"
            onClick={() => onSelectTarget?.("checkout_confirmed_detail")}
          >
            <Plus data-icon="inline-start" aria-hidden="true" />
            <span>付款成功说明（默认关闭）</span>
          </Button>
        )}
      </div>
    </div>
  );

  const actionsBlock = (
    <div
      className={cn(
        "checkout-preview-actions flex flex-col gap-2",
        useTwoColumns
          ? "px-5 pt-0 pb-5"
          : isMobile
            ? "px-0 pt-0.5 pb-0"
            : "px-4 pb-4",
      )}
    >
      {isUnpaid ? (
        isMobile && showAlipayLaunch ? (
          <div className="flex flex-col items-stretch gap-2">
            <PreviewHotspot
              target="checkout_show_alipay_launch"
              label="打开支付宝按钮"
              activeTarget={activeTarget}
              onSelectTarget={onSelectTarget}
              className="w-full rounded-lg"
            >
              <span
                className={buttonVariants({
                  variant: "default",
                  size: "lg",
                  className:
                    "pointer-events-none h-auto min-h-9 w-full rounded-lg py-1.5 text-center text-sm leading-snug whitespace-normal",
                })}
              >
                <ExternalLink aria-hidden="true" data-icon="inline-start" />
                {messages.actions.openAlipay}
              </span>
            </PreviewHotspot>
            <span
              className={buttonVariants({
                variant: "secondary",
                size: "lg",
                className:
                  "pointer-events-none h-auto min-h-9 w-full rounded-lg py-1.5 text-center text-sm leading-snug whitespace-normal",
              })}
            >
              <RefreshCw aria-hidden="true" data-icon="inline-start" />
              {messages.actions.queryOpen}
            </span>
          </div>
        ) : (
          <span
            className={buttonVariants({
              variant: "default",
              size: "lg",
              className: cn(
                "pointer-events-none h-auto min-h-9 w-full py-1.5 text-center leading-snug whitespace-normal",
                isMobile ? "rounded-lg" : "mx-auto max-w-[15rem]",
              ),
            })}
          >
            <RefreshCw aria-hidden="true" data-icon="inline-start" />
            {messages.actions.queryOpen}
          </span>
        )
      ) : (
        <div
          className={cn(
            "flex flex-col gap-2",
            !isMobile &&
              (currentTerminal!.showRefresh
                ? "mx-auto grid w-full max-w-[20rem] grid-cols-2"
                : "mx-auto w-full max-w-[15rem]"),
          )}
        >
          {previewState === "CONFIRMED" && autoReturnSeconds !== null ? (
            <div className="flex w-full flex-col items-center gap-1">
              <PreviewHotspot
                target="checkout_auto_return_seconds"
                label="付款成功自动返回"
                activeTarget={activeTarget}
                onSelectTarget={onSelectTarget}
                className="w-full rounded-lg"
              >
                <span
                  className={buttonVariants({
                    variant: "default",
                    size: "lg",
                    className: cn(
                      "pointer-events-none h-auto min-h-9 w-full py-1.5 text-center leading-snug whitespace-normal",
                      isMobile && "rounded-lg",
                    ),
                  })}
                  data-preview-auto-return
                >
                  <ArrowLeft aria-hidden="true" data-icon="inline-start" />
                  {currentTerminal!.returnLabel}
                </span>
              </PreviewHotspot>
              <span className="text-[0.6875rem] text-muted-foreground">
                {messages.actions.stayOnPage}
              </span>
            </div>
          ) : (
            <span
              className={buttonVariants({
                variant: "default",
                size: "lg",
                className: cn(
                  "pointer-events-none h-auto min-h-9 w-full py-1.5 text-center leading-snug whitespace-normal",
                  isMobile && "rounded-lg",
                ),
              })}
            >
              <ArrowLeft aria-hidden="true" data-icon="inline-start" />
              {currentTerminal!.returnLabel}
            </span>
          )}
          {currentTerminal!.showRefresh && (
            <span
              className={buttonVariants({
                variant: "secondary",
                size: "lg",
                className: cn(
                  "pointer-events-none h-auto min-h-9 w-full py-1.5 text-center leading-snug whitespace-normal",
                  isMobile && "rounded-lg text-sm",
                ),
              })}
            >
              <RefreshCw aria-hidden="true" data-icon="inline-start" />
              {messages.actions.queryTerminal}
            </span>
          )}
        </div>
      )}
    </div>
  );

  const summarySection = hasSummaryPanel && (
    <div
      className={cn(
        "checkout-preview-summary flex min-w-0 flex-col gap-3",
        useTwoColumns
          ? hasRightFooterNote
            ? "px-5 pt-5 pb-3"
            : "p-5"
          : isMobile
            ? "rounded-2xl bg-muted/70 px-3.5 py-3"
            : "checkout-preview-pane mx-4 mb-4 rounded-xl px-3.5 py-3",
      )}
      data-preview-summary
    >
      {useTwoColumns && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-wider text-muted-foreground">
            {messages.summary.heading}
          </span>
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-3">
          {hasOrderMeta && (
            <div className="flex min-w-0 flex-col gap-2.5 text-xs">
              {showProductName && (
                <PreviewHotspot
                  target="checkout_show_product_name"
                  label="商品名称"
                  activeTarget={activeTarget}
                  onSelectTarget={onSelectTarget}
                  className="w-full rounded-md"
                >
                  <span
                    className={cn(
                      "flex w-full min-w-0",
                      useTwoColumns
                        ? "flex-col items-start gap-0.5 text-left"
                        : "items-baseline justify-between gap-3",
                    )}
                  >
                    <span className="shrink-0 text-[0.6875rem] text-muted-foreground">
                      {messages.summary.product}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 font-medium text-foreground wrap-anywhere",
                        !useTwoColumns && "text-right",
                      )}
                      data-preview-product-name
                    >
                      {messages.preview.sampleProduct}
                    </span>
                  </span>
                </PreviewHotspot>
              )}
              {showMerchantOrderNo && (
                <PreviewHotspot
                  target="checkout_show_merchant_order_no"
                  label="商家订单号"
                  activeTarget={activeTarget}
                  onSelectTarget={onSelectTarget}
                  className="w-full rounded-md"
                >
                  <span
                    className={cn(
                      "flex w-full min-w-0",
                      useTwoColumns
                        ? "flex-col items-start gap-0.5 text-left"
                        : "items-baseline justify-between gap-3",
                    )}
                  >
                    <span className="shrink-0 text-[0.6875rem] text-muted-foreground">
                      {messages.summary.merchantOrderNo}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 font-medium tabular-nums break-all text-foreground",
                        !useTwoColumns && "text-right",
                      )}
                      data-preview-order-no
                    >
                      {SAMPLE_ORDER_NO}
                    </span>
                  </span>
                </PreviewHotspot>
              )}
            </div>
          )}
          {showAdjustmentDetails && (
            <div className={cn(hasOrderMeta && "border-t border-border/70 pt-2.5")}>
              <PreviewHotspot
                target="checkout_show_amount_adjustment"
                label="金额微调明细"
                activeTarget={activeTarget}
                onSelectTarget={onSelectTarget}
                className="w-full rounded-md text-left"
              >
                <span className="flex w-full flex-col gap-1.5 text-xs" data-preview-breakdown>
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-muted-foreground">{messages.summary.originalAmount}</span>
                    <span className="tabular-nums text-foreground">
                      {sampleRequested}
                    </span>
                  </span>
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-muted-foreground">{messages.summary.adjustment}</span>
                    <span className="tabular-nums text-foreground">
                      {sampleOffset}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "flex items-baseline justify-between gap-2 pt-0.5 font-semibold",
                      !isMobile && "mt-0.5 border-t border-dashed border-border/70 pt-1.5",
                    )}
                  >
                    <span className="text-foreground">{messages.summary.actualPayable}</span>
                    <span className="tabular-nums text-foreground">
                      {samplePayable}
                    </span>
                  </span>
                </span>
              </PreviewHotspot>
            </div>
          )}
          {customNotice && (
            <div
              className={cn(
                (hasOrderMeta || showAdjustmentDetails) &&
                  "border-t border-border/70 pt-2.5",
              )}
            >
              <PreviewHotspot
                target="checkout_notice"
                label="收银台自定义公告"
                activeTarget={activeTarget}
                onSelectTarget={onSelectTarget}
                className="w-full rounded-md text-left"
              >
                <span
                  className="flex w-full items-start gap-1.5 text-xs leading-relaxed text-muted-foreground"
                  data-preview-notice
                >
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 wrap-anywhere">{customNotice}</span>
                </span>
              </PreviewHotspot>
            </div>
          )}
        </div>
    </div>
  );

  const topbarNode = (
    <div
      className={cn(
        "checkout-preview-topbar flex min-w-0 flex-wrap items-center justify-between gap-2",
        isMobile
          ? "px-3.5 pt-3 pb-1"
          : isCardDesktop
            ? "border-b border-border/80 bg-card px-4 py-2.5"
            : isSplitDesktop
              ? fullscreen
                ? "px-6 pt-4 pb-1"
                : "px-5 pt-3.5 pb-1"
              : "gap-3",
      )}
    >
      {showBrand && (
        <PreviewHotspot
          target="checkout_name"
          matchTargets={["checkout_show_brand", "checkout_logo_png_base64"]}
          label="收银台名称"
          activeTarget={activeTarget}
          onSelectTarget={onSelectTarget}
          tagSide="bottom"
          className="max-w-full rounded-xl"
        >
          <span className="checkout-preview-brand" data-preview-brand-name>
            <span className="checkout-preview-brand-mark overflow-hidden" aria-hidden="true">
              {logoBase64 ? (
                <CheckoutLogoCanvas base64={logoBase64} size={28} />
              ) : (
                <WalletCards className="size-3.5" />
              )}
            </span>
            <span className="truncate text-xs font-semibold tracking-tight text-foreground sm:text-sm">
              {name}
            </span>
          </span>
        </PreviewHotspot>
      )}
      {(statusBadgeElement || showLocaleToggle || showThemeToggle) && (
        <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-1.5", !showBrand && "ml-auto")}>
          {statusBadgeElement}
          {showLocaleToggle && (
            <PreviewHotspot
              target="checkout_show_locale_toggle"
              label="顶部语言切换"
              activeTarget={activeTarget}
              onSelectTarget={onSelectTarget}
              tagAlign="end"
              tagSide="bottom"
              className="shrink-0 rounded-lg"
            >
              <span
                className={cn(
                  "checkout-preview-theme-pill",
                  isMobile && "checkout-preview-theme-icon",
                )}
                data-preview-locale-toggle
              >
                <Languages className="size-3.5" aria-hidden="true" />
                {!isMobile && <span>{messages.localeSwitcher.label}</span>}
              </span>
            </PreviewHotspot>
          )}
          {showThemeToggle && (
            <PreviewHotspot
              target="checkout_show_theme_toggle"
              label="顶部外观切换"
              activeTarget={activeTarget}
              onSelectTarget={onSelectTarget}
              tagAlign="end"
              tagSide="bottom"
              className="shrink-0 rounded-lg"
            >
              <span
                className={cn(
                  "checkout-preview-theme-pill",
                  isMobile && "checkout-preview-theme-icon",
                )}
                data-preview-theme-toggle
              >
                <Monitor className="size-3.5" aria-hidden="true" />
                {!isMobile && <span>{messages.theme.label}</span>}
              </span>
            </PreviewHotspot>
          )}
        </div>
      )}
    </div>
  );

  const cardBodyContent = (
    <>
      <div
        data-preview-payment
        className={cn(
          "flex min-w-0 flex-col",
          isMobile ? "gap-3.5" : "gap-3",
          useTwoColumns
            ? "col-start-3 row-start-1 row-span-2 px-5 pt-5 pb-3"
            : cn(
                isMobile
                  ? isTerminal
                    ? "px-0 pt-2"
                    : "px-0 pt-0"
                  : "px-4 pt-4",
                isUnpaid
                  ? showPaymentInstructions
                    ? "pb-2"
                    : "pb-4"
                  : "pb-3",
              ),
          isTerminal && useTwoColumns && "justify-center",
        )}
      >
        {isUnpaid ? (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <div className="flex items-center gap-2 text-base leading-snug font-semibold tracking-tight">
              <AlipayLogo className="size-7" />
              <span>{messages.states.UNPAID.heading}</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-2">
            <div className="flex items-center gap-2 text-base leading-snug font-semibold tracking-tight text-foreground">
              {terminalIconNode}
              <span>{currentTerminal!.heading}</span>
            </div>
          </div>
        )}

        <div className="flex flex-col items-center gap-1.5">
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="sr-only">
              {isUnpaid ? messages.amountLabels.payable : currentTerminal!.amountLabel}
            </span>
            <strong className="text-3xl leading-none font-semibold tracking-tight tabular-nums text-foreground">
              {isUnpaid ? samplePayable : currentTerminal!.amount}
            </strong>
          </div>
          {customAdjustmentHint && (
            <PreviewHotspot
              target="checkout_adjustment_hint"
              label="金额微调提示文案"
              activeTarget={activeTarget}
              onSelectTarget={onSelectTarget}
              className="max-w-full rounded-full"
            >
              <Badge
                variant="warning"
                className="h-auto max-w-full whitespace-normal px-2.5 py-0.5 text-center leading-snug"
                data-preview-adjustment-hint
              >
                {customAdjustmentHint}
              </Badge>
            </PreviewHotspot>
          )}
        </div>

        {isUnpaid && (
          <div className="flex w-full min-w-0 flex-col items-center gap-1.5">
            <div className="checkout-preview-qr-frame max-w-full">
              <svg
                viewBox={`0 0 ${PREVIEW_QR.size} ${PREVIEW_QR.size}`}
                className={cn(
                  "block aspect-square h-auto max-w-full bg-white",
                  isMobile
                    ? "w-36"
                    : desktopLayout === "compact"
                      ? fullscreen
                        ? "w-40"
                        : "w-36"
                      : fullscreen
                        ? "w-44"
                        : "w-40",
                )}
                role="img"
                aria-label="示例付款二维码"
              >
                <rect
                  width={PREVIEW_QR.size}
                  height={PREVIEW_QR.size}
                  fill="#ffffff"
                />
                <path d={PREVIEW_QR.path} fill="#2f2f2c" />
              </svg>
            </div>
          </div>
        )}
      </div>

      {!useTwoColumns && isUnpaid && paymentInstructionsBlock}

      {!useTwoColumns && actionsBlock}

      {!useTwoColumns && !isUnpaid && terminalNoteBlock}

      {useTwoColumns && (
        <>
          <div className="col-start-3 row-start-3" data-preview-actions-cell>
            {actionsBlock}
          </div>
          <Separator
            orientation="vertical"
            className={cn(
              "col-start-2 row-start-1 row-span-3",
              isSplitDesktop && "bg-transparent",
            )}
          />
          <div
            data-preview-summary-cell
            className={cn(
              "col-start-1 row-start-1",
              !isSplitDesktop && "checkout-preview-pane",
              !hasRightFooterNote && "row-span-3",
            )}
          >
            {summarySection}
          </div>
          {hasRightFooterNote && (
            <div
              data-preview-note-cell
              className={cn(
                "col-start-1 row-start-2 row-span-2 flex flex-col justify-end px-5 pt-0 pb-5",
                !isSplitDesktop && "checkout-preview-pane",
              )}
            >
              {isUnpaid ? paymentInstructionsBlock : terminalNoteBlock}
            </div>
          )}
        </>
      )}

      {!useTwoColumns && !isMobile && hasSummaryBody && summarySection}
    </>
  );

  const isCenteredSingleColumn = !isMobile && !isSplitDesktop && !isCardDesktop;

  const previewCardNode = (
    <div
      className={cn(
        "checkout-preview-card mx-auto w-full min-w-0 text-card-foreground",
        isMobile || isSplitDesktop
          ? "rounded-none border-0 bg-transparent shadow-none"
          : "overflow-hidden rounded-2xl border border-border bg-card",
        !isCardDesktop &&
          (useTwoColumns
            ? "checkout-preview-card-two-col"
            : fullscreen
              ? "max-w-[23.5rem]"
              : "max-w-[21.5rem]"),
        isCardDesktop &&
          (useTwoColumns
            ? "max-w-[46rem]"
            : fullscreen
              ? "max-w-[23.5rem]"
              : "max-w-[21.5rem]"),
        isSplitDesktop && "checkout-preview-card-split flex-1",
        isTerminal && useTwoColumns && !isCardDesktop && "min-h-[16.5rem]",
      )}
      data-preview-frameless={isMobile || undefined}
      data-preview-split-card={isSplitDesktop || undefined}
      data-preview-two-column={useTwoColumns || undefined}
    >
      {isCardDesktop ? (
        <>
          {topbarNode}
          <div
            className={cn(
              "min-w-0",
              useTwoColumns && "checkout-preview-card-two-col",
              isTerminal && useTwoColumns && "min-h-[16.5rem]",
            )}
          >
            {cardBodyContent}
          </div>
        </>
      ) : (
        cardBodyContent
      )}
    </div>
  );

  const helpLinkBlock = helpUrl ? (
    <div
      className={cn(
        "flex justify-end",
        isSplitDesktop && (fullscreen ? "px-6 pb-4" : "px-5 pb-3"),
        !isMobile &&
          !useTwoColumns &&
          cn("mx-auto w-full", fullscreen ? "max-w-[23.5rem]" : "max-w-[21.5rem]"),
      )}
    >
      <PreviewHotspot
        target="checkout_help_label"
        label="帮助链接文案"
        activeTarget={activeTarget}
        onSelectTarget={onSelectTarget}
        tagAlign="end"
        className="rounded-md"
      >
        <span
          className="checkout-preview-help-link text-xs text-muted-foreground"
          data-preview-help-link
        >
          {helpLabel}
        </span>
      </PreviewHotspot>
    </div>
  ) : null;

  return (
    <div
      className={cn(
        "checkout-preview-shell flex min-w-0 flex-col",
        fullscreen
          ? "checkout-preview-shell-fullscreen min-h-full flex-1 rounded-none border-0 bg-transparent shadow-none"
          : "overflow-hidden rounded-xl border border-border bg-card",
      )}
      data-checkout-preview
      data-preview-fullscreen={fullscreen || undefined}
      data-preview-state={previewState}
      data-preview-viewport={viewport}
      data-preview-desktop-layout={desktopLayout}
    >
      {!hideToolbar && (
        <div className="checkout-preview-toolbar flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/35 px-3 py-2">
          <ToggleGroup
            value={[previewState]}
            onValueChange={(values) => {
              const next = values[0] as CheckoutPreviewState | undefined;
              if (next) onPreviewStateChange(next);
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="预览订单状态"
            className="min-w-0 max-w-full overflow-x-auto"
          >
            {CHECKOUT_PREVIEW_STATES.map((item) => (
              <ToggleGroupItem
                key={item.value}
                value={item.value}
                className="shrink-0 whitespace-nowrap"
              >
                {item.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="flex shrink-0 items-center gap-1.5">
            <ToggleGroup
              value={[previewTheme]}
              onValueChange={(values) => {
                const next = values[0] as CheckoutPreviewTheme | undefined;
                if (next) handlePreviewThemeChange(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="预览浅色或深色外观"
              data-preview-theme-switch
              className="shrink-0"
            >
              <ToggleGroupItem
                value="auto"
                aria-label="预览外观：跟随后台"
                title="跟随后台主题"
                className="shrink-0 px-2"
              >
                <Monitor className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="light"
                aria-label="预览外观：浅色"
                title="浅色预览"
                className="shrink-0 px-2"
              >
                <Sun className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="dark"
                aria-label="预览外观：深色"
                title="深色预览"
                className="shrink-0 px-2"
              >
                <Moon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
            </ToggleGroup>
            <ToggleGroup
              value={[viewport]}
              onValueChange={(values) => {
                const next = values[0] as CheckoutPreviewViewport | undefined;
                if (next) onViewportChange(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="预览设备尺寸"
              className="shrink-0"
            >
              <ToggleGroupItem value="desktop" className="shrink-0 whitespace-nowrap">
                <Monitor data-icon="inline-start" aria-hidden="true" />
                <span>桌面</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="mobile" className="shrink-0 whitespace-nowrap">
                <Smartphone data-icon="inline-start" aria-hidden="true" />
                <span>手机</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>
      )}

      <div
        className={cn(
          "checkout-preview-stage flex flex-col justify-between gap-4",
          fullscreen && "checkout-preview-stage-fullscreen flex-1",
          isSplitDesktop
            ? "p-0"
            : compact
              ? "p-3 sm:p-4"
              : fullscreen
                ? "p-5 sm:p-8"
                : "p-4 sm:p-5",
        )}
        data-preview-split={isSplitDesktop || undefined}
        data-preview-theme={previewTheme !== "auto" ? previewTheme : undefined}
        data-checkout-accent={brandAccent !== "default" ? brandAccent : undefined}
      >
        <div
          className={cn(
            "checkout-preview-frame mx-auto flex w-full min-w-0 flex-col",
            isMobile
              ? cn(
                  "checkout-preview-mobile-frame gap-0",
                  fullscreen && "checkout-preview-mobile-frame-fullscreen my-auto",
                )
              : isSplitDesktop
                ? "flex-1 gap-0"
                : isCardDesktop
                  ? cn(
                      "gap-3",
                      useTwoColumns ? "max-w-[46rem]" : "max-w-[23.5rem]",
                      fullscreen && "my-auto",
                    )
                  : fullscreen
                    ? "flex-1 gap-4"
                    : "gap-3",
          )}
          data-preview-mobile-device={isMobile || undefined}
        >
          {isMobile ? (
            <div className="checkout-preview-phone-screen flex min-h-0 flex-1 flex-col">
              <div
                className="checkout-preview-phone-statusbar"
                aria-hidden="true"
                data-preview-phone-chrome
              >
                <span className="checkout-preview-phone-time">9:41</span>
                <span className="checkout-preview-phone-island">
                  <span className="checkout-preview-phone-camera" />
                </span>
                <span className="checkout-preview-phone-indicators">
                  <span className="checkout-preview-phone-signal">
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="checkout-preview-phone-battery">
                    <span className="checkout-preview-phone-battery-fill" />
                  </span>
                </span>
              </div>

              <div className="checkout-preview-phone-viewport min-h-0 flex-1">
                <div className="checkout-preview-phone-stage">
                  <div className="self-start">{topbarNode}</div>
                  <div
                    className="checkout-preview-phone-hero flex min-w-0 flex-col px-4 py-2"
                    data-preview-phone-hero
                  >
                    {previewCardNode}
                  </div>
                  <div
                    className="checkout-preview-phone-below flex min-w-0 flex-col gap-3 self-start px-4 pt-4 pb-5"
                    data-preview-phone-below
                  >
                    {hasSummaryBody && summarySection}
                    {helpLinkBlock}
                  </div>
                </div>
              </div>

              <div
                className="checkout-preview-phone-homebar"
                aria-hidden="true"
                data-preview-phone-chrome
              >
                <span className="checkout-preview-phone-homebar-pill" />
              </div>
            </div>
          ) : (
            <>
              {!isCardDesktop && topbarNode}

              <div
                className={cn(
                  isSplitDesktop
                    ? "flex min-w-0 flex-1 flex-col"
                    : fullscreen && isCenteredSingleColumn
                      ? "my-auto flex min-w-0 flex-col gap-3"
                      : "contents",
                )}
              >
                {previewCardNode}
                {helpLinkBlock}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
