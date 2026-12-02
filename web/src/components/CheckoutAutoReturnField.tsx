import { useEffect, useId, useState } from "react";
import { Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_AUTO_RETURN_PRESETS,
} from "../../../src/shared/checkout-display";

export function CheckoutAutoReturnField({
  value,
  disabled,
  error,
  active,
  showIcon = false,
  onHoverChange,
  onFocus,
  onChange,
}: {
  value: number | null;
  disabled?: boolean;
  error?: string;
  active?: boolean;
  showIcon?: boolean;
  onHoverChange?: (hovering: boolean) => void;
  onFocus?: () => void;
  onChange: (next: number | null) => void;
}) {
  const fieldId = useId();
  const enabled = value !== null;
  const [draftText, setDraftText] = useState(() =>
    value === null ? "" : String(value),
  );
  useEffect(() => {
    setDraftText(value === null ? "" : String(value));
  }, [value]);
  const switchId = `${fieldId}-switch`;
  const inputId = `${fieldId}-seconds`;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const describedBy = [hintId, error && errorId].filter(Boolean).join(" ");

  function commitDraft() {
    if (value === null) return;
    const trimmed = draftText.trim();
    if (!trimmed) {
      setDraftText(String(value));
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) {
      setDraftText(String(value));
      return;
    }
    const clamped = Math.min(
      CHECKOUT_AUTO_RETURN_MAX_SECONDS,
      Math.max(CHECKOUT_AUTO_RETURN_MIN_SECONDS, parsed),
    );
    setDraftText(String(clamped));
    if (clamped !== value) onChange(clamped);
  }

  return (
    <div
      className={cn(
        "settings-display-section-row flex-col items-stretch! gap-2.5!",
        showIcon && "checkout-studio-module-row",
        active && "checkout-studio-row-active",
      )}
      data-checked={enabled || undefined}
      data-invalid={!!error || undefined}
      data-disabled={disabled || undefined}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
    >
      <div className="flex items-center gap-3">
        {showIcon && (
          <span className="checkout-studio-module-icon" aria-hidden="true">
            <Timer className="size-4" />
          </span>
        )}
        <div className="settings-display-section-copy">
          <FieldLabel htmlFor={switchId} className="settings-display-section-label">
            付款成功后自动返回商家
          </FieldLabel>
          <FieldDescription id={hintId} className="settings-display-section-desc">
            仅在订单含返回链接且付款成功时倒计时跳转，买家可随时取消。
          </FieldDescription>
        </div>
        <Switch
          id={switchId}
          data-studio-control={!enabled ? "checkout_auto_return_seconds" : undefined}
          disabled={disabled}
          checked={enabled}
          aria-invalid={(!enabled && !!error) || undefined}
          aria-describedby={describedBy}
          onFocus={onFocus}
          onCheckedChange={(checked) => {
            onChange(checked ? 5 : null);
          }}
        />
      </div>

      {enabled && (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="自动返回快捷秒数"
            >
              {CHECKOUT_AUTO_RETURN_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="xs"
                  variant={value === preset ? "default" : "outline"}
                  disabled={disabled}
                  onFocus={onFocus}
                  onClick={() => onChange(preset)}
                >
                  {preset} 秒
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <FieldLabel
                htmlFor={inputId}
                className="text-xs font-normal text-muted-foreground"
              >
                自定义
              </FieldLabel>
              <Input
                id={inputId}
                type="text"
                inputMode="numeric"
                className="h-7 w-18 text-right tabular-nums"
                data-studio-control="checkout_auto_return_seconds"
                disabled={disabled}
                aria-invalid={!!error || undefined}
                aria-describedby={describedBy}
                value={draftText}
                onFocus={onFocus}
                onBlur={commitDraft}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    if (draftText.trim() !== String(value)) {
                      event.preventDefault();
                    }
                    commitDraft();
                  }
                }}
                onChange={(event) => {
                  const raw = event.target.value;
                  if (raw !== "" && !/^\d{0,3}$/.test(raw)) return;
                  setDraftText(raw);
                  if (raw === "") return;
                  const parsed = Number.parseInt(raw, 10);
                  if (
                    Number.isSafeInteger(parsed) &&
                    parsed >= CHECKOUT_AUTO_RETURN_MIN_SECONDS &&
                    parsed <= CHECKOUT_AUTO_RETURN_MAX_SECONDS
                  ) {
                    onChange(parsed);
                  }
                }}
              />
              <span className="text-xs text-muted-foreground">秒</span>
            </div>
          </div>
          {error && <FieldError id={errorId}>{error}</FieldError>}
        </div>
      )}
      {!enabled && error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}
