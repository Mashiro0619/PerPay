import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ButtonBusyContent } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

export function ConfirmDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  description,
  summary,
  children,
  confirmLabel = "确认",
  cancelLabel = "取消",
  destructive = false,
  pending = false,
  confirmDisabled = false,
  reasonLabel,
  reasonPlaceholder = "填写操作说明…",
  reasonRequired = false,
  reasonMaxLength = 500,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  title: string;
  description: string;
  summary?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  confirmDisabled?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  reasonRequired?: boolean;
  reasonMaxLength?: number;
  onConfirm: (reason: string) => void | Promise<void>;
}) {
  const reasonId = useId();
  const reason = useRef<HTMLTextAreaElement>(null);
  const [blank, setBlank] = useState<boolean>();
  const invalid = reasonRequired && blank === true;

  // A new confirmation can open while the previous exit animation is still running.
  useLayoutEffect(() => {
    if (!open) return;
    if (reason.current) reason.current.value = "";
    setBlank(undefined);
  }, [open, reasonLabel]);

  function handleConfirm() {
    if (!open) return;
    const text = reason.current?.value.trim() ?? "";
    if (reasonLabel && reasonRequired && !text) {
      setBlank(true);
      return;
    }
    void Promise.resolve(onConfirm(text)).catch(() => undefined);
  }

  return (
    <AlertDialog
      open={open}
      onOpenChangeComplete={onOpenChangeComplete}
      onOpenChange={(next) => !pending && onOpenChange(next)}
    >
      <AlertDialogContent className="data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {summary && (
          <div className="flex max-h-[26dvh] min-w-0 flex-col gap-1 overflow-y-auto rounded-lg bg-muted/60 px-3 py-2 text-sm tabular-nums wrap-anywhere">
            {summary}
          </div>
        )}
        {children}
        {reasonLabel && (
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={reasonId}>
              {reasonLabel}
              {reasonRequired ? " *" : "（可选）"}
            </FieldLabel>
            <Textarea
              id={reasonId}
              rows={3}
              maxLength={reasonMaxLength}
              ref={reason}
              onChange={(event) => {
                if (blank !== undefined) setBlank(!event.target.value.trim());
              }}
              onBlur={(event) => setBlank(!event.target.value.trim())}
              placeholder={reasonPlaceholder}
              aria-invalid={invalid || undefined}
              disabled={pending}
            />
            {invalid && <FieldError>请填写操作原因后再继续。</FieldError>}
          </Field>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={pending || confirmDisabled}
            onClick={handleConfirm}
          >
            <ButtonBusyContent pending={pending}>{confirmLabel}</ButtonBusyContent>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
