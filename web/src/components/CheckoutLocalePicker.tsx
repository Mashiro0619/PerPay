import { useId } from "react";
import { Globe } from "lucide-react";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldTitle,
} from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_LOCALE_LABELS,
  CHECKOUT_LOCALES,
  isCheckoutLocale,
  type CheckoutLocale,
} from "../../../src/shared/checkout-i18n";

export function CheckoutLocalePicker({
  value,
  disabled,
  error,
  active,
  onFocus,
  onChange,
}: {
  value: CheckoutLocale;
  disabled?: boolean;
  error?: string;
  active?: boolean;
  onFocus?: () => void;
  onChange: (next: CheckoutLocale) => void;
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
      <FieldTitle id={groupId} className="inline-flex items-center gap-1.5">
        <Globe className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span>收银台语言</span>
      </FieldTitle>
      <ToggleGroup
        aria-labelledby={groupId}
        aria-describedby={describedBy}
        aria-invalid={!!error || undefined}
        disabled={disabled}
        value={[value]}
        onValueChange={(next) => {
          const picked = next[0];
          if (!disabled && isCheckoutLocale(picked) && picked !== value) {
            onFocus?.();
            onChange(picked);
          }
        }}
        className="grid w-full grid-cols-2 gap-2"
      >
        {CHECKOUT_LOCALES.map((locale) => {
          const selected = value === locale;
          return (
            <ToggleGroupItem
              key={locale}
              value={locale}
              disabled={disabled}
              aria-invalid={selected && !!error ? true : undefined}
              aria-describedby={describedBy}
              data-studio-control={selected ? "checkout_locale" : undefined}
              data-locale-option={locale}
              data-selected={selected || undefined}
              className={cn(
                "h-auto min-h-0 items-center justify-center rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors",
                selected
                  ? "border-foreground bg-muted/65 text-foreground hover:bg-muted/75 aria-pressed:bg-muted/65"
                  : "border-border/80 bg-card text-muted-foreground hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground",
              )}
              onFocus={onFocus}
            >
              {CHECKOUT_LOCALE_LABELS[locale]}
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      <FieldDescription id={hintId}>
        选“跟随买家浏览器”时自动匹配简体中文、繁體中文或 English（其他语言默认回退 English）；自定义文案将优先于内置翻译显示。
      </FieldDescription>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}
