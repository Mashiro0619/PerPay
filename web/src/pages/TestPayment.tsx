import { SitePicker } from "@/components/site-picker";
import { useId, useLayoutEffect, useRef, type FormEvent } from "react";
import { ArrowLeft, AlertCircle } from "lucide-react";
import { Link } from "@/navigation";
import { useCurrentTestPayment } from "@/lib/test-payment-request";
import { useOverlayCloseGuard, useOverlayContext } from "@/lib/overlay-context";
import { OverlayActions } from "@/components/overlay-actions";
import { CopyValue } from "@/components/copy-value";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { TestPaymentResult } from "@/components/test-payment-result";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupText,
} from "@/components/ui/input-group";
import {
  Field,
  FieldLabel,
  FieldTitle,
  FieldDescription,
  FieldError,
  FieldGroup,
} from "@/components/ui/field";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/admin-dialog";

type TestPaymentDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: () => HTMLElement | null;
};

export default function TestPayment() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <Link
        to="/"
        className={buttonVariants({
          variant: "ghost",
          size: "sm",
          className: "w-fit",
        })}
      >
        <ArrowLeft data-icon="inline-start" />
        收款概览
      </Link>
      <TestPaymentForm />
    </div>
  );
}

export function TestPaymentDialog(props: TestPaymentDialogProps) {
  return <TestPaymentForm dialog={props} />;
}

/** The same request and form are presented by the workspace's single overlay. */
export function TestPaymentOverlay() {
  const request = useCurrentTestPayment();
  useOverlayCloseGuard(() => request.isSubmitting());
  return <TestPaymentForm overlay />;
}

