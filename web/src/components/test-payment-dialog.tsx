import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  Clock3Icon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ZapIcon,
} from "lucide-react";
import { api, refreshOperationalData, result, type AdminOrderDetail, type AdminTestPaymentOrder } from "@/api/client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { money, parseAmount, preciseDateTime, signedMoneyDelta } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { scopedPath } from "@/lib/scope";
import { boundAccounts, canCollect } from "@/lib/site-collection";
import { createTestPayment, fetchOrderDetail, orderCheckoutRedirectUrl } from "@/lib/site-api";
import { CopyText } from "./copy-text";

const PRESET_AMOUNTS = ["0.10", "1.00", "5.00"] as const;
export function TestPaymentDescription() {
  const { session } = useAuth();
  return session?.temporaryPreview
    ? "演示订单，二维码不能实际付款，也不会发送商户回调。"
    : "扫码付款会实际转账，不自动退款。测试订单不发送商户回调。";
}

function paymentFeedback(order: AdminOrderDetail | AdminTestPaymentOrder, failed: boolean) {
  if (failed) {
    return { title: "暂时无法获取最新状态", detail: "请刷新状态。已付款请勿重复支付。" };
  }
  if (order.payment.status === "CONFIRMED") {
    if (order.payment.basis === "MANUAL") {
      return { title: "已人工确认收款", detail: "本次未验证自动匹配。" };
    }
    if (order.payment.basis === "INFERRED") {
      return { title: "收款已自动确认", detail: "支付宝流水已匹配。" };
    }
    return { title: "收款已确认", detail: "请在订单详情核对确认方式和收款流水。" };
  }
  if (order.payment.status === "DISPUTED") {
    return { title: "收款确认已撤销", detail: "请在订单详情核对原流水，切勿重复付款。" };
  }
  if (order.checkout.status !== "OPEN") {
    return {
      title: order.checkout.status === "EXPIRED" ? "收银台已过期" : "收银台已关闭",
      detail: "如已付款，请查看订单详情。",
    };
  }
  return { title: "等待付款确认", detail: "请按应付金额付款。每 5 秒刷新状态。" };
}

