import { useEffect, useRef } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import {
  CHECKOUT_BANNER_ALIGN_LABELS,
  CHECKOUT_BANNER_ALIGNS,
  CHECKOUT_BANNER_HEIGHTS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_NOTICE_TONE_LABELS,
  CHECKOUT_NOTICE_TONES,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_QR_CENTER_BADGE_LABELS,
  CHECKOUT_QR_CENTER_BADGES,
  CHECKOUT_QR_DOT_STYLE_LABELS,
  CHECKOUT_QR_DOT_STYLES,
  CHECKOUT_QR_FRAME_STYLE_LABELS,
  CHECKOUT_QR_FRAME_STYLES,
  CHECKOUT_QR_SIZE_LABELS,
  CHECKOUT_QR_SIZES,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  type CheckoutPaymentBlock,
  type CheckoutSummaryBlock,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import type { CheckoutStudioTarget } from "../../checkout/studio-preview-protocol";

const DOCK_TARGET_TITLES: Readonly<Record<CheckoutStudioTarget, string>> = {
  brand: "品牌标识",
  banner: "顶部品牌横幅",
  notice: "顶部公告条",
  order_meta: "商品与订单号",
  breakdown: "金额构成明细",
  highlights: "权益与购买须知",
  trust_badges: "信任保障标签",
  faq: "折叠常见问题",
  pay_header: "付款主标题",
  amount: "应付金额区",
  qr: "付款二维码",
  instructions: "扫码指引说明",
  actions: "底部操作按钮",
  confirmed_guide: "付款成功引导卡",
  footer: "页脚与客服链接",
};

const SUMMARY_TARGET_TO_BLOCK: Partial<Record<CheckoutStudioTarget, CheckoutSummaryBlock>> = {
  notice: "notice",
  order_meta: "order_meta",
  breakdown: "breakdown",
  highlights: "highlights",
  trust_badges: "trust_badges",
  faq: "faq",
};

const PAYMENT_TARGET_TO_BLOCK: Partial<Record<CheckoutStudioTarget, CheckoutPaymentBlock>> = {
  pay_header: "header",
  amount: "amount",
  qr: "qr",
  instructions: "instructions",
  actions: "actions",
};

function moveInList<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...list];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

/**
 * Contextual Floating Selection & Direct Inline-Edit Dock anchored over the Studio canvas.
 * Lets merchants edit text, toggle QR styles, tune banner or reorder the clicked block
 * immediately in context without hunting through sidebar forms.
 */
