import { useId, useLayoutEffect, useMemo, useRef, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { api, result } from "@/api/client";
import { isAccountProductionReady } from "@/lib/alipay-accounts";
import { SitePicker } from "@/components/site-picker";
import { Link, useDetailBack } from "@/navigation";
import { useWorkspace } from "@/workspace";
import { useCurrentTestPayment } from "@/lib/test-payment-request";
import { PageHeader, PageShell } from "@/components/admin/page-shell";
import { CopyValue } from "@/components/copy-value";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { TestPaymentResult } from "@/components/test-payment-result";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
  FieldTitle,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

type TestPaymentDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: () => HTMLElement | null;
};

export default function TestPayment() {
  const back = useDetailBack("/", "返回概览");
  return (
    <PageShell width="sm" className="max-w-2xl">
      <PageHeader
        title="发起测试收款"
        description="创建一笔真实支付宝测试订单，完整验证收银台展示、开放平台自动查账与商户回调链路。"
        back={back}
      />
      <TestPaymentForm />
    </PageShell>
  );
}

export function TestPaymentDialog(props: TestPaymentDialogProps) {
  return <TestPaymentForm dialog={props} />;
}

export function TestPaymentOverlay() {
  return <TestPaymentForm />;
}

function TestPaymentForm({ dialog }: { dialog?: TestPaymentDialogProps }) {
  const { site: workspaceSite } = useWorkspace();
  const request = useCurrentTestPayment();
  const { amount, validation, recovery, create, status, canCreate, startNew } =
    request;
  const siteTrigger = useRef<HTMLButtonElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const focusNewAmount = useRef(false);
  const formId = useId();
  const errorId = useId();
  const recoveryHintId = useId();

  const sitesQuery = useQuery({
    queryKey: ["sites", "combobox"],
    queryFn: ({ signal }) =>
      result(api.listSites({ query: { limit: 100 }, signal })),
    enabled: !request.fixedClientId && !recovery && !create.data,
    staleTime: 30_000,
  });

  const activeSite = useMemo(() => {
    if (request.fixedClientId) {
      const currentSite = workspaceSite?.data?.data;
      return currentSite?.client_id === request.fixedClientId
        ? currentSite
        : undefined;
    }
    return sitesQuery.data?.data.find((s) => s.client_id === request.clientId);
  }, [request.fixedClientId, request.clientId, sitesQuery.data, workspaceSite?.data?.data]);

  const noSites =
    !request.fixedClientId &&
    sitesQuery.isSuccess &&
    (sitesQuery.data?.data.length ?? 0) === 0;

  const sitePaused = Boolean(activeSite && !activeSite.configuration.accepting_orders);
  const siteAccountIds = activeSite?.configuration.collection?.accounts.map(
    (entry) => entry.account_id,
  );
  const siteNoAccounts = Boolean(
    activeSite && (!siteAccountIds || siteAccountIds.length === 0),
  );
  const siteAccountsUnavailable = useMemo(() => {
    if (!activeSite || !siteAccountIds?.length) return false;
    const accounts = status.data?.data.alipay_accounts;
    if (!accounts) return false;
    const byId = new Map(accounts.map((acc) => [acc.id, acc]));
    return !siteAccountIds.some((id) => {
      const acc = byId.get(id);
      return acc ? isAccountProductionReady(acc) : false;
    });
  }, [activeSite, siteAccountIds, status.data]);

  const preflightBlocked =
    !recovery &&
    (noSites || sitePaused || siteNoAccounts || siteAccountsUnavailable);
  const formLocked =
    create.isPending || (!recovery && (!canCreate || noSites));
  const siteValidation = validation?.field === "site" ? validation : null;
  const amountValidation = validation?.field === "amount" ? validation : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (preflightBlocked) return;
    const outcome = request.submit();
    if (outcome === "invalid-site") siteTrigger.current?.focus();
    else if (outcome === "invalid-amount") amountField.current?.focus();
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
        {request.fixedClientId ? (
          <Field>
            <FieldTitle>所属商户网站</FieldTitle>
            <FieldDescription className={activeSite ? "font-medium text-foreground" : "font-mono break-all"}>
              {activeSite
                ? activeSite.configuration.name
                : request.fixedClientId}
            </FieldDescription>
          </Field>
        ) : (
          <SitePicker
            value={request.clientId}
            onChange={request.editSite}
            disabled={formLocked || !!recovery || !!create.data}
            invalid={Boolean(siteValidation)}
            errorMessage={siteValidation?.message}
            triggerRef={siteTrigger}
          />
        )}

        {!recovery && noSites && (
          <Alert>
            <AlertCircle />
            <AlertTitle>尚未创建商户网站</AlertTitle>
            <AlertDescription>
              发起测试收款前需至少接入一个商户网站。
              <Link global to="/sites/new" className="ml-1 underline underline-offset-4">
                前往新建商户网站
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {!recovery && sitePaused && activeSite && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>所选网站已暂停接单</AlertTitle>
            <AlertDescription>
              暂停期间无法创建测试订单，请先恢复接单。
              <Link
                global
                to={`/sites/${encodeURIComponent(activeSite.client_id)}/settings/basic`}
                className="ml-1 underline underline-offset-4"
              >
                前往网站基础设置
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {!recovery && !sitePaused && (siteNoAccounts || siteAccountsUnavailable) && activeSite && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>
              {siteNoAccounts ? "该网站尚未分配收款账号" : "该网站的收款账号当前不可用"}
            </AlertTitle>
            <AlertDescription>
              {siteNoAccounts
                ? "请先为该网站分配可用的支付宝正式环境收款账号。"
                : "已分配的收款账号已停用、未完成配置或查账尚未就绪。"}
              <Link
                global
                to={`/sites/${encodeURIComponent(activeSite.client_id)}/settings/collection`}
                className="ml-1 underline underline-offset-4"
              >
                前往收款分配设置
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {recovery && (
          <Alert role="alert">
            <AlertCircle />
            <AlertTitle>创建结果待确认</AlertTitle>
            <AlertDescription>
              订单可能已创建。重试将找回或完成原订单，请勿另建。
            </AlertDescription>
          </Alert>
        )}

        <Field data-invalid={!!amountValidation} data-disabled={formLocked || undefined}>
          <FieldLabel htmlFor="test-payment-amount">测试金额（元）</FieldLabel>
          <InputGroup className="w-full md:max-w-xs">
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
              disabled={formLocked}
              readOnly={!!recovery}
              onChange={(event) => request.editAmount(event.target.value)}
              aria-invalid={!!amountValidation}
              aria-describedby={
                recovery
                  ? recoveryHintId
                  : amountValidation
                    ? "test-payment-hint " + errorId
                    : "test-payment-hint"
              }
            />
          </InputGroup>
          {!recovery && !formLocked && (
            <div className="flex flex-wrap gap-1.5 pt-1 md:hidden">
              {["0.01", "0.10", "1.00"].map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={amount.trim() === preset ? "secondary" : "outline"}
                  className="h-8 rounded-full px-3 text-xs tabular-nums"
                  onClick={() => request.editAmount(preset)}
                >
                  ¥{preset}
                </Button>
              ))}
            </div>
          )}
          <FieldDescription id={recovery ? recoveryHintId : "test-payment-hint"}>
            {recovery
              ? "请先找回本笔订单，再创建新订单。"
              : "将生成真实收款订单，若触发并发防撞策略可能自动附加 +0.01 元尾数。"}
          </FieldDescription>
          {amountValidation && (
            <FieldError id={errorId}>{amountValidation.message}</FieldError>
          )}
        </Field>

        {recovery ? (
          <>
            <Field>
              <FieldTitle>商户订单号</FieldTitle>
              <CopyValue value={"test-" + recovery.test_payment_id} label="复制商户订单号" />
              <FieldDescription>
                刷新或退出前请复制编号，稍后可在订单列表核查。
              </FieldDescription>
            </Field>
            {create.error && (
              <Collapsible>
                <CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>
                  查看错误详情
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ErrorNotice error={create.error} />
                </CollapsibleContent>
              </Collapsible>
            )}
            <Link
              className={buttonVariants({ variant: "link", size: "sm", className: "w-fit px-0" })}
              to={`/orders?q=${encodeURIComponent("test-" + recovery.test_payment_id)}`}
              viewTransition={false}
            >
              前往交易订单列表核查 →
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
              <Alert variant="destructive">
                <AlertCircle />
                <AlertTitle>当前收款链路尚未就绪</AlertTitle>
                <AlertDescription>
                  {!data.configured
                    ? "系统尚未完成首次收款账号配置。"
                    : !data.database.ok
                      ? "数据库连接异常。"
                      : data.reconciliation && !data.reconciliation.confirmation_ready
                        ? "自动查账或对账服务尚未进入就绪状态。"
                        : "暂无可用的支付宝正式环境收款账号。"}
                  请先检查
                  <Link global to="/settings/accounts" viewTransition={false} className="mx-1 underline underline-offset-4">
                    收款渠道
                  </Link>
                  或
                  <Link global to="/system" viewTransition={false} className="mx-1 underline underline-offset-4">
                    服务状态
                  </Link>
                  。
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
      disabled={
        create.isPending ||
        (!recovery &&
          (!canCreate ||
            preflightBlocked ||
            (!request.fixedClientId && !request.clientId)))
      }
    >
      {create.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
      {recovery ? "重试上一次操作" : "创建测试订单"}
    </Button>
  );

  if (dialog) {
    return (
      <Dialog
        open={dialog.open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && create.isPending) return;
          dialog.onOpenChange(nextOpen);
        }}
      >
        <DialogContent
          data-private-surface=""
          className="md:max-w-lg"
          showCloseButton={!create.isPending}
          finalFocus={dialog.finalFocus}
        >
          <DialogHeader>
            <DialogTitle>{order ? "测试订单状态" : "发起测试收款"}</DialogTitle>
            <DialogDescription>
              {order
                ? "下方将实时同步该笔测试订单的付款与自动对账结果。"
                : request.fixedClientId
                  ? "填写测试金额，为当前商户网站创建一笔真实小额收款订单。"
                  : "选择接入网站并填写测试金额，验证完整支付与查账回调链路。"}
            </DialogDescription>
          </DialogHeader>
          {order ? (
            <TestPaymentResult
              workspaceClientId={request.fixedClientId}
              created={order}
              onNew={startNewPayment}
              onClose={() => dialog.onOpenChange(false)}
            />
          ) : (
            <>
              <div className="min-w-0 py-1">{content}</div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={create.isPending}
                  onClick={() => dialog.onOpenChange(false)}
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
  }

  return order ? (
    <Card>
      <TestPaymentResult
        workspaceClientId={request.fixedClientId}
        created={order}
        onNew={startNewPayment}
      />
    </Card>
  ) : (
    <Card>
      <CardContent>{content}</CardContent>
      <CardFooter className="justify-end">{primaryAction}</CardFooter>
    </Card>
  );
}
