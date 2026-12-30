import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Input } from "@/components/ui/input";

// Keep the exact text while typing, including an empty field or a partial
// decimal. Outside an edit the owning form supplies the displayed value.
export function useNumberInput<T extends number | null>(
  value: T,
  commit: (next: T) => void,
  parse: (raw: string, final: boolean) => T | undefined,
) {
  const [text, setText] = useState(() => String(value ?? ""));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(value ?? ""));
  }, [value]);

  return {
    value: text,
    onFocus() {
      focused.current = true;
    },
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const raw = event.currentTarget.value;
      setText(raw);
      const next = parse(raw, false);
      if (next !== undefined) commit(next);
    },
    onBlur() {
      focused.current = false;
      const next = parse(text, true);
      if (next === undefined) return;
      setText(String(next ?? ""));
      if (next !== value) commit(next);
    },
  };
}

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

export function IntegerInput({
  value,
  min,
  max,
  fallback = value,
  className = "tabular-nums",
  onCommit,
  ...props
}: {
  id?: string;
  value: number;
  min: number;
  max: number;
  fallback?: number;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
  onCommit: (next: number) => void;
}) {
  const input = useNumberInput(value, onCommit, (raw, final) => {
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n)) return final ? fallback : undefined;
    return clamp(Math.round(n), min, max);
  });

  return <Input type="number" min={min} max={max} className={className} {...props} {...input} />;
}
