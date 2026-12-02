import { useId } from "react";
import { Check } from "lucide-react";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldTitle,
} from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_BRAND_ACCENT_LABELS,
  isCheckoutBrandAccent,
  type CheckoutBrandAccent,
} from "../../../src/shared/checkout-display";

export function CheckoutBrandAccentPicker({
  value,
  disabled,
  error,
  active,
  onFocus,
  onChange,
}: {
  value: CheckoutBrandAccent;
  disabled?: boolean;
  error?: string;
  active?: boolean;
  onFocus?: () => void;
  onChange: (next: CheckoutBrandAccent) => void;
}) {
  const groupId = useId();
  const hintId = `${groupId}-hint`;
  const errorId = `${groupId}-error`;
  const describedBy = [hintId, error && errorId].filter(Boolean).join(" ");

  return (
    <Field
      data-invalid={!!error}
      data-disabled={disabled || undefined}
      className={cn(
        "checkout-studio-field",
        active && "checkout-studio-field-active",
      )}
    >
      <FieldTitle id={groupId}>品牌强调色</FieldTitle>
      <ToggleGroup
        aria-labelledby={groupId}
        aria-describedby={describedBy}
        aria-invalid={!!error || undefined}
        disabled={disabled}
        value={[value]}
        onValueChange={(next) => {
          const picked = next[0];
          if (!disabled && isCheckoutBrandAccent(picked) && picked !== value) {
            onFocus?.();
            onChange(picked);
          }
        }}
        className="grid w-full grid-cols-4 gap-2 sm:grid-cols-4"
      >
        {CHECKOUT_BRAND_ACCENTS.map((accent) => {
          const selected = value === accent;
          return (
            <ToggleGroupItem
              key={accent}
              value={accent}
              disabled={disabled}
              aria-invalid={selected && !!error ? true : undefined}
              aria-describedby={describedBy}
              data-studio-control={selected ? "checkout_brand_accent" : undefined}
              data-accent-option={accent}
              data-selected={selected || undefined}
              className={cn(
                "checkout-accent-option h-auto min-h-0 flex-col items-center gap-1.5 rounded-lg border px-2 py-2 text-xs transition-colors",
                selected
                  ? "border-foreground bg-muted/65 font-medium text-foreground hover:bg-muted/75 aria-pressed:bg-muted/65"
                  : "border-border/80 bg-card font-normal text-muted-foreground hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground",
              )}
              onFocus={onFocus}
            >
              <span
                className="checkout-accent-swatch inline-flex size-5 items-center justify-center rounded-full"
                data-accent-swatch={accent}
                aria-hidden="true"
              >
                {selected && <Check className="size-3 stroke-[2.75]" />}
              </span>
              <span className="truncate leading-none">
                {CHECKOUT_BRAND_ACCENT_LABELS[accent]}
              </span>
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <FieldDescription id={hintId}>
        作用于收银台主操作按钮与聚焦轮廓，全部预设均通过浅色与深色模式 WCAG AA 对比度校验。
      </FieldDescription>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}