export function TestPaymentForm({
  defaultSiteId,
  onDone,
  onSubmittingChange,
  inDialog = false,
}: {
  defaultSiteId?: string | null;
  onDone?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
  inDialog?: boolean;
}) {
  const fieldId = useId();
  const siteFieldId = `${fieldId}-site`;
  const amountFieldId = `${fieldId}-amount`;
  const { demoReadOnly } = useAuth();
  const { siteId, sites, accounts, sitesLoading } = useWorkspace();
  const getOpKey = useOperationKey();

  const requestedSiteId = defaultSiteId ?? siteId ?? null;
  const requestedInWorkspace = Boolean(
    requestedSiteId && sites.some((s) => s.client_id === requestedSiteId),
  );
  const needsRequestedLookup = Boolean(requestedSiteId && !requestedInWorkspace);
  const requestedSiteQuery = useQuery({
    queryKey: ["site", requestedSiteId],
    enabled: needsRequestedLookup,
    queryFn: ({ signal }) => result(api.getSite({ path: { clientId: requestedSiteId! }, signal })),
  });
  const extraSite = requestedSiteQuery.data?.data ?? null;

  const availableSites = useMemo(() => {
    if (extraSite && !sites.some((s) => s.client_id === extraSite.client_id)) {
      return [extraSite, ...sites];
    }
    return sites;
  }, [extraSite, sites]);

  const [selectedSite, setSelectedSite] = useState<string>(
    () => requestedSiteId ?? sites[0]?.client_id ?? "",
  );
  const target = availableSites.find(site => site.client_id === selectedSite)?.configuration;
  const policy = target?.policy.orders;
  const bound = boundAccounts(target?.collection, accounts);
  const paused = target?.accepting_orders === false;
  const needsAccount = bound.length > 0 && !bound.some(canCollect);
  const decreaseOnly = policy?.amount_offset_mode === "DECREASE" && !policy.allow_zero_amount_offset;
  const minimum = decreaseOnly ? "0.02" : "0.01";
  const [enteredAmount, setAmountInput] = useState<string | null>(null);
  const amountInput = enteredAmount ?? minimum;
  const [nonce, setNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testPayment, setTestPayment] = useState<{ order: AdminTestPaymentOrder; scope: string | null } | null>(null);
  const lastTerminalRef = useRef<string | null>(null);

  const created = testPayment?.order;
  const targetScope = testPayment?.scope ?? null;
  const pollQuery = useQuery({
    queryKey: ["test-payment-status", targetScope ?? "all", created?.order_id ?? null],
    enabled: Boolean(created),
    queryFn: ({ signal }) => fetchOrderDetail(targetScope, created!.order_id, signal),
    refetchInterval: (query) => {
      const latest = query.state.data?.data ?? created;
      if (!latest) return false;
      const open = latest.payment.status === "UNPAID" && latest.checkout.status === "OPEN";
      return open ? 5000 : false;
    },
  });

  const liveOrder = pollQuery.data?.data ?? created;

  useEffect(() => {
    if (!created || !liveOrder) return;
    const statusKey = `${liveOrder.order_id}:${liveOrder.payment.status}:${liveOrder.checkout.status}`;
    const isTerminal =
      liveOrder.payment.status !== "UNPAID" || liveOrder.checkout.status !== "OPEN";
    if (isTerminal && lastTerminalRef.current !== statusKey) {
      lastTerminalRef.current = statusKey;
      void refreshOperationalData();
    }
  }, [created, liveOrder]);

  const prevRequestedSiteIdRef = useRef<string>(requestedSiteId);
  useEffect(() => {
    const requestedChanged = prevRequestedSiteIdRef.current !== requestedSiteId;
    prevRequestedSiteIdRef.current = requestedSiteId;
    if (requestedSiteId) {
      if (requestedChanged || !selectedSite) {
        setSelectedSite(requestedSiteId);
        return;
      }
      if (selectedSite !== requestedSiteId) {
        const stillExists = availableSites.some((s) => s.client_id === selectedSite);
        if (!stillExists) setSelectedSite(requestedSiteId);
      }
      return;
    }
    const valid = selectedSite && availableSites.some((s) => s.client_id === selectedSite);
    if (!valid && availableSites[0]?.client_id) {
      setSelectedSite(availableSites[0].client_id);
    }
  }, [requestedSiteId, availableSites, selectedSite]);

  const siteItems = useMemo(() => {
    const items = availableSites.map((s) => ({
      value: s.client_id,
      label: s.configuration.accepting_orders
        ? s.configuration.name
        : `${s.configuration.name}（已暂停接单）`,
    }));
    if (requestedSiteId && !items.some((item) => item.value === requestedSiteId)) {
      items.unshift({
        value: requestedSiteId,
        label: requestedSiteQuery.isPending ? `${requestedSiteId}（加载中…）` : requestedSiteId,
      });
    }
    return items;
  }, [availableSites, requestedSiteId, requestedSiteQuery.isPending]);
  const targetSiteMissing =
    Boolean(requestedSiteId && selectedSite === requestedSiteId && needsRequestedLookup && requestedSiteQuery.isError);
  const targetSiteLoading =
    Boolean(requestedSiteId && selectedSite === requestedSiteId && needsRequestedLookup && requestedSiteQuery.isPending);
  const cannotSubmit = submitting || demoReadOnly || !target || targetSiteLoading || targetSiteMissing || paused || needsAccount;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (cannotSubmit) return;
    setAmountError(null);
    setSubmitError(null);
    if (!selectedSite) {
      setSubmitError("请先选择一个业务网站。");
      return;
    }
    let cents: number;
    try {
      cents = parseAmount(amountInput, 10_000);
      if (decreaseOnly && cents < 2) {
        setAmountError("当前网站只减价，测试金额至少为 ¥0.02。");
        return;
      }
    } catch (err) {
      setAmountError(err instanceof Error ? err.message : "金额格式无效。");
      return;
    }

    setSubmitting(true);
    onSubmittingChange?.(true);
    try {
      const testPaymentId = getOpKey({ selectedSite, cents, nonce });
      const res = await createTestPayment(siteId, selectedSite, testPaymentId, cents);
      setTestPayment({ order: res.data, scope: siteId ? selectedSite : null });
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "创建测试订单失败。");
    } finally {
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  };

  if (created && liveOrder) {
    const checkoutHref = orderCheckoutRedirectUrl(targetScope, created.order_id);
    const confirmed = liveOrder.payment.status === "CONFIRMED";
    const disputed = liveOrder.payment.status === "DISPUTED";
    const canPay = !pollQuery.isError && liveOrder.payment.status === "UNPAID" && liveOrder.checkout.status === "OPEN";
    const accountLabel =
      liveOrder.alipay_account_name ??
      accounts.find((a) => a.id === liveOrder.alipay_account_id)?.name ??
      liveOrder.alipay_account_id ??
      "—";
    const receivedCents = liveOrder.payment.received_amount_cents;
    const orderHref = scopedPath(`/orders/${encodeURIComponent(created.order_id)}`, targetScope);

    const { title, detail } = paymentFeedback(liveOrder, pollQuery.isError);
    const needsReview = disputed || pollQuery.isError;
    const StatusIcon = needsReview ? AlertCircleIcon : confirmed ? CheckCircle2Icon : Clock3Icon;

    const actions = (
      <>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            lastTerminalRef.current = null;
            setTestPayment(null);
            setNonce((n) => n + 1);
          }}
        >
          再测一笔
        </Button>
        {canPay ? (
          <>
            <Button
              variant="outline"
              render={<Link to={orderHref} onClick={onDone} />}
              nativeButton={false}
            >
              查看订单详情
            </Button>
            <Button
              render={<a href={checkoutHref} target="_blank" rel="noopener noreferrer" />}
              nativeButton={false}
            >
              <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
              打开收银台
            </Button>
          </>
        ) : (
          <Button
            render={<Link to={orderHref} onClick={onDone} />}
            nativeButton={false}
          >
            查看订单详情
          </Button>
        )}
      </>
    );

    return (
      <div className="flex min-w-0 flex-col gap-4">
        <Alert role="status" variant={needsReview ? "destructive" : "default"}>
          <StatusIcon
            aria-hidden="true"
            className={confirmed && !needsReview ? "text-success-foreground" : undefined}
          />
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{detail}</AlertDescription>
        </Alert>

        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs text-muted-foreground">应付金额</span>
            <span className="text-2xl font-semibold tracking-tight tabular-nums">
              {money(liveOrder.payable_amount_cents)}
            </span>
          </div>
          {liveOrder.payable_amount_cents !== liveOrder.requested_amount_cents && (
            <p className="text-xs text-muted-foreground tabular-nums">
              原价 {money(liveOrder.requested_amount_cents)} · 调价 {signedMoneyDelta(liveOrder.payable_amount_cents - liveOrder.requested_amount_cents)}
            </p>
          )}
          {receivedCents !== null && (
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">{disputed ? "原关联金额" : "实收金额"}</span>
              <span className="font-medium text-foreground">{money(receivedCents)}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="shrink-0 text-muted-foreground">收款账号</span>
            <span className="truncate font-medium text-foreground">{accountLabel}</span>
          </div>
          <div className="flex items-start justify-between gap-2 text-xs">
            <span className="shrink-0 text-muted-foreground">商户单号</span>
            <CopyText subtle wrap value={liveOrder.merchant_order_no} label="商户单号" />
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {pollQuery.dataUpdatedAt > 0
                ? `上次更新 ${preciseDateTime(new Date(pollQuery.dataUpdatedAt).toISOString())}`
                : pollQuery.isError ? "尚未取得最新状态" : "正在获取状态…"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={manualRefreshing}
              onClick={() => {
                setManualRefreshing(true);
                void pollQuery.refetch().finally(() => setManualRefreshing(false));
              }}
            >
              <ButtonBusyContent pending={manualRefreshing}>
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                刷新状态
              </ButtonBusyContent>
            </Button>
          </div>
        </div>
        {inDialog ? (
          <DialogFooter>{actions}</DialogFooter>
        ) : (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
            {actions}
          </div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      {demoReadOnly && (
        <Alert>
          <AlertDescription>只读演示无法创建测试订单。</AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={siteFieldId}>目标网站</FieldLabel>
          <Select
            items={siteItems}
            value={selectedSite}
            onValueChange={(v) => {
              if (typeof v === "string") {
                setSelectedSite(v);
                setAmountError(null);
                setSubmitError(null);
              }
            }}
            disabled={siteItems.length === 0 || submitting || demoReadOnly}
          >
            <SelectTrigger id={siteFieldId} className="w-full">
              <SelectValue placeholder={sitesLoading ? "正在加载网站…" : "暂无可选网站"} />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false}>
              <SelectGroup>
                {siteItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {!sitesLoading && siteItems.length === 0 && !demoReadOnly && (
            <FieldDescription>
              {accounts.some((account) => account.enabled && account.configured) ? (
                <Link to="/sites/new" onClick={onDone} className="underline underline-offset-4">新建业务网站</Link>
              ) : (
                <Link to="/accounts" onClick={onDone} className="underline underline-offset-4">先配置收款账号</Link>
              )}
            </FieldDescription>
          )}
          {targetSiteMissing && (
            <FieldError>无法加载该网站，请刷新或选择其他网站。</FieldError>
          )}
          {paused ? (
            <FieldDescription>请选择其他网站，或在「基本信息」恢复接单。</FieldDescription>
          ) : needsAccount && (
            <FieldDescription>
              请先<Link to={bound.length === 1 ? `/accounts/${encodeURIComponent(bound[0]!.id)}` : "/accounts"}
                onClick={onDone} className="underline underline-offset-4">配置并启用收款账号</Link>。
            </FieldDescription>
          )}
        </Field>

        <Field data-invalid={Boolean(amountError) || undefined}>
          <FieldLabel htmlFor={amountFieldId} className="tabular-nums">
            测试金额（¥{minimum} – ¥100.00）
          </FieldLabel>
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <InputGroupText className="font-mono">¥</InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id={amountFieldId}
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => {
                setAmountInput(event.target.value);
                if (amountError) setAmountError(null);
              }}
              aria-invalid={Boolean(amountError) || undefined}
              placeholder={minimum}
              className="font-mono tabular-nums"
              disabled={submitting || demoReadOnly}
            />
          </InputGroup>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {[minimum, ...PRESET_AMOUNTS].map((preset) => (
              <Button
                key={preset}
                type="button"
                size="xs"
                aria-pressed={amountInput === preset}
                variant={amountInput === preset ? "secondary" : "outline"}
                className="tabular-nums"
                disabled={submitting || demoReadOnly}
                onClick={() => {
                  setAmountInput(preset);
                  setAmountError(null);
                }}
              >
                ¥{preset}
              </Button>
            ))}
          </div>
          {amountError && <FieldError>{amountError}</FieldError>}
        </Field>
      </FieldGroup>

      {submitError && (
        <Alert variant="destructive">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>无法发起测试收款</AlertTitle>
          <AlertDescription>{submitError}</AlertDescription>
        </Alert>
      )}

      {inDialog ? (
        <DialogFooter>
          {onDone && (
            <Button type="button" variant="outline" disabled={submitting} onClick={onDone}>
              取消
            </Button>
          )}
          <Button
            type="submit"
            disabled={cannotSubmit}
          >
            {submitting ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <ZapIcon data-icon="inline-start" aria-hidden="true" />
            )}
            创建测试订单
          </Button>
        </DialogFooter>
      ) : (
        <div className="flex justify-end gap-2 pt-1">
          {onDone && (
            <Button type="button" variant="outline" disabled={submitting} onClick={onDone}>
              取消
            </Button>
          )}
          <Button
            type="submit"
            disabled={cannotSubmit}
          >
            {submitting ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <ZapIcon data-icon="inline-start" aria-hidden="true" />
            )}
            创建测试订单
          </Button>
        </div>
      )}
    </form>
  );
}

export function TestPaymentDialog() {
  const { testPaymentOpen, closeTestPayment, testPaymentSiteId } = useWorkspace();
  const [submitting, setSubmitting] = useState(false);
  const [sessionKey, setSessionKey] = useState(0);
  const prevOpenRef = useRef(testPaymentOpen);

  useEffect(() => {
    if (testPaymentOpen && !prevOpenRef.current) {
      setSessionKey((k) => k + 1);
    }
    prevOpenRef.current = testPaymentOpen;
  }, [testPaymentOpen]);

  return (
    <Dialog
      open={testPaymentOpen}
      onOpenChange={(open) => {
        if (!open && !submitting) closeTestPayment();
      }}
    >
      <DialogContent data-private-surface="" className="grid-cols-1 sm:max-w-md">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug">发起测试收款</DialogTitle>
          <DialogDescription><TestPaymentDescription /></DialogDescription>
        </DialogHeader>
        <TestPaymentForm
          key={`${sessionKey}-${testPaymentSiteId ?? ""}`}
          defaultSiteId={testPaymentSiteId}
          onDone={closeTestPayment}
          onSubmittingChange={setSubmitting}
          inDialog
        />
      </DialogContent>
    </Dialog>
  );
}
