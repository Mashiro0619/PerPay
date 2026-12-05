import { useId, useRef, useState, type ReactNode } from "react";
import { refreshOperationalData } from "@/api/client";
import { useOperationNavigation } from "@/drafts";
import { operationReasonError, useFixedOperation } from "@/lib/fixed-operation";
import { useOperationKey } from "@/lib/idempotency";
import { OperationNavigationDialog } from "@/components/operation-navigation-dialog";
import { OperationRecoveryNotice } from "@/components/operation-recovery-notice";
import { ErrorNotice } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

export function ReasonDialog<Output>({
  title,
  intent = "default",
  description,
  action,
  reasonRequired = true,
  quickReasons,
  children,
  execute,
  onClose,
  onSuccess,
}: {
  title: string;
  intent?: "default" | "destructive";
  description: string;
  action: string;
  reasonRequired?: boolean;
  quickReasons?: readonly string[] | undefined;
  children?: ReactNode;
  execute: (
    reason: string,
    operationId: string,
    signal?: AbortSignal,
  ) => Promise<Output>;
  onClose: () => void;
  onSuccess: (value: Output) => void;
  finalFocus?: (() => HTMLElement | null) | undefined;
}) {
  const [snapshot] = useState(() => ({
    title,
    intent,
    description,
    action,
    reasonRequired,
    quickReasons,
    children,
  }));
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const completed = useRef(false);
  const id = useId();
  const key = useOperationKey();
  const field = useRef<HTMLTextAreaElement>(null);

  const operation = useFixedOperation({
    execute: (
      input: { operation_id: string; reason: string },
      signal,
    ) => execute(input.reason, input.operation_id, signal),
    onSuccess: (value) => {
      completed.current = true;
      onClose();
      onSuccess(value);
    },
  });

  const navigation = useOperationNavigation(
    operation.isPending || !!operation.recovery,
    () => !completed.current && (operation.isBusy() || !!operation.recovery),
  );

  function closeWithCleanup() {
    if (operation.isPending) return;
    if (operation.error) void refreshOperationalData();
    onClose();
  }

  function submit() {
    if (operation.recovery) {
      operation.submit(operation.recovery);
      return;
    }
    const validation = operationReasonError(reason, {
      required: snapshot.reasonRequired,
    });
    if (validation) {
      setValidationError(validation);
      field.current?.focus();
      return;
    }
    setValidationError(null);
    const trimmed = reason.trim();
    operation.submit({
      operation_id: key({ reason: trimmed }),
      reason: trimmed,
    });
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) closeWithCleanup();
        }}
      >
        <DialogContent className="sm:max-w-lg" showCloseButton={!operation.isPending}>
          <DialogHeader>
            <DialogTitle>{snapshot.title}</DialogTitle>
            <DialogDescription>{snapshot.description}</DialogDescription>
          </DialogHeader>
          <form
            id={id}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <FieldGroup>
              {snapshot.children}
              {operation.recovery && (
                <OperationRecoveryNotice
                  operationId={operation.recovery.operation_id}
                  conflict={operation.conflict}
                  error={operation.error}
                  focusOnError={!navigation.blocked}
                />
              )}
              <Field data-invalid={!!validationError}>
                <FieldLabel htmlFor={id + "-reason"}>
                  {snapshot.reasonRequired ? (
                    <>
                      <span>处理说明</span>
                      <span aria-hidden="true" className="text-destructive">*</span>
                    </>
                  ) : (
                    "处理备注（选填）"
                  )}
                </FieldLabel>
                {snapshot.quickReasons &&
                  snapshot.quickReasons.length > 0 &&
                  !operation.recovery && (
                    <div className="flex flex-wrap gap-1.5">
                      {snapshot.quickReasons.map((preset) => (
                        <Button
                          key={preset}
                          type="button"
                          variant="outline"
                          size="xs"
                          className="max-md:min-h-8 max-md:px-2.5 max-md:text-xs"
                          disabled={operation.isPending}
                          onClick={() => {
                            setReason(preset);
                            setValidationError(null);
                          }}
                        >
                          {preset}
                        </Button>
                      ))}
                    </div>
                  )}
                <Textarea
                  ref={field}
                  id={id + "-reason"}
                  rows={3}
                  maxLength={500}
                  value={reason}
                  aria-invalid={Boolean(validationError)}
                  aria-required={snapshot.reasonRequired || undefined}
                  aria-describedby={validationError ? id + "-reason-error" : undefined}
                  readOnly={!!operation.recovery}
                  disabled={operation.isPending}
                  placeholder={
                    snapshot.reasonRequired
                      ? "简要说明本次人工干预的依据，将记入安全审计日志…"
                      : "选填说明…"
                  }
                  onChange={(event) => {
                    setReason(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                />
                <FieldDescription>记录在订单动态与系统安全审计中。</FieldDescription>
                {validationError && (
                  <FieldError id={id + "-reason-error"}>{validationError}</FieldError>
                )}
              </Field>
              <ErrorNotice error={operation.error} />
            </FieldGroup>
          </form>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={operation.isPending}
              onClick={closeWithCleanup}
            >
              {operation.recovery ? "稍后确认" : "取消"}
            </Button>
            <Button
              type="submit"
              form={id}
              variant={snapshot.intent === "destructive" ? "destructive" : "default"}
              disabled={operation.isPending}
            >
              {operation.isPending && <Spinner data-icon="inline-start" />}
              {operation.recovery ? "确认上次执行结果" : snapshot.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <OperationNavigationDialog
        navigation={navigation}
        operationId={operation.submitted?.operation_id}
        pending={operation.isPending}
        finalFocus={() => field.current}
        onLeave={() => {
          operation.stopWaiting();
          onClose();
        }}
      />
    </>
  );
}
