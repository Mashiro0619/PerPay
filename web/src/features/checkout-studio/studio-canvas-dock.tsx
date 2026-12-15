import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ChevronUpIcon,
  ArrowUpIcon,
  GripVerticalIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  CHECKOUT_BANNER_ALIGN_LABELS,
  CHECKOUT_BANNER_ALIGNS,
  CHECKOUT_BANNER_HEIGHTS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_NOTICE_TONES,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_QR_CENTER_BADGES,
  CHECKOUT_QR_CENTER_BADGE_LABELS,
  CHECKOUT_QR_DOT_STYLES,
  CHECKOUT_QR_DOT_STYLE_LABELS,
  CHECKOUT_QR_FRAME_STYLES,
  CHECKOUT_QR_FRAME_STYLE_LABELS,
  CHECKOUT_QR_SIZES,
  CHECKOUT_QR_SIZE_LABELS,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  type CheckoutPaymentBlock,
  type CheckoutSummaryBlock,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import { cn } from "cn";
import type { CheckoutStudioTarget } from "../../checkout/studio-preview-protocol";

const DOCK_TARGET_TITLES: Readonly<Record<CheckoutStudioTarget, string>> = {
  brand: "品牌标识",
  banner: "顶部横幅",
  notice: "顶部公告",
  order_meta: "商品与订单号",
  breakdown: "金额明细",
  highlights: "权益与购买须知",
  trust_badges: "信任标签",
  faq: "常见问题",
  pay_header: "付款主标题",
  amount: "应付金额区",
  qr: "付款二维码",
  instructions: "扫码指引",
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

type Point = { x: number; y: number };
type DockDefaultSide = "top" | "bottom";

const BOTTOM_DEFAULT_TARGETS = new Set<CheckoutStudioTarget>([
  "instructions",
  "actions",
  "order_meta",
  "breakdown",
  "highlights",
  "trust_badges",
  "faq",
  "footer",
]);

function overlapLength(aTop: number, aBottom: number, bTop: number, bBottom: number): number {
  return Math.max(0, Math.min(aBottom, bBottom) - Math.max(aTop, bTop));
}

function measureTargetRectInStage(
  stage: HTMLElement,
  target: CheckoutStudioTarget,
): { readonly top: number; readonly bottom: number } | null {
  const selector = `[data-studio-target="${target}"]`;
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.height <= 0) return null;

  const pickVisible = (root: ParentNode): HTMLElement | null => {
    const nodes = root.querySelectorAll<HTMLElement>(selector);
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return node;
    }
    return null;
  };

  const iframe = stage.querySelector<HTMLIFrameElement>("[data-checkout-preview-iframe]");
  if (iframe) {
    try {
      const doc = iframe.contentDocument;
      const el = doc ? pickVisible(doc) : null;
      if (el) {
        const elRect = el.getBoundingClientRect();
        const iframeRect = iframe.getBoundingClientRect();
        const scaleY = iframe.offsetHeight > 0 ? iframeRect.height / iframe.offsetHeight : 1;
        return {
          top: iframeRect.top - stageRect.top + elRect.top * scaleY,
          bottom: iframeRect.top - stageRect.top + elRect.bottom * scaleY,
        };
      }
    } catch {
      // Ignore cross-origin or detached iframe access and fall back below.
    }
  }

  const inlineEl = pickVisible(stage);
  if (inlineEl) {
    const elRect = inlineEl.getBoundingClientRect();
    return {
      top: elRect.top - stageRect.top,
      bottom: elRect.bottom - stageRect.top,
    };
  }

  return null;
}

function resolveDefaultDockSide(
  stage: HTMLElement,
  dock: HTMLElement,
  target: CheckoutStudioTarget | null,
): DockDefaultSide {
  if (!target) return "bottom";
  const stageHeight = stage.clientHeight;
  const dockHeight = dock.offsetHeight;
  if (stageHeight <= 0) {
    return BOTTOM_DEFAULT_TARGETS.has(target) ? "top" : "bottom";
  }

  const rect = measureTargetRectInStage(stage, target);
  if (!rect) {
    return BOTTOM_DEFAULT_TARGETS.has(target) ? "top" : "bottom";
  }

  const spaceY = Math.max(0, stageHeight - dockHeight);
  const topDockTop = Math.max(8, Math.min(spaceY - 8, 12));
  const bottomDockTop = Math.max(8, Math.min(spaceY - 8, spaceY - 12));
  const topOverlap = overlapLength(rect.top, rect.bottom, topDockTop, topDockTop + dockHeight);
  const bottomOverlap = overlapLength(
    rect.top,
    rect.bottom,
    bottomDockTop,
    bottomDockTop + dockHeight,
  );

  if (bottomOverlap > 0 && topOverlap < bottomOverlap) {
    return "top";
  }
  const targetCenterY = (rect.top + rect.bottom) / 2;
  if (rect.top >= stageHeight * 0.55 && topOverlap === 0) {
    return "top";
  }
  if (targetCenterY >= stageHeight * 0.65 && topOverlap < bottomOverlap + 1) {
    return "top";
  }
  return "bottom";
}