export function StudioCanvasDock({
  target,
  autoFocusTrigger,
  display,
  disabled = false,
  onPatch,
  onOpenInspector,
  onDismiss,
}: {
  target: CheckoutStudioTarget | null;
  autoFocusTrigger: number;
  display: SiteCheckoutDisplay;
  disabled?: boolean;
  onPatch: (updates: Partial<SiteCheckoutDisplay>) => void;
  onOpenInspector: (target: CheckoutStudioTarget) => void;
  onDismiss: () => void;
}) {
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const lastFocusTriggerRef = useRef(0);

  useEffect(() => {
    if (autoFocusTrigger > lastFocusTriggerRef.current && target) {
      lastFocusTriggerRef.current = autoFocusTrigger;
      const timer = window.setTimeout(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [autoFocusTrigger, target]);

  if (!target) return null;

  const summaryBlock = SUMMARY_TARGET_TO_BLOCK[target];
  const paymentBlock = PAYMENT_TARGET_TO_BLOCK[target];
  const summaryIndex = summaryBlock
    ? display.checkout_summary_blocks.indexOf(summaryBlock)
    : -1;
  const paymentIndex = paymentBlock
    ? display.checkout_payment_blocks.indexOf(paymentBlock)
    : -1;

  const canMoveUp = summaryIndex > 0 || paymentIndex > 0;
  const canMoveDown =
    (summaryIndex >= 0 && summaryIndex < display.checkout_summary_blocks.length - 1) ||
    (paymentIndex >= 0 && paymentIndex < display.checkout_payment_blocks.length - 1);

  const handleMove = (delta: -1 | 1) => {
    if (summaryIndex >= 0) {
      onPatch({
        checkout_summary_blocks: moveInList(
          display.checkout_summary_blocks,
          summaryIndex,
          delta,
        ),
      });
    } else if (paymentIndex >= 0) {
      onPatch({
        checkout_payment_blocks: moveInList(
          display.checkout_payment_blocks,
          paymentIndex,
          delta,
        ),
      });
    }
  };

  // IME-safe Enter to blur/confirm direct inline text edits
  const handleInlineKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onDismiss();
    }
  };

  return (
    <div
      role="region"
      aria-label={`画布快捷编辑：${DOCK_TARGET_TITLES[target]}`}
      data-studio-canvas-dock
      className="admin-float-enter pointer-events-auto flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 rounded-xl border border-border bg-card/95 px-3 py-2 shadow-xl backdrop-blur-md"
    >
      <div className="flex items-center gap-1.5">
        <Badge variant="secondary" className="h-5 px-2 text-[11px] font-semibold">
          {DOCK_TARGET_TITLES[target]}
        </Badge>
        {(summaryIndex >= 0 || paymentIndex >= 0) && !disabled && (
          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              disabled={!canMoveUp}
              aria-label="上移当前区块"
              title="上移当前区块"
              onClick={() => handleMove(-1)}
            >
              <ArrowUpIcon className="size-3" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              disabled={!canMoveDown}
              aria-label="下移当前区块"
              title="下移当前区块"
              onClick={() => handleMove(1)}
            >
              <ArrowDownIcon className="size-3" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {/* Contextual direct inline controls per target */}
      {target === "brand" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            ref={inlineInputRef}
            aria-label="快捷修改收银台品牌名"
            value={display.checkout_name}
            disabled={disabled}
            maxLength={40}
            placeholder="收银台品牌名"
            className="h-7 w-36 text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_name: e.target.value })}
          />
          <Input
            aria-label="快捷修改品牌副标题"
            value={display.checkout_subtitle ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_SUBTITLE_MAX_LENGTH}
            placeholder="副标题（可选）"
            className="h-7 w-40 text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_subtitle: e.target.value || null })}
          />
        </div>
      )}

      {target === "pay_header" && (
        <Input
          ref={inlineInputRef}
          aria-label="快捷修改付款主标题"
          value={display.checkout_pay_heading ?? ""}
          disabled={disabled}
          maxLength={CHECKOUT_PAY_HEADING_MAX_LENGTH}
          placeholder="支付宝付款"
          className="h-7 w-44 text-xs"
          onKeyDown={handleInlineKeyDown}
          onChange={(e) => onPatch({ checkout_pay_heading: e.target.value || null })}
        />
      )}

      {target === "notice" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            ref={inlineInputRef}
            aria-label="快捷修改公告文案"
            value={display.checkout_notice ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_TEXT_MAX_LENGTH}
            placeholder="输入顶部公告提醒..."
            className="h-7 w-48 text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_notice: e.target.value || null })}
          />
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_NOTICE_TONES.map((tone) => (
              <Button
                key={tone}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_notice_tone === tone}
                onClick={() => onPatch({ checkout_notice_tone: tone })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_notice_tone === tone
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_NOTICE_TONE_LABELS[tone].slice(0, 2)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {target === "instructions" && !display.checkout_show_payment_instructions && (
        <Badge variant="secondary">自定义指引已隐藏，可在「内容」中开启</Badge>
      )}
      {target === "instructions" && display.checkout_show_payment_instructions && (
        <Input
          ref={inlineInputRef}
          aria-label="快捷修改扫码指引"
          value={display.checkout_payment_instructions ?? ""}
          disabled={disabled}
          maxLength={CHECKOUT_TEXT_MAX_LENGTH}
          placeholder="可使用 {amount} 插入金额"
          className="h-7 w-56 text-xs"
          onKeyDown={handleInlineKeyDown}
          onChange={(e) => onPatch({ checkout_payment_instructions: e.target.value || null })}
        />
      )}

      {target === "actions" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input
            ref={inlineInputRef}
            aria-label="快捷修改查询按钮文案"
            value={display.checkout_query_button_label ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH}
            placeholder="我已付款，查询状态"
            className="h-7 w-40 text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_query_button_label: e.target.value || null })}
          />
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_BUTTON_STYLES.map((style) => (
              <Button
                key={style}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_button_style === style}
                onClick={() => onPatch({ checkout_button_style: style })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_button_style === style
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {style === "solid" ? "实色" : style === "gradient" ? "渐变" : style === "soft" ? "柔色" : "描边"}
              </Button>
            ))}
          </div>
        </div>
      )}

      {target === "footer" && (
        <Input
          ref={inlineInputRef}
          aria-label="快捷修改页脚文字"
          value={display.checkout_footer_text ?? ""}
          disabled={disabled}
          maxLength={CHECKOUT_FOOTER_TEXT_MAX_LENGTH}
          placeholder="自定义页脚说明..."
          className="h-7 w-52 text-xs"
          onKeyDown={handleInlineKeyDown}
          onChange={(e) => onPatch({ checkout_footer_text: e.target.value || null })}
        />
      )}

      {target === "amount" && (
        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
          {(
            [
              ["standard", "常规字号"],
              ["hero", "超大视觉焦点"],
            ] as const
          ).map(([mode, label]) => (
            <Button
              key={mode}
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              aria-pressed={display.checkout_amount_emphasis === mode}
              onClick={() => onPatch({ checkout_amount_emphasis: mode })}
              className={cn(
                "h-5 rounded px-2 text-[10.5px]",
                display.checkout_amount_emphasis === mode
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground",
              )}
            >
              {label}
            </Button>
          ))}
        </div>
      )}

      {target === "banner" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_BANNER_HEIGHTS.map((h) => (
              <Button
                key={h}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_banner_height === h}
                onClick={() => onPatch({ checkout_banner_height: h })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_banner_height === h
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {h === "sm" ? "紧凑" : h === "md" ? "标准" : "大气"}
              </Button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_BANNER_ALIGNS.map((a) => (
              <Button
                key={a}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_banner_align === a}
                onClick={() => onPatch({ checkout_banner_align: a })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_banner_align === a
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_BANNER_ALIGN_LABELS[a]}
              </Button>
            ))}
          </div>
        </div>
      )}

      {target === "qr" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_QR_DOT_STYLES.map((dot) => (
              <Button
                key={dot}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_qr_dot_style === dot}
                onClick={() => onPatch({ checkout_qr_dot_style: dot })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_qr_dot_style === dot
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_QR_DOT_STYLE_LABELS[dot].slice(0, 2)}
              </Button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_QR_CENTER_BADGES.map((badge) => (
              <Button
                key={badge}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_qr_center_badge === badge}
                onClick={() => onPatch({ checkout_qr_center_badge: badge })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_qr_center_badge === badge
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_QR_CENTER_BADGE_LABELS[badge].replace("角标", "").replace("图标", "")}
              </Button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_QR_FRAME_STYLES.map((frame) => (
              <Button
                key={frame}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_qr_frame_style === frame}
                onClick={() => onPatch({ checkout_qr_frame_style: frame })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_qr_frame_style === frame
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_QR_FRAME_STYLE_LABELS[frame].replace("白框", "").replace("支付宝", "")}
              </Button>
            ))}
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_QR_SIZES.map((sz) => (
              <Button
                key={sz}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_qr_size === sz}
                onClick={() => onPatch({ checkout_qr_size: sz })}
                className={cn(
                  "h-5 rounded px-1.5 text-[10.5px]",
                  display.checkout_qr_size === sz
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground",
                )}
              >
                {CHECKOUT_QR_SIZE_LABELS[sz]}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="ml-auto flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="h-6 px-2 text-[11px]"
          onClick={() => onOpenInspector(target)}
        >
          <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
          更多
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-6"
          aria-label="关闭快捷栏"
          onClick={onDismiss}
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
