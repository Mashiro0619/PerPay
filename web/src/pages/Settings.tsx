import { useEffect, useRef, useState } from "react";
import { useIsMutating, useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  ArrowRight,
  Clock,
  DatabaseBackup,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  Wrench,
} from "lucide-react";
import { Navigate, useParams } from "react-router";
import {
  api,
  getRestoreSessionHold,
  queryClient,
  refreshOperationalData,
  result,
  type RuntimeSettings,
  type RuntimeSettingsEnvelope,
} from "@/api/client";
import { maintenanceKey } from "@/api/maintenance";
import { useDraftGuard } from "@/drafts";
import { useOptionalSystemStatus } from "@/features/system-status";
import { useMaintenanceJobs } from "@/hooks/use-maintenance";
import { useHorizontalScrollFade } from "@/hooks/use-scroll-fade";
import { cn } from "@/lib/utils";
import { Link, useDetailBack, useNavigate } from "@/navigation";
import { administratorSessionsKey } from "@/components/administrator-sessions";
import { PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { MobileHeaderActions } from "@/components/site-header";
import { backupFilesKey } from "@/components/backup-files";
import { BackupOverview } from "@/components/backup-status";
import { useSuccessToast } from "@/components/Feedback";
import { MaintenanceJobResult } from "@/components/maintenance-operation";
import {
  ErrorNotice,
  Loading,
  QueryView,
} from "@/components/request-state";
import {
  SettingsEditor,
  type ConfigurationSection,
} from "@/components/SettingsForms";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { SecuritySettings } from "./SecuritySettings";

const SETTINGS_NAV = [
  {
    id: "collection-policy",
    label: "查账轮询策略",
    description: "支付宝账单拉取间隔、超时与并发窗口",
    icon: Clock,
  },
  {
    id: "security",
    label: "登录与访问安全",
    description: "管理员密码、活跃会话管理与后台 IP 白名单",
    icon: ShieldCheck,
  },
  {
    id: "backup",
    label: "数据备份与归档",
    description: "SQLite 定时备份、灾难恢复与冷数据历史归档",
    icon: DatabaseBackup,
  },
  {
    id: "display",
    label: "品牌与公共提示",
    description: "控制台品牌名称与失效收银台说明文案",
    icon: Monitor,
  },
  {
    id: "advanced",
    label: "底层高级参数",
    description: "收银台令牌轮换周期与订单结束后公开查询时长",
    icon: Wrench,
  },
] as const;

export default function Settings() {
  const { section: requestedSection } = useParams();
  const navigate = useNavigate();
  const setSuccess = useSuccessToast();
  const [editorVersion, setEditorVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const { requestDiscard } = useDraftGuard();
  const systemStatus = useOptionalSystemStatus();
  const isConfigured = systemStatus?.status.data?.data.configured === true;
  const navRef = useRef<HTMLElement | null>(null);
  useHorizontalScrollFade(navRef);

  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => result(api.getRuntimeSettings({ signal })),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || nav.scrollWidth <= nav.clientWidth + 2) return;
    const activeEl = nav.querySelector<HTMLElement>('[aria-current="page"]');
    activeEl?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: "instant" });
  }, [requestedSection]);

  if (requestedSection === "notifications") return <Navigate to="/sites" replace />;
  if (requestedSection === "provider" || requestedSection === "collection") {
    return <Navigate to="/settings/accounts" replace />;
  }
  if (!requestedSection) {
    return <Navigate to="/settings/collection-policy" replace />;
  }

  const activeItem =
    SETTINGS_NAV.find((item) => item.id === requestedSection) ?? SETTINGS_NAV[0];

  function refresh() {
    if (getRestoreSessionHold() !== null) {
      void queryClient.invalidateQueries({ queryKey: maintenanceKey });
      return;
    }
    requestDiscard(() => {
      setRefreshing(true);
      void Promise.all([
        settings.refetch(),
        ...(activeItem.id === "security"
          ? [queryClient.invalidateQueries({ queryKey: administratorSessionsKey })]
          : []),
        ...(activeItem.id === "backup"
          ? [
              queryClient.invalidateQueries({ queryKey: backupFilesKey }),
              queryClient.invalidateQueries({ queryKey: ["status"] }),
              queryClient.invalidateQueries({ queryKey: maintenanceKey }),
            ]
          : []),
      ]).then(
        ([response]) => {
          if (!response.isError) {
            setEditorVersion((v) => v + 1);
            setSuccess("");
          }
          setRefreshing(false);
        },
        () => setRefreshing(false),
      );
    });
  }

  function handleInlineSaved(next: RuntimeSettings) {
    queryClient.setQueryData(["settings"], { data: next });
    void refreshOperationalData();
  }

  return (
    <PageShell width="xl" data-settings-section={activeItem.id}>
      <MobileHeaderActions>
        {!isConfigured && (
          <Link
            global
            to="/settings/onboarding"
            aria-label="首次配置向导"
            title="首次配置向导"
            className={buttonVariants({ variant: "ghost", size: "icon" })}
          >
            <Sparkles aria-hidden="true" />
          </Link>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={settings.isFetching || refreshing}
          onClick={refresh}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn((settings.isFetching || refreshing) && "animate-spin")}
          />
        </Button>
      </MobileHeaderActions>
      <PageHeader
        title="系统与安全设置"
        description="管理网关全局查账策略、管理员访问安全、数据库热备份与品牌配置。"
        hideActionsOnMobile
        actions={
          <>
            {!isConfigured && (
              <Link
                global
                to="/settings/onboarding"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Sparkles data-icon="inline-start" />
                首次配置向导
              </Link>
            )}
            <PageRefreshButton
              busy={settings.isFetching || refreshing}
              onClick={refresh}
            />
          </>
        }
      />

      {/* Archetype D: Left Vertical Settings Rail + Right Focused Content */}
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-8">
        <aside className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-16">
          <nav
            ref={navRef}
            aria-label="系统设置分类"
            className="mobile-tabs-scroll flex flex-row flex-nowrap gap-1.5 pb-1 lg:flex-col lg:overflow-visible lg:gap-1 lg:pb-0"
          >
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeItem.id;
              return (
                <Button
                  key={item.id}
                  type="button"
                  size="sm"
                  variant={isActive ? "secondary" : "ghost"}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "h-9 shrink-0 justify-start gap-2 px-3 font-normal lg:w-full",
                    isActive && "font-medium",
                  )}
                  onClick={() => {
                    setSuccess("");
                    void navigate(`/settings/${item.id}`, { global: true });
                  }}
                >
                  <Icon className="size-4 text-muted-foreground" />
                  <span>{item.label}</span>
                </Button>
              );
            })}
          </nav>

          <Separator className="hidden lg:block" />

          <Link
            global
            to="/settings/accounts"
            className="hidden items-center justify-between rounded-xl border bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground lg:flex"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Wallet className="size-3.5" />
              支付宝收款渠道
            </span>
            <ArrowRight className="size-3.5" />
          </Link>
        </aside>

        <div
          className="flex min-w-0 flex-col gap-5"
          data-settings-content
          inert={refreshing}
          aria-busy={refreshing}
        >
          {activeItem.id === "backup" && settings.data === undefined ? (
            <BackupSettingsPending settings={settings} />
          ) : (
            <QueryView query={settings}>
              {({ data }) =>
                activeItem.id === "backup" ? (
                  <>
                    <BackupOverview settings={data} />
                    <Card size="sm" data-settings-archives-card data-settings-summary>
                      <CardHeader data-settings-summary-header>
                        <CardTitle>历史冷数据归档</CardTitle>
                        <CardDescription>
                          将指定日期前已完结的订单与流水导出为独立 SQLite 归档库，释放主库体积。
                        </CardDescription>
                        <CardAction>
                          <Link
                            global
                            to="/settings/archives"
                            className={buttonVariants({
                              variant: "outline",
                              size: "sm",
                            })}
                          >
                            管理历史归档
                            <ArrowRight data-icon="inline-end" />
                          </Link>
                        </CardAction>
                      </CardHeader>
                    </Card>
                  </>
                ) : activeItem.id === "security" ? (
                  <SecuritySettings
                    key={"security:" + editorVersion}
                    settings={data}
                  />
                ) : (
                  <SettingsEditor
                    key={activeItem.id + ":" + editorVersion}
                    section={activeItem.id as ConfigurationSection}
                    settings={data}
                    onSaved={handleInlineSaved}
                    onFeedback={setSuccess}
                  />
                )
              }
            </QueryView>
          )}
        </div>
      </div>
    </PageShell>
  );
}

