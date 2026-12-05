import { Fragment, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import {
  api,
  queryClient,
  refreshOperationalData,
  result,
  type AlipayAccount,
  type LedgerManualScanRequest,
} from "@/api/client";
import { isReadOnlyDemo } from "@/demo-mode";
import { accountHealth, accountHealthTone, accountState, accountStateTone } from "@/lib/alipay-accounts";
import { manualScanActive, manualScanUnavailable } from "@/lib/manual-ledger-scan";
import { Link } from "@/navigation";
import { AlipayAccountIdentity } from "@/components/alipay-account-identity";
import { ListDateTime } from "@/components/list-primitives";
import { ErrorNotice } from "@/components/request-state";
import { StatusPill } from "@/components/admin/status-pill";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/admin-empty";
import { Item, ItemActions, ItemContent, ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function AlipayAccountStatus({
  accounts,
  source,
  snapshotUpdatedAt,
}: {
  accounts: readonly AlipayAccount[];
  source: string;
  snapshotUpdatedAt: number;
}) {
  return (
    <Card className="runtime-accounts-card">
      <CardHeader className="runtime-accounts-header">
        <CardTitle role="heading" aria-level={2}>支付宝账号查账</CardTitle>
        <CardDescription>
          各账号独立查账，暂停新订单的账号仍继续处理原有订单。
        </CardDescription>
        <CardAction>
          <Link global to="/settings/accounts" className={buttonVariants({ variant: "ghost", size: "xs" })}>
            账号管理<ArrowRight data-icon="inline-end" />
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent>
        {accounts.length > 0 ? (
          <ItemGroup className="gap-0">
            {accounts.map((account, index) => {
              const scannable = account.environment === "PRODUCTION" && account.configured;
              return (
                <Fragment key={account.id}>
                  {index > 0 && <ItemSeparator className="my-0" />}
                  <Item
                    size="sm"
                    className="account-runtime-row justify-between gap-x-4 gap-y-2.5 rounded-none border-0 px-0 py-3.5 first:pt-0 last:pb-0"
                    data-account-runtime={account.id}
                  >
                    <ItemContent className="min-w-0 flex-1 basis-56 gap-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2" data-account-runtime-heading>
                        <AlipayAccountIdentity id={account.id} name={account.name} />
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <StatusPill tone={accountStateTone(account)} dot={false}>
                            {accountState(account)}
                          </StatusPill>
                          {scannable && (
                            <StatusPill tone={accountHealthTone(account)}>
                              {accountHealth(account)}
                            </StatusPill>
                          )}
                        </div>
                      </div>
                      {scannable && (
                        <p className="text-xs text-muted-foreground tabular-nums" data-account-runtime-time>
                          {account.health?.last_success_at
                            ? <>最近成功查账：<ListDateTime value={account.health.last_success_at} inline /></>
                            : "尚无成功查账记录"}
                        </p>
                      )}
                    </ItemContent>
                    {scannable ? (
                      <ItemActions>
                        <AccountScan key={source + ":" + account.revision} account={account} snapshotUpdatedAt={snapshotUpdatedAt} />
                      </ItemActions>
                    ) : account.environment === "PRODUCTION" && !account.configured ? (
                      <ItemActions>
                        <Link
                          global
                          to={`/settings/accounts/${encodeURIComponent(account.id)}`}
                          className={buttonVariants({ variant: "outline", size: "sm" })}
                        >
                          继续配置
                        </Link>
                      </ItemActions>
                    ) : null}
                  </Item>
                </Fragment>
              );
            })}
          </ItemGroup>
        ) : (
          <Empty className="border-0 p-4">
            <EmptyHeader>
              <EmptyTitle>尚未添加支付宝账号。</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

function AccountScan({ account, snapshotUpdatedAt }: { account: AlipayAccount; snapshotUpdatedAt: number }) {
  const [accepted, setAccepted] = useState<{
    request: LedgerManualScanRequest;
    snapshotUpdatedAt: number;
    refreshed: boolean;
  } | null>(null);
  const scan = useMutation({
    networkMode: "always",
    mutationFn: () =>
      result(
        api.requestLedgerScan({ body: { alipay_account_id: account.id } }),
      ),
    onSuccess: ({ data }) => {
      setAccepted({ request: data, snapshotUpdatedAt, refreshed: false });
      void refreshOperationalData({ includeStatus: false });
      // Keep the receipt until a new status read has settled. That read also
      // retires requests discarded by a runtime restart.
      void queryClient.invalidateQueries({ queryKey: ["status"] }).then(() => {
        setAccepted(current => current?.request.id === data.id ? { ...current, refreshed: true } : current);
      });
    },
  });
  const serverRequest = account.manual_scan?.request;
  const submittedRequest = accepted && (!accepted.refreshed || accepted.snapshotUpdatedAt === snapshotUpdatedAt)
    ? accepted.request : null;
  const request =
    submittedRequest &&
    (!serverRequest ||
      (submittedRequest.id !== serverRequest.id &&
        Date.parse(submittedRequest.requested_at) >
          Date.parse(serverRequest.requested_at)))
      ? submittedRequest
      : serverRequest;
  const active = manualScanActive(request);
  const demo = isReadOnlyDemo();
  const unavailableHint = demo
    ? "只读演示模式下不可触发实时查账。"
    : !account.manual_scan
      ? "当前环境未启用实时查账调度。"
      : !account.manual_scan.available
        ? account.manual_scan.unavailable_reason === "not_configured" && account.configured
          ? "当前环境未启用实时查账调度。"
          : manualScanUnavailable[account.manual_scan.unavailable_reason ?? "stopped"]
        : undefined;
  const disabled = demo || scan.isPending || active || !account.manual_scan?.available;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-account-runtime-actions>
      <Button
        variant="outline"
        size="sm"
        className="max-sm:h-9"
        disabled={disabled}
        title={disabled ? (unavailableHint ?? undefined) : undefined}
        onClick={() => scan.mutate()}
        aria-label={"立即查账：" + account.name}
      >
        {(scan.isPending || active) && <Spinner aria-hidden="true" data-icon="inline-start" />}
        {scan.isPending ? "正在提交…" : active ? "查账处理中…" : "立即查账"}
      </Button>
      {request && !active && (
        <span className="text-sm text-muted-foreground">
          {request.state === "FAILED"
            ? "本次查账失败"
            : request.outcome === "COMPLETED"
              ? "本次查账完成"
              : request.outcome === "PARTIAL"
                ? "本次部分完成"
                : "本次未执行查账"}
        </span>
      )}
      <ErrorNotice error={scan.error} />
    </div>
  );
}
