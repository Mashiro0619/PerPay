import { useId } from "react";
import {
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  isCheckoutDesktopLayout,
  type CheckoutDesktopLayout,
} from "../../../src/shared/checkout-display";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldTitle,
} from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

const LAYOUT_DESCRIPTIONS: Readonly<Record<CheckoutDesktopLayout, string>> = {
  split: "左账单右扫码",
  card: "灰底悬浮双栏",
  compact: "单栏紧致小票",
};

function LayoutThumbnail({ layout }: { layout: CheckoutDesktopLayout }) {
  if (layout === "split") {
    return (
      <span
        className="checkout-layout-thumb checkout-layout-thumb-split"
        aria-hidden="true"
      >
        <span className="checkout-layout-thumb-pane">
          <span className="checkout-layout-thumb-dot" />
          <span className="checkout-layout-thumb-lines">
            <span className="checkout-layout-thumb-line w-3/4" />
            <span className="checkout-layout-thumb-line w-1/2" />
          </span>
          <span className="checkout-layout-thumb-line w-2/3 opacity-60" />
        </span>
        <span className="checkout-layout-thumb-stage">
          <span className="checkout-layout-thumb-pill ml-auto" />
          <span className="checkout-layout-thumb-qr" />
          <span className="checkout-layout-thumb-btn" />
        </span>
      </span>
    );
  }
  if (layout === "card") {
    return (
      <span
        className="checkout-layout-thumb checkout-layout-thumb-canvas"
        aria-hidden="true"
      >
        <span className="checkout-layout-thumb-card-two">
          <span className="checkout-layout-thumb-topbar">
            <span className="checkout-layout-thumb-dot" />
            <span className="checkout-layout-thumb-pill" />
          </span>
          <span className="checkout-layout-thumb-card-grid">
            <span className="checkout-layout-thumb-pane p-1">
              <span className="checkout-layout-thumb-line w-4/5" />
              <span className="checkout-layout-thumb-line w-3/5" />
            </span>
            <span className="checkout-layout-thumb-stage p-1">
              <span className="checkout-layout-thumb-qr checkout-layout-thumb-qr-sm" />
              <span className="checkout-layout-thumb-btn" />
            </span>
          </span>
        </span>
      </span>
    );
  }
  return (
    <span
      className="checkout-layout-thumb checkout-layout-thumb-canvas"
      aria-hidden="true"
    >
      <span className="checkout-layout-thumb-compact-card">
        <span className="checkout-layout-thumb-qr checkout-layout-thumb-qr-sm" />
        <span className="checkout-layout-thumb-btn" />
        <span className="checkout-layout-thumb-receipt" />
      </span>
    </span>
  );
}

export function CheckoutDesktopLayoutPicker({
  value,
  onChange,
  disabled = false,
  error,
  active = false,
  onHoverChange,
  onFocus,
}: {
  value: CheckoutDesktopLayout;
  onChange: (layout: CheckoutDesktopLayout) => void;
  disabled?: boolean;
  error?: string | undefined;
  active?: boolean;
  onHoverChange?: (hovering: boolean) => void;
  onFocus?: () => void;
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const describedBy =
    [hintId, error ? errorId : ""].filter(Boolean).join(" ") || undefined;

  return (
    <Field
      data-invalid={!!error}
      data-disabled={disabled || undefined}
      className={cn(
        "checkout-layout-picker min-w-0 gap-2",
        active && "checkout-studio-row-active rounded-xl p-1.5 -m-1.5",
      )}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <FieldTitle id={labelId} className="text-xs font-medium text-foreground">
          桌面端版式
        </FieldTitle>
        <span className="text-[0.6875rem] text-muted-foreground">
          仅影响电脑端，手机端自动适配
        </span>
      </div>
      <ToggleGroup
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={Boolean(error) || undefined}
        disabled={disabled}
        value={[value]}
        onValueChange={(next) => {
          const picked = next[0];
          if (!disabled && isCheckoutDesktopLayout(picked) && picked !== value) {
            onFocus?.();
            onChange(picked);
          }
        }}
        className="grid w-full grid-cols-3 gap-2"
        data-desktop-layout-picker
      >
        {CHECKOUT_DESKTOP_LAYOUTS.map((layout) => {
          const selected = value === layout;
          return (
            <ToggleGroupItem
              key={layout}
              value={layout}
              disabled={disabled}
              aria-invalid={selected && Boolean(error) ? true : undefined}
              aria-describedby={describedBy}
              data-desktop-layout-option={layout}
              data-selected={selected || undefined}
              data-studio-control={selected ? "checkout_desktop_layout" : undefined}
              onFocus={onFocus}
              className={cn(
                "checkout-layout-option group flex h-auto min-h-0 min-w-0 flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-xl border p-2 text-left font-normal transition-colors",
                selected
                  ? "border-foreground/50 bg-accent/60 text-foreground shadow-xs hover:bg-accent/70 aria-pressed:bg-accent/60"
                  : "border-border bg-background/70 text-muted-foreground hover:border-foreground/25 hover:bg-muted/40 hover:text-foreground",
              )}
            >
              <LayoutThumbnail layout={layout} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center justify-between gap-1 text-xs font-medium text-foreground">
                  <span className="truncate">
                    {CHECKOUT_DESKTOP_LAYOUT_LABELS[layout]}
                  </span>
                </span>
                <span className="line-clamp-2 text-[0.6875rem] leading-snug text-muted-foreground">
                  {LAYOUT_DESCRIPTIONS[layout]}
                </span>
              </span>
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <FieldDescription id={hintId} className="sr-only">
        选择电脑端公开收银台版式：全屏分屏、聚焦双栏卡或居中单栏。
      </FieldDescription>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}
