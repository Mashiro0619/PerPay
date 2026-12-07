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
import { refreshOperationalData, type Order } from "@/api/client";
import { StatusPill } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { money, parseAmount, preciseDateTime, safeCheckoutUrl } from "@/lib/format";
import { useOperationKey } from "@/lib/idempotency";
import { orderPrimaryStatus } from "@/lib/labels";
import { scopedPath } from "@/lib/scope";
import { createTestPayment, fetchOrderDetail, orderCheckoutRedirectUrl } from "@/lib/site-api";
import { CopyText } from "./copy-text";

const PRESET_AMOUNTS = ["0.01", "0.10", "1.00", "5.00"] as const;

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

  const [selectedSite, setSelectedSite] = useState<string>(() => {
    const candidate = defaultSiteId ?? siteId ?? sites[0]?.client_id ?? "";
    return sites.some((s) => s.client_id === candidate) ? candidate : "";
  });
  const [amountInput, setAmountInput] = useState("0.01");
  const [nonce, setNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Order | null>(null);
  const lastTerminalRef = useRef<string | null>(null);

  const targetScope = siteId ? selectedSite : null;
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

  useEffect(() => {
    const valid = selectedSite && sites.some((s) => s.client_id === selectedSite);
    if (!valid && (defaultSiteId || siteId || sites[0]?.client_id)) {
      const next =
        (defaultSiteId && sites.some((s) => s.client_id === defaultSiteId) ? defaultSiteId : null) ??
        (siteId && sites.some((s) => s.client_id === siteId) ? siteId : null) ??
        sites[0]?.client_id ??
        "";
      if (next !== selectedSite) setSelectedSite(next);
    }
  }, [defaultSiteId, siteId, sites, selectedSite]);

  const siteItems = useMemo(
    () =>
      sites.map((s) => ({
        value: s.client_id,
        label: s.configuration.accepting_orders
          ? s.configuration.name
          : `${s.configuration.name}（已暂停接单）`,
      })),
    [sites],
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!selectedSite) {
      setError("请先选择一个业务网站。");
      return;
    }
    let cents: number;
    try {
      cents = parseAmount(amountInput, 10_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "金额格式无效。");
      return;
    }

    setSubmitting(true);
    onSubmittingChange?.(true);
    try {
      const testPaymentId = getOpKey({ selectedSite, cents, nonce });
      const res = await createTestPayment(siteId, selectedSite, testPaymentId, cents);
      setCreated(res.data);
      getOpKey.reset();
      toast.add({ title: "测试收款订单已创建", type: "success" });
      await refreshOperationalData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "创建测试订单失败。");
    } finally {
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  };

  if (created && liveOrder) {
    const rawUrl = (created as { checkout_url?: string }).checkout_url;
    const checkoutHref =
      (rawUrl ? safeCheckoutUrl(rawUrl) : null) ??
      orderCheckoutRedirectUrl(targetScope, created.order_id);
    const confirmed = liveOrder.payment.status === "CONFIRMED";
    const disputed = liveOrder.payment.status === "DISPUTED";
    const canPay = liveOrder.payment.status === "UNPAID" && liveOrder.checkout.status === "OPEN";
    const accountLabel =
      liveOrder.alipay_account_name ??
      accounts.find((a) => a.id === liveOrder.alipay_account_id)?.name ??
      liveOrder.alipay_account_id ??
      "—";
    const receivedCents = liveOrder.payment.received_amount_cents;
    const statusSpec = orderPrimaryStatus(liveOrder.payment.status, liveOrder.checkout.status);
    const orderHref = scopedPath(`/orders/${encodeURIComponent(created.order_id)}`, targetScope);

    const statusTitle = confirmed
      ? "收款已自动确认"
      : disputed
        ? "收款存在异常，需要核对"
        : liveOrder.checkout.status === "EXPIRED"
          ? "收银台已过期"
          : liveOrder.checkout.status === "CLOSED"
            ? "收银台已关闭"
            : "等待付款确认";
    const statusDesc = confirmed
      ? "支付宝流水已自动匹配并入账，后台统计与订单列表已同步刷新。"
      : disputed
        ? "请进入订单详情核对实收金额与流水记录，切勿重复付款。"
        : canPay
          ? "打开收银台完成小额扫码，此处每 5 秒自动检测入账结果。"
          : "当前收银台已结束；如已转账请点击刷新或进入订单详情核对。";
    const StatusIcon = confirmed
      ? CheckCircle2Icon
      : disputed || pollQuery.isError
        ? AlertCircleIcon
        : Clock3Icon;

    const actions = (
      <>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            lastTerminalRef.current = null;
            setCreated(null);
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
      <div className="flex flex-col gap-4">
        <Alert role="status" variant={disputed ? "destructive" : "default"}>
          <StatusIcon
            aria-hidden="true"
            className={confirmed ? "text-success-foreground" : undefined}
          />
          <AlertTitle className="flex flex-wrap items-center justify-between gap-2">
            <span>{statusTitle}</span>
            <StatusPill spec={statusSpec} size="xs" pulse={canPay} />
          </AlertTitle>
          <AlertDescription>{statusDesc}</AlertDescription>
        </Alert>

        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs text-muted-foreground">实际应付</span>
            <span className="text-2xl font-semibold tracking-tight tabular-nums">
              {money(liveOrder.payable_amount_cents)}
            </span>
          </div>
          {liveOrder.payable_amount_cents !== liveOrder.requested_amount_cents && (
            <p className="text-xs text-muted-foreground tabular-nums">
              原始金额 {money(liveOrder.requested_amount_cents)}，已自动分配防重应付尾数
            </p>
          )}
          {receivedCents !== null && (
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
              <span className="text-muted-foreground">实收金额</span>
              <span className="font-medium text-foreground">{money(receivedCents)}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">收款账号</span>
            <span className="truncate font-medium text-foreground">{accountLabel}</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="shrink-0 text-muted-foreground">商户单号</span>
            <CopyText subtle value={liveOrder.merchant_order_no} label="商户单号" />
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {pollQuery.dataUpdatedAt > 0
                ? `最近检测：${preciseDateTime(new Date(pollQuery.dataUpdatedAt).toISOString())}`
                : "准备检测状态…"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={pollQuery.isFetching}
              onClick={() => void pollQuery.refetch()}
            >
              {pollQuery.isFetching ? (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              ) : (
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              )}
              刷新状态
            </Button>
          </div>
        </div>
        {inDialog ? (
          <DialogFooter>{actions}</DialogFooter>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
      {demoReadOnly && (
        <Alert>
          <AlertDescription>当前为只读演示环境，无法发起真实测试收款。</AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={siteFieldId}>目标网站</FieldLabel>
          <Select
            items={siteItems}
            value={selectedSite}
            onValueChange={(v) => {
              if (typeof v === "string") setSelectedSite(v);
            }}
            disabled={sites.length === 0 || submitting || demoReadOnly}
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
          {sites.length === 0 && (
            <FieldDescription>尚未创建业务网站，请先新建网站。</FieldDescription>
          )}
        </Field>

        <Field data-invalid={Boolean(error) || undefined}>
          <FieldLabel htmlFor={amountFieldId} className="tabular-nums">
            测试金额（¥0.01 – ¥100.00）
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
                if (error) setError(null);
              }}
              aria-invalid={Boolean(error) || undefined}
              placeholder="0.01"
              className="font-mono tabular-nums"
              disabled={submitting || demoReadOnly}
            />
          </InputGroup>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {PRESET_AMOUNTS.map((preset) => (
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
                  setError(null);
                }}
              >
                ¥{preset}
              </Button>
            ))}
          </div>
          {error && <FieldError>{error}</FieldError>}
        </Field>
      </FieldGroup>

      {inDialog ? (
        <DialogFooter>
          {onDone && (
            <Button type="button" variant="outline" disabled={submitting} onClick={onDone}>
              取消
            </Button>
          )}
          <Button type="submit" disabled={submitting || demoReadOnly || sites.length === 0}>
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
          <Button type="submit" disabled={submitting || demoReadOnly || sites.length === 0}>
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

  return (
    <Dialog
      open={testPaymentOpen}
      onOpenChange={(open) => {
        if (!open && !submitting) closeTestPayment();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setSessionKey((k) => k + 1);
      }}
    >
      <DialogContent data-private-surface="" className="sm:max-w-md">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug">发起测试收款</DialogTitle>
          <DialogDescription>
            创建一笔小额订单，验证收银台展示、查账自动匹配与回调通知链路。
          </DialogDescription>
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