// Keep the preferred location when a wider selection or a smaller stage briefly
// forces the dock away from it. Otherwise place opposite bottom targets so the
// floating bar avoids covering the selected component.
function useDockPosition(target: CheckoutStudioTarget | null) {
  const dockRef = useRef<HTMLDivElement>(null);
  const preferred = useRef<Point | null>(null);
  const defaultSide = useRef<DockDefaultSide>("bottom");
  const position = useRef<Point>({ x: 0, y: 0 });
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);

  function place(point: Point | null, side: DockDefaultSide = defaultSide.current) {
    const dock = dockRef.current;
    const stage = dock?.parentElement;
    if (!dock || !stage || !stage.clientWidth || !stage.clientHeight) return;
    const spaceX = stage.clientWidth - dock.offsetWidth;
    const spaceY = stage.clientHeight - dock.offsetHeight;
    const defaultY = side === "top" ? 12 : spaceY - 12;
    const x = Math.round(Math.max(8, Math.min(spaceX - 8, point?.x ?? spaceX / 2)));
    const y = Math.round(Math.max(8, Math.min(spaceY - 8, point?.y ?? defaultY)));
    position.current = { x, y };
    dock.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    dock.dataset.dockSide = point ? "custom" : side;
  }

  useLayoutEffect(() => {
    const dock = dockRef.current;
    const stage = dock?.parentElement;
    if (!dock || !stage) return;
    if (!preferred.current) {
      defaultSide.current = resolveDefaultDockSide(stage, dock, target);
    }
    const sync = () => place(preferred.current, defaultSide.current);
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(stage);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [target]);

  const move = (point: Point | null) => {
    if (!point) {
      const dock = dockRef.current;
      const stage = dock?.parentElement;
      if (dock && stage) {
        defaultSide.current = resolveDefaultDockSide(stage, dock, target);
      }
    }
    place(point, defaultSide.current);
    preferred.current = point ? position.current : null;
  };

  const handleProps = {
    onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        id: event.pointerId,
        dx: event.clientX - position.current.x,
        dy: event.clientY - position.current.y,
      };
    },
    onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
      const start = drag.current;
      if (start?.id !== event.pointerId) return;
      move({ x: event.clientX - start.dx, y: event.clientY - start.dy });
    },
    onLostPointerCapture() {
      drag.current = null;
    },
    onDoubleClick() {
      move(null);
    },
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      const { x, y } = position.current;
      const step = event.shiftKey ? 32 : 8;
      switch (event.key) {
        case "ArrowLeft": move({ x: x - step, y }); break;
        case "ArrowRight": move({ x: x + step, y }); break;
        case "ArrowUp": move({ x, y: y - step }); break;
        case "ArrowDown": move({ x, y: y + step }); break;
        case "Home":
        case "Enter":
        case " ": move(null); break;
        default: return;
      }
      event.preventDefault();
    },
  };

  return { dockRef, handleProps };
}

