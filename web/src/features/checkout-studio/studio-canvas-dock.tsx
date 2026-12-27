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
import type { SiteCheckoutDisplay } from "../../../../src/shared/checkout-display";
import type { CheckoutStudioTarget } from "../../checkout/studio-preview-protocol";
import { moveBlock } from "./studio-block-composer";
import { studioTargets } from "./studio-targets";
import { cn } from "cn";

type Point = { x: number; y: number };
type DockDefaultSide = "top" | "bottom";

function clampDock(value: number, space: number) {
  return Math.max(8, Math.min(space - 8, value));
}

function measureTargetRectInStage(
  stage: HTMLElement,
  target: CheckoutStudioTarget,
): { readonly top: number; readonly bottom: number } | null {
  const selector = `[data-studio-target="${target}"]`;
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.height <= 0) return null;

  const pickVisibleRect = (root: ParentNode): DOMRect | null => {
    for (const node of root.querySelectorAll<HTMLElement>(selector)) {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return rect;
    }
    return null;
  };

  const iframe = stage.querySelector<HTMLIFrameElement>("[data-checkout-preview-iframe]");
  if (iframe) {
    try {
      const doc = iframe.contentDocument;
      const elRect = doc ? pickVisibleRect(doc) : null;
      if (elRect) {
        const iframeRect = iframe.getBoundingClientRect();
        const height = iframe.offsetHeight;
        const scaleY = height > 0 ? iframeRect.height / height : 1;
        const offsetTop = iframeRect.top - stageRect.top;
        return {
          top: offsetTop + elRect.top * scaleY,
          bottom: offsetTop + elRect.bottom * scaleY,
        };
      }
    } catch {
      // Ignore cross-origin or detached iframe access and fall back below.
    }
  }

  const inlineRect = pickVisibleRect(stage);
  return inlineRect
    ? { top: inlineRect.top - stageRect.top, bottom: inlineRect.bottom - stageRect.top }
    : null;
}

function resolveDefaultDockSide(
  stage: HTMLElement,
  dock: HTMLElement,
  target: CheckoutStudioTarget | null,
): DockDefaultSide {
  if (!target) return "bottom";
  const stageHeight = stage.clientHeight;
  const rect = stageHeight > 0 ? measureTargetRectInStage(stage, target) : null;
  if (!rect) return studioTargets[target].preferTop ? "top" : "bottom";

  const dockHeight = dock.offsetHeight;
  const spaceY = Math.max(0, stageHeight - dockHeight);
  const overlapAt = (y: number) => {
    const top = clampDock(y, spaceY);
    return Math.max(0, Math.min(rect.bottom, top + dockHeight) - Math.max(rect.top, top));
  };
  const topOverlap = overlapAt(12);
  const bottomOverlap = overlapAt(spaceY - 12);
  if (topOverlap < bottomOverlap) return "top";
  const targetCenterY = (rect.top + rect.bottom) / 2;
  if (rect.top >= stageHeight * 0.55 && topOverlap === 0) return "top";
  if (targetCenterY >= stageHeight * 0.65 && topOverlap < bottomOverlap + 1) return "top";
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

  function place(point: Point | null, chooseSide = false) {
    const dock = dockRef.current;
    const stage = dock?.parentElement;
    if (!dock || !stage) return;
    if (!point && chooseSide) defaultSide.current = resolveDefaultDockSide(stage, dock, target);
    const { clientWidth, clientHeight } = stage;
    if (!clientWidth || !clientHeight) return;
    const spaceX = clientWidth - dock.offsetWidth;
    const spaceY = clientHeight - dock.offsetHeight;
    const defaultY = defaultSide.current === "top" ? 12 : spaceY - 12;
    const x = Math.round(clampDock(point?.x ?? spaceX / 2, spaceX));
    const y = Math.round(clampDock(point?.y ?? defaultY, spaceY));
    position.current = { x, y };
    dock.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    dock.dataset.dockSide = point ? "custom" : defaultSide.current;
  }

  useLayoutEffect(() => {
    const dock = dockRef.current;
    const stage = dock?.parentElement;
    if (!dock || !stage) return;
    place(preferred.current, true);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place(preferred.current));
    observer.observe(stage);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [target]);

  const move = (point: Point | null) => {
    place(point, true);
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

  const { title, inputs, choices } = studioTargets[target];
  const summary = display.checkout_summary_blocks;
  const payment = display.checkout_payment_blocks;
  const summaryIndex = summary.findIndex((block) => block === target);
  const paymentBlock = target === "pay_header" ? "header" : target;
  const inSummary = summaryIndex >= 0;
  const index = inSummary ? summaryIndex : payment.findIndex((block) => block === paymentBlock);
  const blockCount = inSummary ? summary.length : payment.length;

  const handleMove = (delta: -1 | 1) => {
    if (inSummary) {
      onPatch({ checkout_summary_blocks: moveBlock(summary, index, index + delta) });
    } else {
      onPatch({ checkout_payment_blocks: moveBlock(payment, index, index + delta) });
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
      aria-label={`画布快捷编辑：${title}`}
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
        <span className="truncate text-xs font-semibold">{title}</span>
        {index >= 0 && !disabled && (
          <div className="flex items-center">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={index === 0}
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
              disabled={index === blockCount - 1}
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
        {target === "instructions" && !display.checkout_show_payment_instructions ? (
          <Badge variant="secondary">自定义指引已隐藏，可在「内容」中开启</Badge>
        ) : inputs?.map(({ field, label, maxLength, placeholder, width }, i) => (
          <Input
            key={field}
            ref={i === 0 ? inlineInputRef : undefined}
            aria-label={label}
            value={display[field] ?? ""}
            disabled={disabled}
            maxLength={maxLength}
            placeholder={placeholder}
            className={cn("h-8 grow text-xs", width)}
            onKeyDown={handleInlineKeyDown}
            onChange={(event) => {
              const text = event.target.value;
              onPatch({ [field]: field === "checkout_name" ? text : text || null });
            }}
          />
        ))}
        {choices?.map(({ field, label, options, labels }) => (
          <ToggleGroup
            key={field}
            size="sm"
            spacing={1}
            aria-label={label}
            disabled={disabled}
            value={[display[field]]}
            onValueChange={([next]) => {
              if (next && options.includes(next)) onPatch({ [field]: next });
            }}
            className="shrink-0 bg-muted/70 p-0.5"
          >
            {options.map((option) => (
              <ToggleGroupItem
                key={option}
                value={option}
                title={`${label} · ${labels[option]}`}
                className="min-w-7 px-1.5 text-xs data-pressed:bg-background data-pressed:text-foreground data-pressed:shadow-xs"
              >
                {labels[option]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ))}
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