function TestPaymentForm({ dialog, overlay = false }: { dialog?: TestPaymentDialogProps; overlay?: boolean }) {
  const presentation = useOverlayContext();
  const request = useCurrentTestPayment();
  const { amount, validation, recovery, create, status, canCreate, startNew } =
    request;
  const amountField = useRef<HTMLInputElement>(null);
  const focusNewAmount = useRef(false);
  const dialogTitle = useRef<HTMLHeadingElement>(null);
  const formId = useId();
  const errorId = useId();
  const recoveryHintId = useId();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.submit() === "invalid") amountField.current?.focus();
  }

  const order = create.data?.data;
  function startNewPayment() {
    focusNewAmount.current = true;
    startNew();
  }
  useLayoutEffect(() => {
    if (focusNewAmount.current && !order && amountField.current) {
      focusNewAmount.current = false;
      amountField.current.focus();
    }
  }, [order, status.data, recovery]);
  const form = (
    <form id={formId} onSubmit={submit}>
      <FieldGroup>
        {request.fixedClientId ? <Field><FieldTitle>本次操作所属网站</FieldTitle><FieldDescription className="break-all">{request.fixedClientId}</FieldDescription></Field> : <SitePicker value={request.clientId} onChange={request.editSite} disabled={create.isPending || !!recovery || !!create.data} />}
        {recovery && (
          <Alert role="alert">
            <AlertCircle />
            <AlertTitle>创建结果待确认</AlertTitle>
            <AlertDescription>
              订单可能已创建。重试将找回或完成原订单，请勿另建。
            </AlertDescription>
          </Alert>
        )}
        <Field data-invalid={!!validation} data-disabled={create.isPending || undefined}>
          <FieldLabel htmlFor="test-payment-amount">测试金额（元）</FieldLabel>
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <InputGroupText>¥</InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="test-payment-amount"
              ref={amountField}
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              required
              value={amount}
              disabled={create.isPending}
              readOnly={!!recovery}
              onChange={(event) => request.editAmount(event.target.value)}
              aria-invalid={!!validation}
              aria-describedby={
                recovery
                  ? recoveryHintId
                  : validation
                    ? "test-payment-hint " + errorId
                    : "test-payment-hint"
              }
            />
          </InputGroup>
          <FieldDescription
            id={recovery ? recoveryHintId : "test-payment-hint"}
          >
            {recovery
              ? "请先找回本笔订单，再创建新订单。"
              : "真实付款，以收银台金额为准。"}
          </FieldDescription>
          {validation && (
            <FieldError id={errorId}>{validation.message}</FieldError>
          )}
        </Field>
        {recovery ? (
          <>
            <Field>
              <FieldTitle>商户订单号</FieldTitle>
              <CopyValue
                value={"test-" + recovery.test_payment_id}
                label="复制商户订单号"
              />
              <FieldDescription>
                刷新或退出前请复制编号，稍后可在订单列表核查。
              </FieldDescription>
            </Field>
            {create.error && (
              <Collapsible>
                <CollapsibleTrigger
                  render={<Button variant="ghost" size="sm" />}
                >
                  失败详情
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ErrorNotice error={create.error} />
                </CollapsibleContent>
              </Collapsible>
            )}
            <Link
              className={buttonVariants({
                variant: "link",
                size: "sm",
                className: "w-fit",
              })}
              to="/orders"
            >
              查看订单列表
            </Link>
          </>
        ) : (
          <ErrorNotice error={create.error} />
        )}
      </FieldGroup>
    </form>
  );
  const content = (
    <div className="flex flex-col gap-4">
      {!recovery && (
        <QueryView query={status}>
          {({ data }) =>
            data.status === "not_ready" ? (
              <Alert>
                <AlertCircle />
                <AlertDescription>
                  暂不可收款，请<Link to="/settings">完成配置</Link>或查看
                  <Link to="/system">运行状态</Link>。
                </AlertDescription>
              </Alert>
            ) : null
          }
        </QueryView>
      )}
      {(recovery || status.data) && form}
    </div>
  );
  const primaryAction = (
    <Button
      type="submit"
      form={formId}
      disabled={create.isPending || (!recovery && !canCreate)}
    >
      {create.isPending && (
        <Spinner aria-hidden="true" data-icon="inline-start" />
      )}
      {recovery ? "重试上一次操作" : "创建测试订单"}
    </Button>
  );

  if (overlay) return order ? <TestPaymentResult workspaceClientId={request.fixedClientId}
    created={order} onNew={startNewPayment} onClose={presentation?.requestClose} /> : <>
    <div className="min-w-0" data-test-payment-fields>{content}</div>
    <OverlayActions>
      <Button variant="outline" disabled={create.isPending} onClick={presentation?.requestClose}>{recovery ? "暂时关闭" : "取消"}</Button>
      {primaryAction}
    </OverlayActions>
  </>;

  if (dialog)
    return (
      <Dialog
        open={dialog.open}
        onOpenChange={(open, event) => {
          if (!open && request.isSubmitting()) event.cancel();
          else dialog.onOpenChange(open);
        }}
      >
        <DialogContent
          initialFocus={dialogTitle}
          finalFocus={dialog.finalFocus}
          showCloseButton={!create.isPending}
        >
          <DialogHeader>
            <DialogTitle ref={dialogTitle} tabIndex={-1}>
              测试收款
            </DialogTitle>
            <DialogDescription className="sr-only">
              创建一笔测试收款订单以验证收银台与查账流程。
            </DialogDescription>
          </DialogHeader>
          {order ? (
            <TestPaymentResult workspaceClientId={request.fixedClientId}
              created={order}
              onNew={startNewPayment}
              onClose={() => dialog.onOpenChange(false)}
            />
          ) : (
            <>
              <div className="-mx-4 min-h-0 overflow-auto px-4 pb-1">
                {content}
              </div>
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={create.isPending}
                  onClick={() => {
                    if (!request.isSubmitting()) dialog.onOpenChange(false);
                  }}
                >
                  {recovery ? "暂时关闭" : "取消"}
                </Button>
                {primaryAction}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    );
  return (
    <Card>
      {order ? (
        <TestPaymentResult workspaceClientId={request.fixedClientId} created={order} onNew={startNewPayment} />
      ) : (
        <>
          <CardHeader>
            <CardTitle role="heading" aria-level={2}>
              创建测试订单
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="w-full min-w-0 max-w-xl" data-test-payment-fields>{content}</div>
          </CardContent>
          <CardFooter>{primaryAction}</CardFooter>
        </>
      )}
    </Card>
  );
}