function BackupSettingsPending({
  settings,
}: {
  settings: UseQueryResult<RuntimeSettingsEnvelope>;
}) {
  const maintenance = useMaintenanceJobs();
  const visibleLatest =
    maintenance.latest && maintenance.latest.kind !== "ARCHIVE"
      ? maintenance.latest
      : null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ErrorNotice
        error={maintenance.error}
        retry={() => void maintenance.refetch()}
      />
      <MaintenanceJobResult job={maintenance.active ?? visibleLatest} />
      {!maintenance.active && !maintenance.requiresLogin && (
        <QueryView query={settings}>{() => null}</QueryView>
      )}
    </div>
  );
}

export function BackupSettingsEditorPage() {
  const setSuccess = useSuccessToast();
  const back = useDetailBack("/settings/backup", "返回数据备份与归档", { global: true });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => result(api.getRuntimeSettings({ signal })),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  return (
    <PageShell width="sm" data-settings-section="backup">
      <PageHeader
        back={back}
        title="编辑自动备份策略"
        description="设置在线数据库与运行配置的定时备份频率和保留份数。"
      />
      <QueryView query={settings}>
        {({ data }) => (
          <SettingsEditor
            section="backup"
            settings={data}
            hideHeading
            onSaved={(next) => {
              queryClient.setQueryData(["settings"], { data: next });
              void refreshOperationalData();
            }}
            onFeedback={setSuccess}
          />
        )}
      </QueryView>
    </PageShell>
  );
}

export function SettingsEditorOverlay() {
  const { section } = useParams();
  const mutating = useIsMutating() > 0;
  if (mutating) return <Loading label="正在保存…" />;
  return (
    <Navigate
      to={`/settings/${encodeURIComponent(section ?? "collection-policy")}`}
      replace
    />
  );
}
