import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useMutation } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ClipboardList,
  Link2,
  ReceiptText,
} from "lucide-react";
import { ApiError, result } from "@/api/client";
import { useOperationNavigation } from "@/drafts";
import { operationReasonError, useFixedOperation } from "@/lib/fixed-operation";
import { dateTime, money } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { label } from "@/lib/labels";
import { refreshFinancialRecords } from "@/lib/record-refresh";
import { cn } from "@/lib/utils";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
import { CopyableText } from "@/components/admin/page-shell";
import { OrderStatusPill, StatusPill } from "@/components/admin/status-pill";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import { statusLabel } from "@/components/business-status";
import { orderCheckoutEnd } from "@/components/detail/EvidenceParts";
import { ManualCandidatePicker } from "@/components/detail/ManualCandidatePicker";
import { OperationNavigationDialog } from "@/components/operation-navigation-dialog";
import { OperationRecoveryNotice } from "@/components/operation-recovery-notice";
import { ErrorNotice } from "@/components/request-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

const NORMAL_QUICK_REASONS = [
  "超时迟付人工补录确认",
  "金额尾数偏差已核实",
  "付款人与备注线下核对一致",
] as const;

const DISPUTED_QUICK_REASONS = [
  "撤销后重新核对付款凭证一致",
  "多收/少收金额已与买家确认",
  "替换关联正确的支付宝入账流水",
] as const;

type WizardStep = {
  id: "orders" | "ledger-entries" | "confirm";
  label: string;
  shortLabel?: string;
};

