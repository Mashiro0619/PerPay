import { useId, useRef, useState, type ReactNode } from "react";
import { refreshOperationalData } from "@/api/client";
import { useOperationKey } from "@/lib/idempotency";
import { operationReasonError, useFixedOperation } from "@/lib/fixed-operation";
import { ErrorNotice } from "@/components/request-state";
import { OperationRecoveryNotice } from "@/components/operation-recovery-notice";
import { OperationNavigationDialog } from "@/components/operation-navigation-dialog";
import { useOperationNavigation } from "@/drafts";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldDescription,
  FieldError,
} from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/admin-dialog";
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
  finalFocus,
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
  // The evidence being confirmed must not silently change under an open dialog.
  const [snapshot] = useState(() => ({
    title,
    intent,
    description,
    action,
    reasonRequired,
    quickReasons,
    children,
    execute,
  }));
  const [reason, setReason] = useState("");
  const [reasonEdited, setReasonEdited] = useState(false);
  const [validation, setValidation] = useState<string | null>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const reasonId = useId();
  const operationKey = useOperationKey();
  const mutation = useFixedOperation({
    execute: (input: { reason: string; operationId: string }, signal) =>
      snapshot.execute(input.reason, input.operationId, signal),
    onSuccess,
  });
  const navigation = useOperationNavigation(
    mutation.isPending || !!mutation.recovery,
    () => mutation.isBusy() || !!mutation.recovery,
  );
  const needsRefresh = mutation.conflict || !!mutation.recovery;
  function close() {
    if (mutation.isBusy()) return;
    onClose();
    if (needsRefresh) void refreshOperationalData();
  }
  function submit() {
    if (mutation.isBusy() || mutation.conflict) return;
    if (mutation.recovery) {
      mutation.submit(mutation.recovery);
      return;
    }
    const error = operationReasonError(reason, {
      required: snapshot.reasonRequired,
    });
    setValidation(error);
    if (error) {
      reasonField.current?.focus();
      return;
    }
    mutation.submit({
      reason: reason.trim(),
      operationId: operationKey(reason.trim()),
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open, event) => {
        if (!open) {
          if (mutation.isBusy()) event.cancel();
          else close();
        }
      }}
    >
      <DialogContent
        ref={content}
        showCloseButton={!mutation.isPending}
        finalFocus={
          needsRefresh || navigation.blocked
            ? () =>
                document.getElementById("main-content") ??
                finalFocus?.() ??
                null
            : finalFocus
        }
      >
        <DialogHeader>
          <DialogTitle>{snapshot.title}</DialogTitle>
          <DialogDescription>{snapshot.description}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FieldGroup className="-mx-4 min-h-0 w-auto overflow-y-auto px-4 pb-1">
            {mutation.recovery && (
              <OperationRecoveryNotice
                operationId={mutation.recovery.operationId}
                conflict={mutation.conflict}
                error={mutation.error}
                focusOnError={!navigation.blocked}
              />
            )}
            {snapshot.children}
            <Field data-invalid={!!validation} data-disabled={mutation.isPending || undefined}>
              <FieldLabel htmlFor={reasonId}>
                {snapshot.reasonRequired ? "操作理由" : "操作理由（可选）"}
              </FieldLabel>
              <Textarea
                ref={reasonField}
                id={reasonId}
                name="reason"
                required={snapshot.reasonRequired}
                maxLength={500}
                rows={3}
                value={reason}
                disabled={mutation.isPending}
                readOnly={!!mutation.recovery}
                aria-invalid={!!validation}
                aria-describedby={
                  mutation.recovery || validation ? hintId : undefined
                }
                onBlur={() => {
                  if (!reasonEdited || mutation.recovery || mutation.conflict) return;
                  setValidation(
                    operationReasonError(reason, {
                      required: snapshot.reasonRequired,
                    }),
                  );
                }}
                onChange={(event) => {
                  if (mutation.isBusy() || mutation.recovery) return;
                  setReasonEdited(true);
                  setReason(event.target.value);
                  setValidation(null);
                  if (!mutation.conflict) mutation.reset();
                }}
              />
              {!mutation.recovery && !mutation.conflict && snapshot.quickReasons && snapshot.quickReasons.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="快捷填写操作理由">
                  {snapshot.quickReasons.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() => {
                        if (mutation.isBusy() || mutation.recovery || mutation.conflict) return;
                        setReasonEdited(true);
                        setReason(preset);
                        setValidation(null);
                        mutation.reset();
                      }}
                    >
                      {preset}
                    </Button>
                  ))}
                </div>
              )}
              {mutation.recovery ? (
                <FieldDescription id={hintId}>
                  重试沿用原理由与证据。
                </FieldDescription>
              ) : (
                validation && <FieldError id={hintId}>{validation}</FieldError>
              )}
            </Field>
            {!mutation.recovery && <ErrorNotice error={mutation.error} />}
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={mutation.isPending}
            >
              {needsRefresh ? "关闭并刷新" : "取消"}
            </Button>
            {!mutation.conflict && (
              <Button
                type="submit"
                variant={snapshot.intent}
                disabled={mutation.isPending}
              >
                {mutation.isPending && (
                  <Spinner aria-hidden="true" data-icon="inline-start" />
                )}
                {mutation.recovery ? "重试上一次操作" : snapshot.action}
              </Button>
            )}
          </DialogFooter>
        </form>
        <OperationNavigationDialog
          navigation={navigation}
          operationId={mutation.submitted?.operationId}
          pending={mutation.isPending}
          finalFocus={() => content.current}
          onLeave={() => {
            mutation.stopWaiting();
            void refreshOperationalData();
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
