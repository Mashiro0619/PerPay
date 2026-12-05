import { useCallback, useRef, useState } from "react";
import { BookOpen, RefreshCw } from "lucide-react";
import { queryClient } from "@/api/client";
import { useDraftGuard } from "@/drafts";
import { useOptionalSystemStatus } from "@/features/system-status";
import { alipayAccountsKey } from "@/lib/alipay-accounts";
import { useDetailBack } from "@/navigation";
import { PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { MobileHeaderActions } from "@/components/site-header";
import { ErrorNotice } from "@/components/request-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AccountOnboarding } from "./AccountOnboarding";

export default function Onboarding() {
  const back = useDetailBack("/", "返回控制台");
  const [editorVersion, setEditorVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [accountFlowLocked, setAccountFlowLocked] = useState(false);
  const accountFlowLock = useRef(false);
  const [refreshError, setRefreshError] = useState<Error | null>(null);

  const onRefreshLockChange = useCallback((locked: boolean) => {
    accountFlowLock.current = locked;
    setAccountFlowLocked(locked);
  }, []);

  const { requestDiscard } = useDraftGuard();
  const sharedStatus = useOptionalSystemStatus();

  function reload() {
    requestDiscard(() => {
      if (accountFlowLock.current) return;
      setRefreshing(true);
      setRefreshError(null);
      void Promise.all([
        sharedStatus?.status.refetch({ throwOnError: true }),
        queryClient.refetchQueries(
          { queryKey: alipayAccountsKey, type: "active" },
          { throwOnError: true },
        ),
        queryClient.refetchQueries(
          { queryKey: ["onboarding", "sites"], type: "active" },
          { throwOnError: true },
        ),
        queryClient.refetchQueries(
          { queryKey: ["site-create-defaults"], type: "active" },
          { throwOnError: true },
        ),
      ]).then(
        () => {
          setEditorVersion((value) => value + 1);
          setRefreshing(false);
        },
        (error: unknown) => {
          setRefreshError(
            error instanceof Error ? error : new Error("刷新失败，请重试。"),
          );
          setRefreshing(false);
        },
      );
    });
  }

  const busy = refreshing || Boolean(sharedStatus?.status.isFetching);

  return (
    <PageShell width="md" data-onboarding-workspace>
      <MobileHeaderActions>
        <a
          data-external-link
          aria-label="开放平台图文指南"
          title="开放平台图文指南"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          href="https://github.com/Mashiro0619/PerPay/blob/main/docs/alipay-setup.md"
          target="_blank"
          rel="noopener noreferrer"
        >
          <BookOpen aria-hidden="true" />
        </a>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={busy || accountFlowLocked}
          onClick={reload}
        >
          <RefreshCw aria-hidden="true" className={cn(busy && "animate-spin")} />
        </Button>
      </MobileHeaderActions>
      <PageHeader
        back={{ ...back, global: true }}
        title="首次收款配置向导"
        description="按步骤完成支付宝账号连接、接入首个商户网站并发起一笔真实扫码测试。"
        hideActionsOnMobile
        actions={
          <>
            <a
              data-external-link
              className={buttonVariants({ variant: "outline", size: "sm" })}
              href="https://github.com/Mashiro0619/PerPay/blob/main/docs/alipay-setup.md"
              target="_blank"
              rel="noopener noreferrer"
            >
              <BookOpen data-icon="inline-start" />
              开放平台图文指南
            </a>
            <PageRefreshButton
              busy={busy}
              disabled={accountFlowLocked}
              onClick={reload}
            />
          </>
        }
      />

      <ErrorNotice scope="page" error={refreshError} retry={reload} />

      <div className="min-w-0" inert={refreshing} aria-busy={refreshing}>
        <AccountOnboarding
          instanceId={sharedStatus?.status.data?.data.instance_id ?? null}
          refreshVersion={editorVersion}
          onRefreshLockChange={onRefreshLockChange}
        />
      </div>
    </PageShell>
  );
}