function EvidenceRow({
  label: rowLabel,
  value,
  mono = false,
  copyValue,
  hint,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copyValue?: string;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 py-1.5 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="shrink-0 text-[11px] text-muted-foreground">{rowLabel}</span>
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center justify-end text-right text-foreground",
            mono ? "font-mono text-[11px]" : "text-xs font-medium",
          )}
        >
          {copyValue ? (
            <CopyableText
              value={copyValue}
              label={`复制${rowLabel}`}
              align="right"
              className={mono ? undefined : "font-medium"}
            >
              {value}
            </CopyableText>
          ) : (
            <span className="min-w-0 truncate" title={value}>
              {value}
            </span>
          )}
        </div>
      </div>
      {hint && (
        <span className="truncate text-right font-mono text-[10px] text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  );
}

export function FinancialDialog({
  initialOrderId = "",
  initialLedgerId = "",
  lockContext = false,
  orderLabel,
  ledgerLabel,
  orderSubtitle,
  ledgerSubtitle,
  orderAmountCents = null,
  ledgerAmountCents = null,
  isDisputed = false,
  onClose,
  onSuccess,
  finalFocus,
}: {
  initialOrderId?: string;
  initialLedgerId?: string;
  lockContext?: boolean;
  orderLabel?: string | undefined;
  ledgerLabel?: string | undefined;
  orderSubtitle?: string | undefined;
  ledgerSubtitle?: string | undefined;
  orderAmountCents?: number | null | undefined;
  ledgerAmountCents?: number | null | undefined;
  isDisputed?: boolean | undefined;
  onClose: () => void;
  onSuccess: () => void;
  finalFocus?: (() => HTMLElement | null) | undefined;
}) {
  const api = useWorkspaceApi();
  const { clientId } = useWorkspace();
  const [context] = useState(() => ({
    initialOrderId,
    initialLedgerId,
    lockContext,
    orderLabel,
    ledgerLabel,
  }));
  const [orderId, setOrderId] = useState(initialOrderId);
  const [ledgerId, setLedgerId] = useState(initialLedgerId);
  const [reason, setReason] = useState("");
  const [orderTitle, setOrderTitle] = useState(orderLabel ?? "当前订单");
  const [orderSub, setOrderSub] = useState(orderSubtitle ?? "");
  const [orderAmount, setOrderAmount] = useState<number | null>(orderAmountCents);
  const [ledgerTitle, setLedgerTitle] = useState(ledgerLabel ?? "当前流水");
  const [ledgerSub, setLedgerSub] = useState(ledgerSubtitle ?? "");
  const [ledgerAmount, setLedgerAmount] = useState<number | null>(ledgerAmountCents);
  const [selecting, setSelecting] = useState<"orders" | "ledger-entries" | null>(
    initialOrderId && initialLedgerId
      ? null
      : initialOrderId
        ? "ledger-entries"
        : "orders",
  );
  const [stepDirection, setStepDirection] = useState<"initial" | "forward" | "back">("initial");

  const key = useOperationKey();
  const [validation, setValidation] = useState<string | null>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const previewController = useRef<AbortController | null>(null);
  const recheckedConflict = useRef(false);

  const preview = useMutation({
    networkMode: "always",
    mutationFn: async (input: {
      orderId: string;
      ledgerId: string;
      signal: AbortSignal;
    }) => {
      const [order, ledger] = await Promise.all([
        result(
          api.getAdministratorOrder({
            path: { orderId: input.orderId },
            signal: input.signal,
          }),
        ),
        result(
          clientId
            ? api.siteGetReconciliationLedgerEntry({
                path: { clientId, ledgerEntryId: input.ledgerId },
                query: { order_id: input.orderId },
                signal: input.signal,
              })
            : api.getReconciliationLedgerEntry({
                path: { ledgerEntryId: input.ledgerId },
                signal: input.signal,
              }),
        ),
      ]);
      if (input.signal.aborted) {
        throw new DOMException("Evidence read aborted", "AbortError");
      }
      return { order: order.data, ledger: ledger.data };
    },
  });

  const readEvidence = useCallback(
    (nextOrderId: string, nextLedgerId: string) => {
      previewController.current?.abort();
      const operation = new AbortController();
      previewController.current = operation;
      preview.mutate({
        orderId: nextOrderId.trim(),
        ledgerId: nextLedgerId.trim(),
        signal: operation.signal,
      });
    },
    [preview.mutate],
  );

  useEffect(() => {
    if (context.initialOrderId && context.initialLedgerId) {
      readEvidence(context.initialOrderId, context.initialLedgerId);
    }
    return () => {
      previewController.current?.abort();
    };
  }, [context, readEvidence]);

  const save = useFixedOperation({
    execute: (
      body: {
        order_id: string;
        ledger_entry_id: string;
        reason: string | null;
        financial_operation_id: string;
      },
      signal,
    ) => result(api.createManualSettlement({ body, signal })),
    onSuccess: () => {
      void refreshFinancialRecords();
      onSuccess();
    },
  });

  const navigation = useOperationNavigation(
    save.isPending || !!save.recovery,
    () => save.isBusy() || !!save.recovery,
  );

  const busy = preview.isPending || save.isPending;
  const stale =
    !save.recovery &&
    save.error instanceof ApiError &&
    save.error.code === "match_state_conflict";
  const needsRefresh =
    save.conflict || !!save.recovery || recheckedConflict.current;
  const directionValid = preview.data?.ledger.direction === "CREDIT";
  const disputed = preview.data
    ? preview.data.order.payment.status === "DISPUTED"
    : Boolean(isDisputed);
  const refunded =
    !!preview.data?.order.refund_mark.marked ||
    (!!preview.data && preview.data.order.refund.status !== "NONE");
  const stateValid =
    !!preview.data &&
    !refunded &&
    ((preview.data.order.payment.status === "UNPAID" &&
      preview.data.order.payment.basis === "NONE") ||
      preview.data.order.payment.status === "DISPUTED") &&
    ["UNALLOCATED", "CANDIDATE", "CONFLICT"].includes(preview.data.ledger.state);
  const canConfirm = directionValid && stateValid;

  const sameKnownAccount = Boolean(
    preview.data?.order.alipay_account_id &&
      preview.data.ledger.alipay_account_id &&
      preview.data.order.alipay_account_id === preview.data.ledger.alipay_account_id,
  );
  const accountMismatch = Boolean(
    preview.data?.order.alipay_account_id &&
      preview.data.ledger.alipay_account_id &&
      preview.data.order.alipay_account_id !== preview.data.ledger.alipay_account_id,
  );
  const showAccountIds = Boolean(
    accountMismatch &&
      (preview.data?.order.alipay_account_name || "支付宝账号") ===
        (preview.data?.ledger.alipay_account_name || "支付宝账号"),
  );

  const amountDiff = preview.data
    ? preview.data.ledger.amount_cents - preview.data.order.payable_amount_cents
    : 0;
  const ledgerConflict = preview.data?.ledger.state === "CONFLICT";
  const reasonRequired = disputed || amountDiff !== 0 || ledgerConflict;
  const checkoutEnd = preview.data ? orderCheckoutEnd(preview.data.order) : null;
  const isLatePayment = Boolean(
    preview.data &&
      checkoutEnd &&
      Date.parse(preview.data.ledger.occurred_at) >= Date.parse(checkoutEnd.at),
  );

  // Build adaptive wizard step trail
  const lockedBoth = Boolean(
    context.lockContext && context.initialOrderId && context.initialLedgerId,
  );
  const lockedOrder = Boolean(
    context.lockContext && context.initialOrderId && !context.initialLedgerId,
  );
  const lockedLedger = Boolean(
    context.lockContext && context.initialLedgerId && !context.initialOrderId,
  );

  const steps: WizardStep[] = lockedBoth
    ? []
    : lockedOrder
      ? [
          { id: "ledger-entries", label: "选择收入流水", shortLabel: "选流水" },
          { id: "confirm", label: "核对并确认", shortLabel: "核对确认" },
        ]
      : lockedLedger
        ? [
            { id: "orders", label: "选择业务订单", shortLabel: "选订单" },
            { id: "confirm", label: "核对并确认", shortLabel: "核对确认" },
          ]
        : [
            { id: "orders", label: "选择业务订单", shortLabel: "选订单" },
            { id: "ledger-entries", label: "选择流水", shortLabel: "选流水" },
            { id: "confirm", label: "核对确认", shortLabel: "核对确认" },
          ];

  const activeStepId: WizardStep["id"] = selecting ?? "confirm";
  const activeStepIndex = steps.findIndex((step) => step.id === activeStepId);

  const canGoBack =
    !save.recovery &&
    !save.isPending &&
    !lockedBoth &&
    Boolean(
      preview.data ||
        preview.error ||
        (selecting === "ledger-entries" && !lockedOrder),
    );

  function close() {
    if (save.isBusy()) return;
    previewController.current?.abort();
    onClose();
    if (needsRefresh) void refreshFinancialRecords();
  }

  function resetPreview() {
    if (save.conflict) recheckedConflict.current = true;
    if (!save.reset()) return;
    preview.reset();
  }

  function goBack() {
    if (busy || save.isBusy() || save.recovery) return;
    previewController.current?.abort();
    resetPreview();
    setReason("");
    setValidation(null);
    setStepDirection("back");
    if (selecting === "ledger-entries") {
      setOrderId("");
      setOrderTitle("");
      setOrderSub("");
      setOrderAmount(null);
      setLedgerId("");
      setLedgerTitle("");
      setLedgerSub("");
      setLedgerAmount(null);
      setSelecting("orders");
    } else if (lockedLedger) {
      setOrderId("");
      setOrderTitle("");
      setOrderSub("");
      setOrderAmount(null);
      setSelecting("orders");
    } else {
      setLedgerId("");
      setLedgerTitle("");
      setLedgerSub("");
      setLedgerAmount(null);
      setSelecting("ledger-entries");
    }
  }

  function jumpToStep(stepId: WizardStep["id"]) {
    if (busy || save.isBusy() || save.recovery) return;
    const targetIdx = steps.findIndex((s) => s.id === stepId);
    if (targetIdx < 0 || targetIdx >= activeStepIndex) return;
    previewController.current?.abort();
    resetPreview();
    setReason("");
    setValidation(null);
    setStepDirection("back");
    if (stepId === "orders") {
      setOrderId("");
      setOrderTitle("");
      setOrderSub("");
      setOrderAmount(null);
      if (!lockedLedger) {
        setLedgerId("");
        setLedgerTitle("");
        setLedgerSub("");
        setLedgerAmount(null);
      }
      setSelecting("orders");
    } else if (stepId === "ledger-entries") {
      setLedgerId("");
      setLedgerTitle("");
      setLedgerSub("");
      setLedgerAmount(null);
      setSelecting("ledger-entries");
    }
  }

  function recheckEvidence() {
    if (busy || save.isBusy() || save.recovery) return;
    recheckedConflict.current = true;
    save.reset();
    readEvidence(orderId, ledgerId);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selecting || busy || save.isBusy() || save.conflict) return;
    if (save.recovery) {
      save.submit(save.recovery);
      return;
    }
    if (!preview.data) {
      readEvidence(orderId, ledgerId);
      return;
    }
    const error = operationReasonError(reason, { required: reasonRequired });
    setValidation(error);
    if (error) {
      reasonField.current?.focus();
      return;
    }
    if (directionValid && stateValid) {
      const body = {
        order_id: preview.data.order.order_id,
        ledger_entry_id: preview.data.ledger.ledger_entry_id,
        reason: reason.trim() || null,
      };
      save.submit({ ...body, financial_operation_id: key(body) });
    }
  }

  const quickReasons = disputed ? DISPUTED_QUICK_REASONS : NORMAL_QUICK_REASONS;
  const referenceAmount =
    selecting === "ledger-entries"
      ? orderAmount
      : selecting === "orders"
        ? ledgerAmount
        : null;

  return (
    <Dialog
      open
      onOpenChange={(open, event) => {
        if (!open) {
          if (save.isBusy()) event.cancel();
          else close();
        }
      }}
    >
      <DialogContent
        ref={content}
        size={selecting ? "lg" : "xl"}
        showCloseButton={!save.isPending}
        finalFocus={
          needsRefresh || navigation.blocked
            ? () =>
                document.getElementById("main-content") ??
                finalFocus?.() ??
                null
            : finalFocus
        }
        className={cn(
          "flex max-h-[min(48rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0",
          "max-sm:max-h-[92dvh] max-sm:pt-2 max-sm:pb-0",
          selecting ? "sm:max-w-2xl" : "sm:max-w-3xl",
        )}
      >
        {/* Pinned Header + Adaptive Step Indicator */}
        <DialogHeader className="shrink-0 gap-2 border-b px-4 pt-4 pb-3 sm:px-6 sm:pb-3.5">
          <div className="flex items-center gap-2 pr-8 sm:pr-6">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground"
            >
              <Link2 className="size-3.5" />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold tracking-tight">
                {disputed ? "重新核对并确认收款" : "人工关联收款"}
              </DialogTitle>
              <DialogDescription
                className={cn(
                  "mt-0.5 text-xs text-pretty",
                  !clientId && "hidden sm:block",
                )}
              >
                {clientId
                  ? "仅可关联本站订单；跨站流水或账本冲突请切换至「全局控制台」处理。"
                  : "核对支付宝收入流水与业务订单后，手工建立结算关联并确认收款。"}
              </DialogDescription>
            </div>
          </div>

          {steps.length > 0 && (
            <nav
              aria-label="关联步骤"
              className="mobile-tabs-scroll flex flex-nowrap items-center gap-1 pt-0.5 sm:gap-1.5 sm:overflow-visible sm:pt-1"
            >
              {steps.map((step, index) => {
                const isDone = index < activeStepIndex;
                const isCurrent = index === activeStepIndex;
                const clickable = isDone && !busy && !save.recovery;
                const pillContent = (
                  <>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex size-4.5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums transition-colors duration-(--motion-base)",
                        isDone
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                          : isCurrent
                            ? "bg-foreground text-background"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {isDone ? <Check className="size-2.5" /> : index + 1}
                    </span>
                    <span
                      className={cn(
                        "text-xs whitespace-nowrap",
                        isCurrent
                          ? "font-semibold text-foreground"
                          : isDone
                            ? "font-medium text-foreground/80"
                            : "text-muted-foreground",
                      )}
                    >
                      {step.shortLabel ? (
                        <>
                          <span className="sm:hidden">{step.shortLabel}</span>
                          <span className="hidden sm:inline">{step.label}</span>
                        </>
                      ) : (
                        step.label
                      )}
                    </span>
                  </>
                );
                return (
                  <div key={step.id} className="inline-flex shrink-0 items-center gap-1 sm:gap-1.5">
                    {clickable ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="h-7 shrink-0 gap-1 rounded-full px-1.5 hover:bg-muted sm:h-6 sm:gap-1.5 sm:px-2"
                        onClick={() => jumpToStep(step.id)}
                      >
                        {pillContent}
                      </Button>
                    ) : (
                      <span
                        aria-current={isCurrent ? "step" : undefined}
                        className={cn(
                          "inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-1.5 transition-colors duration-(--motion-base) sm:h-6 sm:gap-1.5 sm:px-2",
                          isCurrent && "bg-muted/70",
                        )}
                      >
                        {pillContent}
                      </span>
                    )}
                    {index < steps.length - 1 && (
                      <span
                        aria-hidden="true"
                        className="h-px w-2.5 shrink-0 bg-border sm:w-4"
                      />
                    )}
                  </div>
                );
              })}
            </nav>
          )}
        </DialogHeader>

        {/* Scrollable Middle Body + Pinned Footer */}
        <form className="flex min-h-0 flex-1 flex-col" noValidate onSubmit={submit}>
          <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-5 py-4 sm:px-6 [scrollbar-width:thin]">
            <div
              key={selecting ?? "confirm"}
              className={cn(
                "flex min-w-0 flex-col gap-4",
                stepDirection === "forward" && "admin-step-forward",
                stepDirection === "back" && "admin-step-back",
              )}
            >
            {save.recovery && (
              <OperationRecoveryNotice
                operationId={save.recovery.financial_operation_id}
                conflict={save.conflict}
                error={save.error}
                focusOnError={!navigation.blocked}
              />
            )}

            {/* Anchored context strip during candidate picking */}
            {selecting === "ledger-entries" && orderId && (
              <div className="flex min-w-0 items-center justify-between gap-3 rounded-xl border bg-muted/25 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground"
                  >
                    <ClipboardList className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-[11px] text-muted-foreground">
                      {lockedOrder ? "当前待关联订单" : "已选业务订单"}
                    </span>
                    <span
                      className="truncate text-sm font-medium text-foreground"
                      title={orderTitle}
                    >
                      {orderTitle}
                    </span>
                    {orderSub && (
                      <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                        {orderSub}
                      </span>
                    )}
                  </div>
                </div>
                {!lockedOrder && !busy && !save.recovery && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={() => jumpToStep("orders")}
                  >
                    更换
                  </Button>
                )}
              </div>
            )}

            {selecting === "orders" && ledgerId && (
              <div className="flex min-w-0 items-center justify-between gap-3 rounded-xl border bg-muted/25 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground"
                  >
                    <ReceiptText className="size-4" />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-[11px] text-muted-foreground">
                      当前待关联支付宝流水
                    </span>
                    <span
                      className="truncate text-sm font-medium text-foreground tabular-nums"
                      title={ledgerTitle}
                    >
                      {ledgerTitle}
                    </span>
                    {ledgerSub && (
                      <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                        {ledgerSub}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Step 1 / 2: Candidate Picker */}
            {selecting && (
              <ManualCandidatePicker
                key={
                  selecting +
                  ":" +
                  (selecting === "orders" ? context.initialLedgerId : orderId)
                }
                kind={selecting}
                contextId={
                  selecting === "orders"
                    ? context.lockContext
                      ? context.initialLedgerId
                      : ""
                    : orderId
                }
                referenceAmountCents={referenceAmount}
                disabled={busy || !!save.recovery}
                onSelect={(id, title, meta) => {
                  if (busy || save.isBusy() || save.recovery) return;
                  previewController.current?.abort();
                  resetPreview();
                  setReason("");
                  setValidation(null);
                  setStepDirection("forward");
                  if (selecting === "orders") {
                    setOrderId(id);
                    setOrderTitle(title);
                    setOrderSub(meta.subtitle);
                    setOrderAmount(meta.amountCents);
                    if (context.lockContext && context.initialLedgerId) {
                      setSelecting(null);
                      readEvidence(id, context.initialLedgerId);
                    } else {
                      setLedgerId("");
                      setLedgerTitle("");
                      setLedgerSub("");
                      setLedgerAmount(null);
                      setSelecting("ledger-entries");
                    }
                  } else {
                    setLedgerId(id);
                    setLedgerTitle(title);
                    setLedgerSub(meta.subtitle);
                    setLedgerAmount(meta.amountCents);
                    setSelecting(null);
                    readEvidence(orderId, id);
                  }
                }}
              />
            )}

            {/* Step 3: Evidence Loading Skeleton */}
            {!selecting && preview.isPending && (
              <div
                className="flex flex-col gap-3"
                aria-busy="true"
                aria-label="正在读取订单与流水核对凭证"
              >
                <Skeleton className="h-16 w-full rounded-xl" />
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <Skeleton className="h-56 w-full rounded-xl" />
                  <Skeleton className="h-56 w-full rounded-xl" />
                </div>
              </div>
            )}

            <ErrorNotice
              error={preview.error}
              retry={
                !selecting && orderId && ledgerId
                  ? () => readEvidence(orderId, ledgerId)
                  : undefined
              }
            />

            {/* Step 3: Side-by-Side Reconciliation Comparison */}
            {!selecting && preview.data && (
              <>
                {/* Verdict Banner */}
                <div
                  role={!canConfirm || amountDiff !== 0 || accountMismatch ? "alert" : undefined}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between",
                    !canConfirm
                      ? "border-destructive/30 bg-destructive/8"
                      : amountDiff !== 0 || accountMismatch
                        ? "border-amber-500/35 bg-amber-500/10"
                        : "border-emerald-500/30 bg-emerald-500/8",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    {!canConfirm ? (
                      <AlertCircle
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-destructive dark:text-red-300"
                      />
                    ) : amountDiff !== 0 || accountMismatch ? (
                      <AlertTriangle
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
                      />
                    ) : (
                      <CheckCircle2
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
                      />
                    )}
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                        {!canConfirm ? (
                          <span>当前状态无法建立关联</span>
                        ) : amountDiff === 0 ? (
                          <span>应付金额与实收流水完全一致</span>
                        ) : (
                          <span>
                            {amountDiff < 0 ? "实收少收" : "实收多收"}{" "}
                            <span className="tabular-nums">
                              {money(Math.abs(amountDiff))}
                            </span>
                          </span>
                        )}
                        {canConfirm && accountMismatch && (
                          <StatusPill tone="warning">跨收款账号</StatusPill>
                        )}
                        {canConfirm && isLatePayment && (
                          <StatusPill tone="neutral">收银台已结束 · 迟付</StatusPill>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {!canConfirm
                          ? !directionValid
                            ? "仅支持关联收入（CREDIT）流水，请返回重选其他记录。"
                            : refunded
                              ? "该订单已有退款或退款标记，无法直接建立收款关联。"
                              : "订单或流水状态已不符合人工关联条件，请查看下方提示并刷新核对。"
                          : amountDiff !== 0
                            ? `订单应付 ${money(preview.data.order.payable_amount_cents)}，流水实收 ${money(preview.data.ledger.amount_cents)}，请确认差额后再建立关联。`
                            : accountMismatch
                              ? "订单分配的收款账号与实际入账流水所属账号不同，请仔细核对。"
                              : sameKnownAccount
                                ? `同收款账号（${preview.data.order.alipay_account_name || "未命名账号"}），核对付款人与单号无误后即可确认。`
                                : "金额一致，请核对付款人与支付宝单号无误后确认。"}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5 self-start rounded-lg border bg-background/80 px-2.5 py-1.5 font-mono text-xs font-semibold tabular-nums sm:self-center">
                    <span>{money(preview.data.order.payable_amount_cents)}</span>
                    <ArrowLeftRight
                      aria-hidden="true"
                      className="size-3 text-muted-foreground"
                    />
                    <span
                      className={cn(
                        !canConfirm
                          ? "text-muted-foreground"
                          : amountDiff === 0
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-amber-700 dark:text-amber-400",
                      )}
                    >
                      {money(preview.data.ledger.amount_cents)}
                    </span>
                  </div>
                </div>

                {/* Blocking Safety Alerts */}
                {!directionValid && (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertTitle>流水方向不符合要求</AlertTitle>
                    <AlertDescription>
                      仅支持关联「收入（CREDIT）」流水，请返回重新选择其他流水。
                    </AlertDescription>
                  </Alert>
                )}

                {!stateValid && (
                  <Alert variant={refunded ? "destructive" : "default"} role="alert">
                    <AlertCircle aria-hidden="true" />
                    <AlertTitle>
                      {refunded ? "订单存在退款记录" : "记录状态已变更"}
                    </AlertTitle>
                    <AlertDescription>
                      {refunded
                        ? "本订单已有退款记录。请先核实并处理退款记录，再重新确认收款。"
                        : "订单或流水状态已发生变化，无法建立关联，请关闭后刷新页面。"}
                    </AlertDescription>
                  </Alert>
                )}

                {disputed && canConfirm && (
                  <Alert variant="warning">
                    <AlertTriangle aria-hidden="true" />
                    <AlertTitle>争议订单重新确认提醒</AlertTitle>
                    <AlertDescription>
                      核对付款人、交易凭证与金额后需填写核对理由；确认后将恢复订单已收款状态
                      {preview.data.order.notification.notify_url
                        ? "，并向商户发送新的收款通知。"
                        : "。"}
                    </AlertDescription>
                  </Alert>
                )}

                {/* Side-by-Side Order vs Ledger Evidence Cards */}
                <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
                  {/* Left: Order */}
                  <section
                    aria-label="业务订单信息"
                    className="flex min-w-0 flex-col rounded-xl border bg-card p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <ClipboardList className="size-3.5" aria-hidden="true" />
                        业务订单
                      </span>
                      <OrderStatusPill
                        paymentStatus={preview.data.order.payment.status}
                        checkoutStatus={preview.data.order.checkout.status}
                        refundMarked={preview.data.order.refund_mark.marked}
                      />
                    </div>

                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <span className="text-xl font-semibold tracking-tight tabular-nums">
                        {money(preview.data.order.payable_amount_cents)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">应付金额</span>
                    </div>
                    <p
                      className="mt-1 line-clamp-2 text-xs leading-snug font-medium text-foreground/90"
                      title={preview.data.order.product_name}
                    >
                      {preview.data.order.product_name}
                    </p>

                    <Separator className="my-2.5" />

                    <div className="divide-y divide-border/60">
                      <EvidenceRow
                        label="商户订单号"
                        value={preview.data.order.merchant_order_no}
                        mono
                        copyValue={preview.data.order.merchant_order_no}
                      />
                      <EvidenceRow
                        label="所属网站"
                        value={preview.data.order.site_name ?? preview.data.order.api_client_id}
                      />
                      <EvidenceRow
                        label="分配收款号"
                        value={preview.data.order.alipay_account_name || "未命名账号"}
                        {...(showAccountIds && preview.data.order.alipay_account_id
                          ? { hint: preview.data.order.alipay_account_id }
                          : {})}
                      />
                      <EvidenceRow
                        label="创建时间"
                        value={dateTime(preview.data.order.created_at)}
                        mono
                      />
                      {checkoutEnd && (
                        <EvidenceRow
                          label={checkoutEnd.closed ? "收银台关闭" : "有效期至"}
                          value={dateTime(checkoutEnd.at)}
                          mono
                        />
                      )}
                    </div>
                  </section>

                  {/* Right: Alipay Ledger Entry */}
                  <section
                    aria-label="支付宝流水信息"
                    className="flex min-w-0 flex-col rounded-xl border bg-card p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <ReceiptText className="size-3.5" aria-hidden="true" />
                        支付宝流水
                      </span>
                      <div className="flex items-center gap-1">
                        <Badge
                          variant={directionValid ? "secondary" : "destructive"}
                          className="h-5 rounded-full px-2 text-[10px]"
                        >
                          {statusLabel(preview.data.ledger.direction)}
                        </Badge>
                        <Badge
                          variant={
                            preview.data.ledger.state === "CONFLICT"
                              ? "destructive"
                              : "outline"
                          }
                          className="h-5 rounded-full px-2 text-[10px]"
                        >
                          {label(preview.data.ledger.state)}
                        </Badge>
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-baseline justify-between gap-2">
                      <span
                        className={cn(
                          "text-xl font-semibold tracking-tight tabular-nums",
                          canConfirm &&
                            amountDiff === 0 &&
                            "text-emerald-700 dark:text-emerald-400",
                        )}
                      >
                        {money(preview.data.ledger.amount_cents)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {directionValid ? "入账金额" : "交易金额"}
                      </span>
                    </div>
                    <p
                      className="mt-1 truncate text-xs leading-snug font-medium text-foreground/90"
                      title={preview.data.ledger.other_account ?? undefined}
                    >
                      {directionValid ? "付款人" : "交易对方"}：{preview.data.ledger.other_account || "未提供"}
                    </p>

                    <Separator className="my-2.5" />

                    <div className="divide-y divide-border/60">
                      <EvidenceRow
                        label="支付宝订单号"
                        value={preview.data.ledger.provider_order_no || "未提供"}
                        mono={Boolean(preview.data.ledger.provider_order_no)}
                        {...(preview.data.ledger.provider_order_no
                          ? { copyValue: preview.data.ledger.provider_order_no }
                          : {})}
                      />
                      <EvidenceRow
                        label="支付宝流水号"
                        value={preview.data.ledger.external_event_id}
                        mono
                        copyValue={preview.data.ledger.external_event_id}
                      />
                      {preview.data.ledger.merchant_order_no && (
                        <EvidenceRow
                          label="账单商户单号"
                          value={preview.data.ledger.merchant_order_no}
                          mono
                          copyValue={preview.data.ledger.merchant_order_no}
                        />
                      )}
                      <EvidenceRow
                        label="入账收款号"
                        value={preview.data.ledger.alipay_account_name || "未命名账号"}
                        {...(showAccountIds && preview.data.ledger.alipay_account_id
                          ? { hint: preview.data.ledger.alipay_account_id }
                          : {})}
                      />
                      <EvidenceRow
                        label="交易时间"
                        value={dateTime(preview.data.ledger.occurred_at)}
                        mono
                      />
                      {preview.data.ledger.memo && (
                        <EvidenceRow
                          label="支付宝备注"
                          value={preview.data.ledger.memo}
                        />
                      )}
                    </div>
                  </section>
                </div>

                {/* Audit Reason + Quick Chips */}
                {canConfirm && (
                <Field
                  data-invalid={!!validation}
                  data-disabled={busy || undefined}
                  className="gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="financial-reason">
                      {reasonRequired ? (
                        <>
                          <span>核对理由</span>
                          <span aria-hidden="true" className="text-destructive">*</span>
                        </>
                      ) : (
                        "操作理由（选填）"
                      )}
                    </FieldLabel>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {reason.length}/500
                    </span>
                  </div>
                  {!save.recovery && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {quickReasons.map((preset) => (
                        <Button
                          key={preset}
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          className={cn(
                            "h-6 rounded-full px-2.5 text-[11px] font-normal text-muted-foreground hover:text-foreground",
                            reason === preset &&
                              "border-foreground/30 bg-muted font-medium text-foreground",
                          )}
                          onClick={() => {
                            setReason(preset);
                            setValidation(null);
                            if (!save.conflict) save.reset();
                          }}
                        >
                          {preset}
                        </Button>
                      ))}
                    </div>
                  )}
                  <Textarea
                    ref={reasonField}
                    id="financial-reason"
                    name="reason"
                    required={reasonRequired}
                    maxLength={500}
                    rows={2}
                    placeholder={
                      disputed
                        ? "请简述人工核实付款凭证与重新确认收款的依据…"
                        : amountDiff !== 0
                          ? "应付金额与实收流水存在差额，请说明核实依据…"
                          : ledgerConflict
                            ? "该流水存在账本冲突，请说明人工确认依据…"
                            : "记录人工核销原因，将写入安全审计日志（选填）…"
                    }
                    value={reason}
                    disabled={busy}
                    readOnly={!!save.recovery}
                    aria-invalid={!!validation}
                    aria-describedby={
                      save.recovery || validation ? hintId : undefined
                    }
                    onChange={(event) => {
                      if (busy || save.isBusy() || save.recovery) return;
                      setReason(event.target.value);
                      setValidation(null);
                      if (!save.conflict) save.reset();
                    }}
                  />
                  {save.recovery ? (
                    <FieldDescription id={hintId}>
                      重试沿用原订单、流水与理由（幂等操作保护）。
                    </FieldDescription>
                  ) : (
                    validation && <FieldError id={hintId}>{validation}</FieldError>
                  )}
                </Field>
                )}

                {!save.recovery && <ErrorNotice error={save.error} />}
              </>
            )}
            </div>
          </div>

          {/* Pinned Footer: stacks gracefully on narrow mobile; Back on left | Cancel + Primary CTA on right on md+ */}
          <DialogFooter className="m-0 shrink-0 flex-col-reverse gap-2 border-t bg-muted/25 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:flex-row md:items-center md:justify-between md:rounded-b-xl md:px-6 md:py-3">
            <div className={cn("flex items-center gap-2", canGoBack ? "max-md:grid max-md:w-full max-md:grid-cols-2" : "max-md:w-full")}>
              {canGoBack && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={goBack}
                  className="text-muted-foreground hover:text-foreground max-md:min-h-10 max-md:w-full max-md:border md:-ml-2"
                >
                  <ArrowLeft data-icon="inline-start" aria-hidden="true" />
                  返回重选
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-md:min-h-10 max-md:w-full md:hidden"
                onClick={close}
                disabled={save.isPending}
              >
                {needsRefresh ? "关闭并刷新" : "取消"}
              </Button>
            </div>

            <div className="flex items-center gap-2 max-md:w-full">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="hidden md:inline-flex"
                onClick={close}
                disabled={save.isPending}
              >
                {needsRefresh ? "关闭并刷新" : "取消"}
              </Button>
              {!selecting && (!save.conflict || stale) && (
                <Button
                  key={preview.data ? "confirm" : "read"}
                  size="sm"
                  className="max-md:min-h-10 max-md:w-full"
                  type={stale ? "button" : "submit"}
                  onClick={stale ? recheckEvidence : undefined}
                  disabled={
                    busy ||
                    (!stale &&
                      !save.recovery &&
                      !!preview.data &&
                      (!directionValid || !stateValid))
                  }
                >
                  {busy && (
                    <Spinner aria-hidden="true" data-icon="inline-start" />
                  )}
                  {stale
                    ? "重新核对证据"
                    : save.recovery
                      ? "重试上一次操作"
                      : preview.data
                        ? disputed
                          ? "重新确认收款"
                          : "确认关联收款"
                        : "查看关联信息"}
                </Button>
              )}
            </div>
          </DialogFooter>
        </form>

        <OperationNavigationDialog
          navigation={navigation}
          operationId={save.submitted?.financial_operation_id}
          pending={save.isPending}
          finalFocus={() => content.current}
          onLeave={() => {
            save.stopWaiting();
            void refreshFinancialRecords();
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