function DockChoices<T extends string>({
  label,
  items,
  labels,
  value,
  disabled,
  onChange,
}: {
  label: string;
  items: readonly T[];
  labels: Record<T, string>;
  value: T;
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <ToggleGroup
      size="sm"
      spacing={1}
      aria-label={label}
      disabled={disabled}
      value={[value]}
      onValueChange={([next]) => {
        const selected = items.find((item) => item === next);
        if (selected) onChange(selected);
      }}
      className="shrink-0 bg-muted/70 p-0.5"
    >
      {items.map((item) => (
        <ToggleGroupItem
          key={item}
          value={item}
          title={`${label} · ${labels[item]}`}
          className="min-w-7 px-1.5 text-xs data-pressed:bg-background data-pressed:text-foreground data-pressed:shadow-xs"
        >
          {labels[item]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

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
  const { dockRef, handleProps } = useDockPosition(target);
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const lastFocusTriggerRef = useRef(0);
  const [qrExpanded, setQrExpanded] = useState(false);

  useEffect(() => {
    if (autoFocusTrigger > lastFocusTriggerRef.current && target) {
      lastFocusTriggerRef.current = autoFocusTrigger;
      const timer = window.setTimeout(() => {
        inlineInputRef.current?.focus({ preventScroll: true });
        inlineInputRef.current?.select();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [autoFocusTrigger, target]);
  useEffect(() => {
    if (target !== "qr") setQrExpanded(false);
  }, [target]);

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
      ref={dockRef}
      role="region"
      aria-label={`画布快捷编辑：${DOCK_TARGET_TITLES[target]}`}
      data-studio-canvas-dock
      className="admin-surface-elevated admin-float-enter absolute top-0 left-0 z-20 grid max-h-[calc(100%-1rem)] w-max max-w-[calc(100%-1rem)] grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] items-center gap-x-2 rounded-2xl border bg-popover p-1.5 text-popover-foreground @[52rem]/canvas:grid-cols-[auto_minmax(0,1fr)_auto] @[52rem]/canvas:grid-rows-[auto]"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="studio-drag-handle text-muted-foreground"
          aria-label="移动快捷栏"
          aria-description="拖动或按方向键移动，双击或按 Home 复位。"
          title="拖动或按方向键移动，双击复位"
          data-studio-dock-handle
          {...handleProps}
        >
          <GripVerticalIcon aria-hidden="true" />
        </Button>
        <span className="truncate text-xs font-semibold">{DOCK_TARGET_TITLES[target]}</span>
        {(summaryIndex >= 0 || paymentIndex >= 0) && !disabled && (
          <div className="flex items-center">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!canMoveUp}
              aria-label="上移当前区块"
              title="上移当前区块"
              onClick={() => handleMove(-1)}
            >
              <ArrowUpIcon aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!canMoveDown}
              aria-label="下移当前区块"
              title="下移当前区块"
              onClick={() => handleMove(1)}
            >
              <ArrowDownIcon aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      <div className={cn(
        "col-span-full row-start-2 mt-1 flex min-h-0 min-w-0 flex-wrap items-center justify-center gap-1.5 overflow-auto overscroll-contain border-t pt-1.5 empty:hidden @[52rem]/canvas:col-span-1 @[52rem]/canvas:col-start-2 @[52rem]/canvas:row-start-1 @[52rem]/canvas:mt-0 @[52rem]/canvas:border-none @[52rem]/canvas:pt-0",
        target === "qr" && !qrExpanded && "[@media(max-height:640px)_and_(max-width:767px)]:hidden",
      )}>
        {target === "brand" && (
          <>
            <Input
              ref={inlineInputRef}
              aria-label="快捷修改收银台品牌名"
              value={display.checkout_name}
              disabled={disabled}
              maxLength={40}
              placeholder="收银台品牌名"
              className="h-8 w-36 grow text-xs"
              onKeyDown={handleInlineKeyDown}
              onChange={(e) => onPatch({ checkout_name: e.target.value })}
            />
            <Input
              aria-label="快捷修改品牌副标题"
              value={display.checkout_subtitle ?? ""}
              disabled={disabled}
              maxLength={CHECKOUT_SUBTITLE_MAX_LENGTH}
              placeholder="副标题（可选）"
              className="h-8 w-40 grow text-xs"
              onKeyDown={handleInlineKeyDown}
              onChange={(e) => onPatch({ checkout_subtitle: e.target.value || null })}
            />
          </>
        )}

        {target === "pay_header" && (
          <Input
            ref={inlineInputRef}
            aria-label="快捷修改付款主标题"
            value={display.checkout_pay_heading ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_PAY_HEADING_MAX_LENGTH}
            placeholder="支付宝付款"
            className="h-8 w-44 grow text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_pay_heading: e.target.value || null })}
          />
        )}

        {target === "notice" && (
          <>
            <Input
              ref={inlineInputRef}
              aria-label="快捷修改公告文案"
              value={display.checkout_notice ?? ""}
              disabled={disabled}
              maxLength={CHECKOUT_TEXT_MAX_LENGTH}
              placeholder="填写公告"
              className="h-8 w-48 grow text-xs"
              onKeyDown={handleInlineKeyDown}
              onChange={(e) => onPatch({ checkout_notice: e.target.value || null })}
            />
            <DockChoices
              label="公告类型"
              items={CHECKOUT_NOTICE_TONES}
              labels={{ info: "提示", warning: "提醒", danger: "警告", success: "优惠" }}
              value={display.checkout_notice_tone}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_notice_tone: value })}
            />
          </>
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
            className="h-8 w-56 grow text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_payment_instructions: e.target.value || null })}
          />
        )}

        {target === "actions" && (
          <>
            <Input
              ref={inlineInputRef}
              aria-label="快捷修改查询按钮文案"
              value={display.checkout_query_button_label ?? ""}
              disabled={disabled}
              maxLength={CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH}
              placeholder="我已付款，查询状态"
              className="h-8 w-40 grow text-xs"
              onKeyDown={handleInlineKeyDown}
              onChange={(e) => onPatch({ checkout_query_button_label: e.target.value || null })}
            />
            <DockChoices
              label="按钮样式"
              items={CHECKOUT_BUTTON_STYLES}
              labels={{ solid: "实色", gradient: "渐变", soft: "柔色", outline: "描边" }}
              value={display.checkout_button_style}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_button_style: value })}
            />
          </>
        )}

        {target === "footer" && (
          <Input
            ref={inlineInputRef}
            aria-label="快捷修改页脚文字"
            value={display.checkout_footer_text ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_FOOTER_TEXT_MAX_LENGTH}
            placeholder="填写页脚文字"
            className="h-8 w-52 grow text-xs"
            onKeyDown={handleInlineKeyDown}
            onChange={(e) => onPatch({ checkout_footer_text: e.target.value || null })}
          />
        )}

        {target === "amount" && (
          <DockChoices
            label="金额字号"
            items={["standard", "hero"] as const}
            labels={{ standard: "常规字号", hero: "大号字体" }}
            value={display.checkout_amount_emphasis}
            disabled={disabled}
            onChange={(value) => onPatch({ checkout_amount_emphasis: value })}
          />
        )}

        {target === "banner" && (
          <>
            <DockChoices
              label="横幅高度"
              items={CHECKOUT_BANNER_HEIGHTS}
              labels={{ sm: "紧凑", md: "标准", lg: "加高" }}
              value={display.checkout_banner_height}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_banner_height: value })}
            />
            <DockChoices
              label="横幅对齐"
              items={CHECKOUT_BANNER_ALIGNS}
              labels={CHECKOUT_BANNER_ALIGN_LABELS}
              value={display.checkout_banner_align}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_banner_align: value })}
            />
          </>
        )}

        {target === "qr" && (
          <>
            <DockChoices
              label="码点"
              items={CHECKOUT_QR_DOT_STYLES}
              labels={CHECKOUT_QR_DOT_STYLE_LABELS}
              value={display.checkout_qr_dot_style}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_qr_dot_style: value })}
            />
            <DockChoices
              label="中心图标"
              items={CHECKOUT_QR_CENTER_BADGES}
              labels={CHECKOUT_QR_CENTER_BADGE_LABELS}
              value={display.checkout_qr_center_badge}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_qr_center_badge: value })}
            />
            <DockChoices
              label="边框"
              items={CHECKOUT_QR_FRAME_STYLES}
              labels={CHECKOUT_QR_FRAME_STYLE_LABELS}
              value={display.checkout_qr_frame_style}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_qr_frame_style: value })}
            />
            <DockChoices
              label="二维码尺寸"
              items={CHECKOUT_QR_SIZES}
              labels={CHECKOUT_QR_SIZE_LABELS}
              value={display.checkout_qr_size}
              disabled={disabled}
              onChange={(value) => onPatch({ checkout_qr_size: value })}
            />
          </>
        )}
      </div>

      <div className="col-start-2 row-start-1 flex items-center gap-0.5 @[52rem]/canvas:col-start-3">
        {target === "qr" && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={qrExpanded ? "收起二维码选项" : "展开二维码选项"}
            aria-expanded={qrExpanded}
            onClick={() => setQrExpanded((expanded) => !expanded)}
            className="hidden [@media(max-height:640px)_and_(max-width:767px)]:inline-flex"
          >
            <ChevronUpIcon className={qrExpanded ? "rotate-180" : undefined} aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="size-8 px-0 @[23rem]/canvas:w-auto @[23rem]/canvas:px-2"
          aria-label="更多"
          title="打开详细设置"
          onClick={() => onOpenInspector(target)}
        >
          <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
          <span className="hidden @[23rem]/canvas:inline">更多</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="关闭快捷栏"
          title="关闭快捷栏"
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
