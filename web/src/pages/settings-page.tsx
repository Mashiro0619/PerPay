import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import {
  AlertCircleIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  LaptopIcon,
  LogOutIcon,
  PaletteIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
} from "lucide-react";
import { cn } from "cn";
import {
  api,
  queryClient,
  result,
  type AdminLoginSession,
  type CollectionPolicyRequest,
  type DashboardChartType,
  type SitePolicy,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsSectionRow } from "@/components/detail-layout";
import { DirtyBar } from "@/components/dirty-bar";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useDraftNavigation } from "@/context/drafts";
import { settingsKey, statusKey, useWorkspace } from "@/context/workspace";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import { CheckoutStudio } from "@/features/checkout-studio/checkout-studio";
import { CheckoutThemeLibraryDialog } from "@/features/checkout-studio/checkout-theme-library-dialog";
import {
  IntegerInput,
  NotificationPolicyCard,
  OrderPolicyCard,
} from "@/features/sites/site-policy-fields";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import {
  backupIntervalLabel,
  durationLabel,
  MIN_ADMIN_PASSWORD_CHARACTERS,
  preciseDateTime,
  validatePassword,
} from "@/lib/format";
import { sessionActivity, sessionDevice } from "@/lib/session-device";
import {
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
} from "../../../src/shared/checkout-display";

type SettingsGroup = "display" | "security" | "defaults" | "backup";

const NAV_ITEMS: ReadonlyArray<{ value: SettingsGroup; label: string }> = [
  { value: "display", label: "常规与品牌" },
  { value: "security", label: "安全与访问" },
  { value: "defaults", label: "查账与默认" },
  { value: "backup", label: "备份与高级" },
];

const CHART_TYPE_OPTIONS: ReadonlyArray<{
  value: DashboardChartType;
  label: string;
}> = [
  { value: "AREA", label: "趋势" },
  { value: "BAR", label: "柱状" },
  { value: "CUMULATIVE", label: "累计" },
];

function MiniChartWireframe({ type }: { type: DashboardChartType }) {
  if (type === "AREA") {
    return (
      <svg viewBox="0 0 64 28" aria-hidden="true" className="size-full">
        <path
          d="M2 22 L14 16 L26 19 L38 9 L50 13 L62 6 L62 26 L2 26 Z"
          className="fill-foreground/15"
        />
        <path
          d="M2 22 L14 16 L26 19 L38 9 L50 13 L62 6"
          fill="none"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="stroke-foreground"
        />
      </svg>
    );
  }
  if (type === "BAR") {
    return (
      <svg viewBox="0 0 64 28" aria-hidden="true" className="size-full">
        <rect x={4} y={16} width={7} height={10} rx={1.5} className="fill-foreground/45" />
        <rect x={14} y={11} width={7} height={15} rx={1.5} className="fill-foreground/65" />
        <rect x={24} y={14} width={7} height={12} rx={1.5} className="fill-foreground/55" />
        <rect x={34} y={6} width={7} height={20} rx={1.5} className="fill-foreground" />
        <rect x={44} y={10} width={7} height={16} rx={1.5} className="fill-foreground/75" />
        <rect x={54} y={8} width={7} height={18} rx={1.5} className="fill-foreground/85" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 64 28" aria-hidden="true" className="size-full">
      <line x1={2} y1={25} x2={62} y2={25} className="stroke-border" strokeWidth={1} />
      <path
        d="M2 25 L14 23 L26 19 L38 14 L50 9 L61 5 L61 25 Z"
        className="fill-foreground/12"
      />
      <path
        d="M2 25 L14 23 L26 19 L38 14 L50 9 L61 5"
        fill="none"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-foreground"
      />
      <circle cx={61} cy={5} r={2} className="fill-foreground" />
    </svg>
  );
}

function normalizeChartType(raw: unknown): DashboardChartType {
  return raw === "BAR" || raw === "CUMULATIVE" ? raw : "AREA";
}

/** Keep all runtime-settings revision caches aligned after any PUT to prevent 409 conflicts. */
function syncRuntimeSettingsCaches(envelope: unknown, skipKey?: "admin-access" | "collection-policy") {
  queryClient.setQueryData(settingsKey, envelope);
  if (skipKey !== "admin-access") {
    void queryClient.invalidateQueries({ queryKey: ["admin-access"] });
  }
  if (skipKey !== "collection-policy") {
    void queryClient.invalidateQueries({ queryKey: ["collection-policy"] });
  }
}

/** Maps both new 4-group slugs and all legacy 7-tab URLs cleanly without 404s. */
function parseGroup(raw: string | undefined): SettingsGroup {
  if (raw === "security" || raw === "admin-access") return "security";
  if (raw === "defaults" || raw === "collection-policy" || raw === "site-defaults") {
    return "defaults";
  }
  if (raw === "backup" || raw === "advanced") return "backup";
  return "display";
}

function groupToPath(group: SettingsGroup): string {
  if (group === "display") return "/settings";
  if (group === "security") return "/settings/security";
  if (group === "defaults") return "/settings/site-defaults";
  return "/settings/backup";
}

const POLLING_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  recommended?: boolean;
  summary: string;
  detail: string;
  values: Omit<CollectionPolicyRequest, "revision">;
}> = [
  {
    id: "fast",
    label: "高频活跃",
    summary: "待付 5s · 空闲 120s",
    detail: "有待付订单时 5 秒极速查账，无单期间每 2 分钟保活",
    values: {
      active_scan_interval_seconds: 5,
      scan_interval_seconds: 120,
      minimum_scan_interval_seconds: 5,
      safety_lag_seconds: 10,
      timeout_milliseconds: 8_000,
      maximum_success_age_seconds: 300,
    },
  },
  {
    id: "balanced",
    label: "标准均衡",
    recommended: true,
    summary: "待付 8s · 空闲 180s",
    detail: "日常 8 秒快速确认，空闲每 3 分钟保活，兼顾体验与配额",
    values: {
      active_scan_interval_seconds: 8,
      scan_interval_seconds: 180,
      minimum_scan_interval_seconds: 8,
      safety_lag_seconds: 15,
      timeout_milliseconds: 10_000,
      maximum_success_age_seconds: 420,
    },
  },
  {
    id: "quiet",
    label: "低频省流",
    summary: "待付 15s · 空闲 300s",
    detail: "适合低频订单场景，空闲每 5 分钟探活，尽量减少接口轮询",
    values: {
      active_scan_interval_seconds: 15,
      scan_interval_seconds: 300,
      minimum_scan_interval_seconds: 10,
      safety_lag_seconds: 30,
      timeout_milliseconds: 15_000,
      maximum_success_age_seconds: 660,
    },
  },
];

const BACKUP_PRESETS = [
  { seconds: 21_600, label: "6 小时" },
  { seconds: 43_200, label: "12 小时" },
  { seconds: 86_400, label: "每天" },
  { seconds: 259_200, label: "3 天" },
  { seconds: 604_800, label: "每周" },
] as const;

const UNIT_ITEMS = [
  { value: "hours", label: "小时" },
  { value: "days", label: "天" },
];

/**
 * Consolidated 4-group settings layout with a single horizontal pill tab bar
 * across desktop & mobile (no 3-column crush at narrow desktop widths, no duplicate h1).
 */
export function SettingsPage() {
  const { tab: rawTab } = useParams();
  const navigate = useNavigate();
  const group = parseGroup(rawTab);
  const { demoReadOnly } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const { settings, settingsError, refetchSettings } = useWorkspace();
  const [activeDirty, setActiveDirty] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<SettingsGroup | null>(null);
  const tabScrollRef = useScrollFade<HTMLDivElement>(group);

  useEffect(() => {
    setActiveDirty(false);
  }, [group]);

  const goToGroup = (next: SettingsGroup) => {
    setActiveDirty(false);
    allowNextNavigation();
    void navigate(groupToPath(next), { replace: true });
  };

  const switchGroup = (next: SettingsGroup) => {
    if (next === group) return;
    if (activeDirty) {
      setPendingGroup(next);
      return;
    }
    goToGroup(next);
  };

  const renderSettingsGate = (node: React.ReactNode) => {
    if (settings) return node;
    if (settingsError) {
      return <ErrorState error={settingsError} onRetry={() => refetchSettings()} />;
    }
    return <Skeleton className="h-56 w-full rounded-xl" />;
  };

  return (
    <PageShell width="md">
      <Tabs
        value={group}
        onValueChange={(v) => {
          if (v === "display" || v === "security" || v === "defaults" || v === "backup") {
            switchGroup(v);
          }
        }}
        className="max-w-full min-w-0"
      >
        <TabsList
          ref={tabScrollRef}
          className="grid w-full grid-cols-4 sm:inline-flex sm:w-auto"
        >
          {NAV_ITEMS.map((item) => (
            <TabsTrigger
              key={item.value}
              value={item.value}
              className="min-w-0 px-1.5 text-xs sm:shrink-0 sm:px-3 sm:text-sm"
            >
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="min-w-0">
        {group === "display" &&
          renderSettingsGate(
            <DisplaySection disabled={demoReadOnly} onDirtyChange={setActiveDirty} />,
          )}
        {group === "security" && (
          <SecurityAndAccessSection disabled={demoReadOnly} onDirtyChange={setActiveDirty} />
        )}
        {group === "defaults" && (
          <PollingAndDefaultsSection disabled={demoReadOnly} onDirtyChange={setActiveDirty} />
        )}
        {group === "backup" &&
          renderSettingsGate(
            <BackupAndAdvancedSection
              disabled={demoReadOnly}
              defaultAdvancedOpen={rawTab === "advanced"}
              onDirtyChange={setActiveDirty}
            />,
          )}
      </div>

      <ConfirmDialog
        open={pendingGroup !== null}
        onOpenChange={(open) => !open && setPendingGroup(null)}
        title="放弃未保存的更改？"
        description="当前分组存在尚未保存的修改，切换后这些草稿更改将会丢失。"
        confirmLabel="放弃并切换"
        destructive
        onConfirm={() => {
          if (pendingGroup) {
            const target = pendingGroup;
            setPendingGroup(null);
            goToGroup(target);
          }
        }}
      />
    </PageShell>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. 常规与品牌 (drops noisy 5-checkbox meta-UI, preserves backend fields)    */
/* -------------------------------------------------------------------------- */
function DisplaySection({
  disabled,
  onDirtyChange,
}: {
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { settings } = useWorkspace();
  const s = settings!;

  const initialChartType = normalizeChartType(s.display.dashboard_chart_type);
  const [systemName, setSystemName] = useState(s.display.system_name ?? "PerPay");
  const [chartType, setChartType] = useState<DashboardChartType>(initialChartType);
  const [notFoundDetail, setNotFoundDetail] = useState(s.display.checkout_not_found_detail ?? "");
  const [baseSnapshot, setBaseSnapshot] = useState(() => ({
    systemName: s.display.system_name ?? "PerPay",
    chartType: initialChartType,
    notFoundDetail: s.display.checkout_not_found_detail ?? "",
  }));
  const [baseRevision, setBaseRevision] = useState(s.revision);
  const [saving, setSaving] = useState(false);

  const dirty =
    systemName !== baseSnapshot.systemName ||
    chartType !== baseSnapshot.chartType ||
    notFoundDetail !== baseSnapshot.notFoundDetail;
  const isDirtyRef = useRef(dirty);
  isDirtyRef.current = dirty;

  useEffect(() => {
    if (isDirtyRef.current) return;
    const nextName = s.display.system_name ?? "PerPay";
    const nextChart = normalizeChartType(s.display.dashboard_chart_type);
    const nextNotFound = s.display.checkout_not_found_detail ?? "";
    setBaseRevision(s.revision);
    setBaseSnapshot({ systemName: nextName, chartType: nextChart, notFoundDetail: nextNotFound });
    setSystemName(nextName);
    setChartType(nextChart);
    setNotFoundDetail(nextNotFound);
  }, [s.revision]);

  const locked = disabled || saving;

  useEffect(() => {
    onDirtyChange(dirty && !disabled);
    return () => onDirtyChange(false);
  }, [dirty, disabled, onDirtyChange]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await result(
        api.updateDisplaySettings({
          body: {
            revision: baseRevision,
            system_name: systemName.trim() || "PerPay",
            checkout_not_found_detail: notFoundDetail.trim() || null,
            dashboard_chart_type: chartType,
          },
        }),
      );
      syncRuntimeSettingsCaches(res);
      const nextName = res.data.display.system_name ?? "PerPay";
      const nextChart = normalizeChartType(res.data.display.dashboard_chart_type);
      const nextNotFound = res.data.display.checkout_not_found_detail ?? "";
      setBaseRevision(res.data.revision);
      setBaseSnapshot({ systemName: nextName, chartType: nextChart, notFoundDetail: nextNotFound });
      setSystemName(nextName);
      setChartType(nextChart);
      setNotFoundDetail(nextNotFound);
      toast.add({ title: "常规与品牌设置已保存", type: "success" });
    } catch (err) {
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="实例品牌"
          description="展示在登录页、侧边栏顶部与浏览器标签页。"
        >
          <div className="max-w-lg">
            <Field>
              <FieldLabel htmlFor="ds-sysname">系统名称</FieldLabel>
              <Input
                id="ds-sysname"
                maxLength={40}
                value={systemName}
                disabled={locked}
                placeholder="PerPay"
                onChange={(e) => setSystemName(e.target.value)}
              />
            </Field>
          </div>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="总览图表"
          description="控制总览页趋势图的默认展示样式。"
        >
          <Field>
            <FieldLabel>默认图表类型</FieldLabel>
            <ToggleGroup
              value={[chartType]}
              onValueChange={(vals) => {
                const next = vals[0];
                if (next === "AREA" || next === "BAR" || next === "CUMULATIVE") {
                  setChartType(next);
                }
              }}
              variant="outline"
              spacing={2}
              disabled={locked}
              aria-label="默认图表类型"
              className="grid max-w-lg grid-cols-3 gap-2.5"
            >
              {CHART_TYPE_OPTIONS.map((opt) => {
                const active = chartType === opt.value;
                return (
                  <ToggleGroupItem
                    key={opt.value}
                    value={opt.value}
                    className={cn(
                      "flex h-auto flex-col items-center gap-1.5 rounded-lg border px-3 py-3 text-center font-normal transition-colors",
                      active
                        ? "border-foreground bg-accent text-accent-foreground"
                        : "bg-card hover:bg-muted/35",
                    )}
                  >
                    <span className="block h-8 w-16 shrink-0">
                      <MiniChartWireframe type={opt.value} />
                    </span>
                    <span className="text-xs font-medium">{opt.label}</span>
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
          </Field>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="兜底提示文案"
          description="买家打开已失效或不完整的收银台链接时显示。"
        >
          <div className="max-w-lg">
            <Field>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="ds-notfound">收银台链接失效提示</FieldLabel>
                <span
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    notFoundDetail.length >= 200
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {notFoundDetail.length}/200
                </span>
              </div>
              <Textarea
                id="ds-notfound"
                rows={3}
                maxLength={200}
                value={notFoundDetail}
                disabled={locked}
                placeholder="链接已失效或不完整，请向商家获取新链接。"
                onChange={(e) => setNotFoundDetail(e.target.value)}
              />
            </Field>
          </div>
        </SettingsSectionRow>
      </div>

      <DirtyBar
        dirty={dirty && !disabled}
        saving={saving}
        onSave={() => void handleSave()}
        onReset={() => {
          const nextName = s.display.system_name ?? "PerPay";
          const nextChart = normalizeChartType(s.display.dashboard_chart_type);
          const nextNotFound = s.display.checkout_not_found_detail ?? "";
          setBaseRevision(s.revision);
          setBaseSnapshot({ systemName: nextName, chartType: nextChart, notFoundDetail: nextNotFound });
          setSystemName(nextName);
          setChartType(nextChart);
          setNotFoundDetail(nextNotFound);
        }}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. 安全与访问 (Password + Active Sessions + IP Allowlist in one calm flow)  */
/* -------------------------------------------------------------------------- */
function SecurityAndAccessSection({
  disabled,
  onDirtyChange,
}: {
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const navigate = useNavigate();
  const { forceSignedOut } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();

  // Password form state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwErrorField, setPwErrorField] = useState<"current" | "new" | "confirm" | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  // Sessions state
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["admin-sessions"],
    queryFn: ({ signal }) => result(api.listAdministratorSessions({ signal })),
  });
  const sessions: readonly AdminLoginSession[] = sessionsQuery.data?.data ?? [];
  const otherCount = sessions.filter((x) => !x.is_current).length;

  // IP Allowlist state
  const accessQuery = useQuery({
    queryKey: ["admin-access"],
    queryFn: ({ signal }) => result(api.getAdminAccessSettings({ signal })),
  });
  const accessData = accessQuery.data?.data;
  const [ipEnabled, setIpEnabled] = useState(() => accessData?.enabled ?? false);
  const [cidrs, setCidrs] = useState<string[]>(() => (accessData ? [...accessData.cidrs] : []));
  const [newCidr, setNewCidr] = useState("");
  const [cidrHint, setCidrHint] = useState<string | null>(null);
  const [ipSaving, setIpSaving] = useState(false);
  const [accessSyncedRev, setAccessSyncedRev] = useState<number | null>(() =>
    accessData ? accessData.revision : null,
  );
  const [accessBase, setAccessBase] = useState<{ enabled: boolean; cidrs: string[] } | null>(() =>
    accessData ? { enabled: accessData.enabled, cidrs: [...accessData.cidrs] } : null,
  );

  // Synchronously seed IP allowlist state when cached/fetched data arrives (no Switch OFF->ON flash).
  if (accessData && accessSyncedRev === null) {
    setAccessSyncedRev(accessData.revision);
    setAccessBase({ enabled: accessData.enabled, cidrs: [...accessData.cidrs] });
    setIpEnabled(accessData.enabled);
    setCidrs([...accessData.cidrs]);
  }

  const pendingCidr = newCidr.trim();
  const ipDirty = Boolean(
    accessData &&
      accessSyncedRev !== null &&
      accessBase !== null &&
      (ipEnabled !== accessBase.enabled ||
        JSON.stringify(cidrs) !== JSON.stringify(accessBase.cidrs) ||
        (pendingCidr.length > 0 && !cidrs.includes(pendingCidr))),
  );
  const ipDirtyRef = useRef(ipDirty);
  ipDirtyRef.current = ipDirty;

  useEffect(() => {
    if (!accessData) return;
    if (accessSyncedRev === accessData.revision) return;
    if (accessSyncedRev !== null && ipDirtyRef.current) return;
    setAccessSyncedRev(accessData.revision);
    setAccessBase({ enabled: accessData.enabled, cidrs: [...accessData.cidrs] });
    setIpEnabled(accessData.enabled);
    setCidrs([...accessData.cidrs]);
  }, [accessData?.revision, accessSyncedRev]);

  useEffect(() => {
    onDirtyChange(ipDirty && !disabled);
    return () => onDirtyChange(false);
  }, [ipDirty, disabled, onDirtyChange]);

  const currentIpCidr = accessData?.current_ip
    ? accessData.current_ip.includes(":")
      ? `${accessData.current_ip}/128`
      : `${accessData.current_ip}/32`
    : null;

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPwError(null);
    setPwErrorField(null);
    if (!currentPassword) {
      setPwError("请输入当前密码。");
      setPwErrorField("current");
      return;
    }
    const err = validatePassword(newPassword);
    if (err) {
      setPwError(err);
      setPwErrorField("new");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("两次输入的新密码不一致。");
      setPwErrorField("confirm");
      return;
    }
    setPwSaving(true);
    try {
      await result(
        api.changeAdministratorPassword({
          body: { current_password: currentPassword, new_password: newPassword },
        }),
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.add({ title: "管理员密码已更新", type: "success" });
      await sessionsQuery.refetch();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "修改密码失败。";
      setPwError(msg);
      if (/当前密码|原密码|旧密码|密码错误/.test(msg)) {
        setPwErrorField("current");
      } else if (/新密码|长度|相同/.test(msg)) {
        setPwErrorField("new");
      } else {
        setPwErrorField(null);
      }
    } finally {
      setPwSaving(false);
    }
  };

  const handleRevokeOne = async (sessionId: string) => {
    setRevokeBusy(sessionId);
    try {
      await result(api.revokeAdministratorSession({ path: { session_id: sessionId }, body: {} }));
      toast.add({ title: "已下线该会话", type: "success" });
      await sessionsQuery.refetch();
    } catch (e) {
      toast.add({
        title: "撤销失败",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      });
    } finally {
      setRevokeBusy(null);
    }
  };

  const handleRevokeOthers = async () => {
    setRevokeBusy("others");
    try {
      const res = await result(api.revokeOtherAdministratorSessions({ body: {} }));
      setRevokeOthersOpen(false);
      toast.add({ title: `已下线 ${res.data.revoked_sessions} 个其他设备会话`, type: "success" });
      await sessionsQuery.refetch();
    } catch (e) {
      toast.add({
        title: "操作失败",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      });
    } finally {
      setRevokeBusy(null);
    }
  };

  const handleRevokeAll = async () => {
    setRevokeBusy("all");
    try {
      await result(api.revokeAllAdministratorSessions({ body: {} }));
      setRevokeAllOpen(false);
      allowNextNavigation();
      forceSignedOut("已撤销全部设备会话，请重新登录。");
      void navigate("/login", { replace: true });
    } catch (e) {
      toast.add({
        title: "操作失败",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      });
    } finally {
      setRevokeBusy(null);
    }
  };

  const addCidr = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (cidrs.includes(trimmed)) {
      setCidrHint(`规则 ${trimmed} 已存在于白名单中。`);
      return;
    }
    setCidrs((prev) => [...prev, trimmed]);
    setNewCidr("");
    setCidrHint(null);
  };

  const handleSaveIp = async () => {
    if (!accessData) return;
    const nextCidrs =
      pendingCidr && !cidrs.includes(pendingCidr) ? [...cidrs, pendingCidr] : cidrs;
    setIpSaving(true);
    try {
      const res = await result(
        api.updateAdminAccessSettings({
          body: {
            revision: accessSyncedRev ?? accessData.revision,
            enabled: ipEnabled,
            cidrs: nextCidrs,
          },
        }),
      );
      syncRuntimeSettingsCaches(res, "admin-access");
      setAccessSyncedRev(res.data.revision);
      const refreshed = await accessQuery.refetch();
      if (refreshed.data?.data) {
        setAccessSyncedRev(refreshed.data.data.revision);
        setAccessBase({ enabled: refreshed.data.data.enabled, cidrs: [...refreshed.data.data.cidrs] });
        setIpEnabled(refreshed.data.data.enabled);
        setCidrs([...refreshed.data.data.cidrs]);
      } else {
        setAccessBase({ enabled: ipEnabled, cidrs: [...nextCidrs] });
        setCidrs(nextCidrs);
      }
      setNewCidr("");
      setCidrHint(null);
      toast.add({ title: "访问白名单已保存", type: "success" });
    } catch (e) {
      toast.add({
        title: "保存失败",
        description: e instanceof Error ? e.message : undefined,
        type: "error",
      });
    } finally {
      setIpSaving(false);
    }
  };

  const ipLocked = disabled || ipSaving;

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="管理员密码"
          description={`长度至少 ${MIN_ADMIN_PASSWORD_CHARACTERS} 位，建议定期更换。`}
        >
          <form
            onSubmit={(e) => void handleChangePassword(e)}
            className="flex max-w-md flex-col gap-4"
          >
            <FieldGroup>
              <Field data-invalid={pwErrorField === "current" || undefined}>
                <FieldLabel htmlFor="pw-cur">当前密码</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="pw-cur"
                    type={showCurrent ? "text" : "password"}
                    autoComplete="current-password"
                    value={currentPassword}
                    disabled={disabled || pwSaving}
                    aria-invalid={pwErrorField === "current" || undefined}
                    onChange={(e) => {
                      setCurrentPassword(e.target.value);
                      if (pwErrorField === "current") {
                        setPwError(null);
                        setPwErrorField(null);
                      }
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="button"
                      size="icon-xs"
                      aria-label={showCurrent ? "隐藏当前密码" : "显示当前密码"}
                      aria-pressed={showCurrent}
                      disabled={disabled || pwSaving}
                      onClick={() => setShowCurrent((v) => !v)}
                    >
                      {showCurrent ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              <Field data-invalid={pwErrorField === "new" || undefined}>
                <FieldLabel htmlFor="pw-new">新密码</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="pw-new"
                    type={showNew ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPassword}
                    disabled={disabled || pwSaving}
                    aria-invalid={pwErrorField === "new" || undefined}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (pwErrorField === "new") {
                        setPwError(null);
                        setPwErrorField(null);
                      }
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="button"
                      size="icon-xs"
                      aria-label={showNew ? "隐藏新密码" : "显示新密码"}
                      aria-pressed={showNew}
                      disabled={disabled || pwSaving}
                      onClick={() => setShowNew((v) => !v)}
                    >
                      {showNew ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              <Field data-invalid={pwErrorField === "confirm" || undefined}>
                <FieldLabel htmlFor="pw-cfm">确认新密码</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="pw-cfm"
                    type={showConfirm ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    disabled={disabled || pwSaving}
                    aria-invalid={pwErrorField === "confirm" || undefined}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (pwErrorField === "confirm") {
                        setPwError(null);
                        setPwErrorField(null);
                      }
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="button"
                      size="icon-xs"
                      aria-label={showConfirm ? "隐藏确认密码" : "显示确认密码"}
                      aria-pressed={showConfirm}
                      disabled={disabled || pwSaving}
                      onClick={() => setShowConfirm((v) => !v)}
                    >
                      {showConfirm ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              {pwError && <FieldError>{pwError}</FieldError>}
            </FieldGroup>
            <div>
              <Button type="submit" size="sm" disabled={disabled || pwSaving}>
                <ButtonBusyContent pending={pwSaving}>更新密码</ButtonBusyContent>
              </Button>
            </div>
          </form>
        </SettingsSectionRow>

        <SettingsSectionRow
          title={
            sessionsQuery.isPending || sessionsQuery.error ? (
              "活跃设备"
            ) : (
              <span className="tabular-nums">活跃设备 · {sessions.length}</span>
            )
          }
          description="空闲 30 分钟后自动失效，可远程下线异常设备。"
        >
          {sessionsQuery.isPending ? (
            <Skeleton className="h-20 w-full rounded-lg" />
          ) : sessionsQuery.error ? (
            <ErrorState error={sessionsQuery.error} onRetry={() => void sessionsQuery.refetch()} />
          ) : (
            <div className="overflow-hidden rounded-lg border bg-card">
              {!disabled && sessions.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-4 py-2">
                  <span className="text-xs font-medium text-muted-foreground">登录会话管理</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {otherCount > 0 && (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={revokeBusy !== null}
                          onClick={() => setRevokeOthersOpen(true)}
                        >
                          下线其他
                        </Button>
                        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
                      </>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="text-danger-foreground hover:bg-danger/40 hover:text-danger-foreground"
                      disabled={revokeBusy !== null}
                      onClick={() => setRevokeAllOpen(true)}
                    >
                      全部退出（含当前）
                    </Button>
                  </div>
                </div>
              )}
              <div className="divide-y divide-border/70">
                {sessions.map((sess) => {
                  const dev = sessionDevice(sess.user_agent);
                  const DevIcon =
                    dev.kind === "phone"
                      ? SmartphoneIcon
                      : dev.kind === "tablet"
                        ? TabletIcon
                        : LaptopIcon;
                  return (
                    <div
                      key={sess.session_id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                          <DevIcon className="size-4" aria-hidden="true" />
                        </span>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-medium">{dev.label}</span>
                            {sess.is_current && (
                              <Badge variant="secondary" className="h-5 text-[10.5px]">
                                当前设备
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2">
                            <div className="flex flex-wrap items-center gap-x-1.5">
                              <span className="font-mono">{sess.ip_address ?? "未知 IP"}</span>
                              <span aria-hidden="true" className="text-muted-foreground/50">
                                ·
                              </span>
                              <span>活跃于 {sessionActivity(sess.last_seen_at)}</span>
                            </div>
                            <span
                              aria-hidden="true"
                              className="hidden text-muted-foreground/50 sm:inline"
                            >
                              ·
                            </span>
                            <span>到期 {preciseDateTime(sess.expires_at)}</span>
                          </div>
                        </div>
                      </div>
                      {!sess.is_current && !disabled && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={revokeBusy !== null}
                          onClick={() => void handleRevokeOne(sess.session_id)}
                        >
                          {revokeBusy === sess.session_id ? (
                            <Spinner data-icon="inline-start" aria-hidden="true" />
                          ) : (
                            <LogOutIcon data-icon="inline-start" aria-hidden="true" />
                          )}
                          下线
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </SettingsSectionRow>

        <SettingsSectionRow
          title="IP 访问白名单"
          description={
            accessData?.current_ip ? (
              <span className="wrap-anywhere">
                仅限制管理后台，不影响收银台。当前出口 IP：
                <span className="font-mono">{accessData.current_ip}</span>
              </span>
            ) : (
              "仅限制管理后台，支持 IPv4 / IPv6 单地址或 CIDR 网段。"
            )
          }
        >
          {accessQuery.isPending ? (
            <Skeleton className="h-28 w-full rounded-xl" />
          ) : accessQuery.error || !accessData ? (
            <ErrorState error={accessQuery.error} onRetry={() => void accessQuery.refetch()} />
          ) : (
            <div className="flex flex-col gap-3.5">
              <Field
                orientation="horizontal"
                className="items-center justify-between rounded-lg border bg-card px-4 py-3"
              >
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="aa-enabled" className="text-[13.5px] font-medium">
                    启用 IP 访问限制
                  </FieldLabel>
                  <span className="text-xs text-muted-foreground">
                    开启前请确认白名单包含当前出口 IP，避免将自己锁在后台外
                  </span>
                </div>
                <Switch
                  id="aa-enabled"
                  checked={ipEnabled}
                  disabled={ipLocked}
                  onCheckedChange={(c) => setIpEnabled(Boolean(c))}
                />
              </Field>

              {!disabled && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      value={newCidr}
                      disabled={ipLocked}
                      onChange={(e) => {
                        setNewCidr(e.target.value);
                        if (cidrHint) setCidrHint(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          addCidr(newCidr);
                        }
                      }}
                      placeholder="192.168.1.0/24 或 203.0.113.10"
                      className="min-w-0 flex-1 font-mono text-xs"
                      aria-label="新增白名单 CIDR"
                    />
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={ipLocked || !pendingCidr}
                        onClick={() => addCidr(newCidr)}
                      >
                        <PlusIcon data-icon="inline-start" aria-hidden="true" />
                        添加
                      </Button>
                      {currentIpCidr && (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={ipLocked || cidrs.includes(currentIpCidr)}
                          onClick={() => addCidr(currentIpCidr)}
                        >
                          {cidrs.includes(currentIpCidr) ? "已含当前 IP" : "加入当前 IP"}
                        </Button>
                      )}
                    </div>
                  </div>
                  {cidrHint && <FieldError>{cidrHint}</FieldError>}
                  {!cidrHint && pendingCidr && !cidrs.includes(pendingCidr) && (
                    <FieldDescription>
                      保存时将自动把 <code className="font-mono">{pendingCidr}</code> 加入白名单。
                    </FieldDescription>
                  )}
                </div>
              )}

              {ipEnabled &&
                accessData.current_ip &&
                !cidrs.some(
                  (c) =>
                    c === currentIpCidr ||
                    c === accessData.current_ip ||
                    c === "0.0.0.0/0" ||
                    c === "::/0",
                ) &&
                pendingCidr !== currentIpCidr &&
                pendingCidr !== accessData.current_ip && (
                  <p className="flex items-start gap-1.5 rounded-md border border-warning-foreground/30 bg-warning/20 px-3 py-2 text-xs text-foreground">
                    <AlertCircleIcon
                      className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      aria-hidden="true"
                    />
                    <span>
                      当前白名单未精确包含你的出口 IP（
                      <code className="font-mono">{accessData.current_ip}</code>
                      ）；如未被宽网段覆盖，保存后可能无法访问后台。
                    </span>
                  </p>
                )}

              {cidrs.length > 0 ? (
                <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
                  {cidrs.map((item) => {
                    const isSelf =
                      item === currentIpCidr || item === accessData.current_ip;
                    return (
                      <div key={item} className="flex items-center justify-between gap-2 px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 font-mono text-xs wrap-anywhere">{item}</span>
                          {isSelf && (
                            <Badge variant="secondary" className="h-5 shrink-0 text-[10.5px]">
                              当前 IP
                            </Badge>
                          )}
                        </div>
                        {!disabled && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={ipLocked}
                            aria-label={`移除 ${item}`}
                            onClick={() => setCidrs((prev) => prev.filter((x) => x !== item))}
                          >
                            <Trash2Icon aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed px-4 py-4 text-center text-xs text-muted-foreground">
                  暂无白名单规则（{ipEnabled ? "启用后需至少保留一个允许访问的地址" : "当前允许所有来源访问"}）。
                </div>
              )}
            </div>
          )}
        </SettingsSectionRow>
      </div>

      <DirtyBar
        dirty={ipDirty && !disabled}
        saving={ipSaving}
        message="IP 访问白名单有未保存的更改"
        onSave={() => void handleSaveIp()}
        onReset={() => {
          if (!accessData) return;
          setAccessSyncedRev(accessData.revision);
          setAccessBase({ enabled: accessData.enabled, cidrs: [...accessData.cidrs] });
          setIpEnabled(accessData.enabled);
          setCidrs([...accessData.cidrs]);
          setNewCidr("");
          setCidrHint(null);
        }}
      />

      <ConfirmDialog
        open={revokeOthersOpen}
        onOpenChange={setRevokeOthersOpen}
        title={`下线其他 ${otherCount} 台设备`}
        description="除当前浏览器外，其余管理员登录会话将立即失效并需要重新登录。"
        confirmLabel="确认下线"
        destructive
        pending={revokeBusy === "others"}
        onConfirm={handleRevokeOthers}
      />

      <ConfirmDialog
        open={revokeAllOpen}
        onOpenChange={setRevokeAllOpen}
        title="退出全部设备"
        description="包括当前浏览器在内的所有管理员会话都将立即失效，你需要重新输入密码登录。"
        confirmLabel="确认退出全部"
        destructive
        pending={revokeBusy === "all"}
        onConfirm={handleRevokeAll}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. 查账与默认 (Human polling presets + site default policy + studio)        */
/* -------------------------------------------------------------------------- */
function PollingAndDefaultsSection({
  disabled,
  onDirtyChange,
}: {
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const pollQuery = useQuery({
    queryKey: ["collection-policy"],
    queryFn: ({ signal }) => result(api.getCollectionPolicy({ signal })),
  });
  const defaultsQuery = useQuery({
    queryKey: ["site-defaults"],
    queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
  });

  const pollData = pollQuery.data?.data;
  const defaultsData = defaultsQuery.data?.data;

  const serializePollFields = (value: CollectionPolicyRequest): string =>
    JSON.stringify({
      scan_interval_seconds: value.scan_interval_seconds,
      active_scan_interval_seconds: value.active_scan_interval_seconds,
      minimum_scan_interval_seconds: value.minimum_scan_interval_seconds,
      safety_lag_seconds: value.safety_lag_seconds,
      timeout_milliseconds: value.timeout_milliseconds,
      maximum_success_age_seconds: value.maximum_success_age_seconds,
    });

  const [pollDraft, setPollDraft] = useState<CollectionPolicyRequest | null>(() =>
    pollData ? { ...pollData } : null,
  );
  const [pollBase, setPollBase] = useState<string>(() =>
    pollData ? serializePollFields(pollData) : "",
  );
  const [policyDraft, setPolicyDraft] = useState<SitePolicy | null>(() => {
    if (!defaultsData) return null;
    return structuredClone({
      ...defaultsData.policy,
      display: normalizeSiteDisplay(defaultsData.policy.display),
    });
  });
  const [policyBase, setPolicyBase] = useState(() => {
    if (!defaultsData) return "";
    return JSON.stringify({
      ...defaultsData.policy,
      display: normalizeSiteDisplay(defaultsData.policy.display),
    });
  });
  const [policyBaseRev, setPolicyBaseRev] = useState<number | null>(() =>
    defaultsData ? defaultsData.revision : null,
  );
  const [saving, setSaving] = useState(false);
  const [studioModalOpen, setStudioModalOpen] = useState(false);
  const [studioInvalid, setStudioInvalid] = useState(false);
  const [themeLibOpen, setThemeLibOpen] = useState(false);

  // Synchronously seed drafts when queries resolve so inactive->active tab switches never flash <ErrorState>.
  if (pollData && pollDraft === null) {
    setPollDraft({ ...pollData });
    setPollBase(serializePollFields(pollData));
  }
  if (defaultsData && policyDraft === null) {
    const norm: SitePolicy = {
      ...defaultsData.policy,
      display: normalizeSiteDisplay(defaultsData.policy.display),
    };
    setPolicyDraft(structuredClone(norm));
    setPolicyBase(JSON.stringify(norm));
    setPolicyBaseRev(defaultsData.revision);
  }

  const pollDirty = Boolean(
    pollDraft && pollBase && serializePollFields(pollDraft) !== pollBase,
  );
  const policyDirty = Boolean(
    policyDraft && policyBase && JSON.stringify(policyDraft) !== policyBase,
  );
  const pollDirtyRef = useRef(pollDirty);
  pollDirtyRef.current = pollDirty;
  const policyDirtyRef = useRef(policyDirty);
  policyDirtyRef.current = policyDirty;

  useEffect(() => {
    if (!pollData) return;
    if (pollDraft !== null && pollDirtyRef.current) return;
    setPollDraft({ ...pollData });
    setPollBase(serializePollFields(pollData));
  }, [pollData?.revision]);

  useEffect(() => {
    if (!defaultsData) return;
    if (policyDraft !== null && policyDirtyRef.current) return;
    const norm: SitePolicy = {
      ...defaultsData.policy,
      display: normalizeSiteDisplay(defaultsData.policy.display),
    };
    setPolicyDraft(structuredClone(norm));
    setPolicyBase(JSON.stringify(norm));
    setPolicyBaseRev(defaultsData.revision);
  }, [defaultsData?.revision]);

  const dirty = pollDirty || policyDirty;

  useEffect(() => {
    onDirtyChange(dirty && !disabled);
    return () => onDirtyChange(false);
  }, [dirty, disabled, onDirtyChange]);

  const matchedPresetId = useMemo(() => {
    if (!pollDraft) return null;
    const hit = POLLING_PRESETS.find(
      (p) =>
        p.values.active_scan_interval_seconds === pollDraft.active_scan_interval_seconds &&
        p.values.scan_interval_seconds === pollDraft.scan_interval_seconds &&
        p.values.minimum_scan_interval_seconds === pollDraft.minimum_scan_interval_seconds &&
        p.values.safety_lag_seconds === pollDraft.safety_lag_seconds &&
        p.values.timeout_milliseconds === pollDraft.timeout_milliseconds &&
        p.values.maximum_success_age_seconds === pollDraft.maximum_success_age_seconds,
    );
    return hit?.id ?? null;
  }, [pollDraft]);

  if (pollQuery.isPending || defaultsQuery.isPending) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }

  const locked = disabled || saving;

  const handleSave = async () => {
    if (studioModalOpen && studioInvalid) {
      toast.add({
        title: "存在未通过校验的自定义样式或色值，请先修正后再保存",
        type: "warning",
      });
      return;
    }
    setSaving(true);
    let pollSaved = false;
    try {
      if (pollDirty && pollDraft) {
        const res = await result(api.updateCollectionPolicy({ body: pollDraft }));
        syncRuntimeSettingsCaches(res, "collection-policy");
        pollSaved = true;
        const refreshed = await pollQuery.refetch();
        if (refreshed.data?.data) {
          setPollDraft({ ...refreshed.data.data });
          setPollBase(serializePollFields(refreshed.data.data));
        } else {
          setPollBase(serializePollFields(pollDraft));
        }
      }
      if (policyDirty && policyDraft && defaultsData) {
        const res = await result(
          api.updateSiteDefaults({
            body: { revision: policyBaseRev ?? defaultsData.revision, policy: policyDraft },
          }),
        );
        queryClient.setQueryData(["site-defaults"], res);
        const norm: SitePolicy = {
          ...res.data.policy,
          display: normalizeSiteDisplay(res.data.policy.display),
        };
        setPolicyDraft(structuredClone(norm));
        setPolicyBase(JSON.stringify(norm));
        setPolicyBaseRev(res.data.revision);
      }
      toast.add({ title: "查账与默认策略已保存", type: "success" });
    } catch (err) {
      toast.add({
        title: pollSaved ? "查账策略已保存，但默认策略保存失败" : "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: pollSaved ? "warning" : "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="支付宝查账节奏"
          description="有待付订单时自动加速查账，空闲时降低频率保护接口额度。"
        >
          {pollQuery.error || !pollDraft ? (
            <ErrorState error={pollQuery.error} onRetry={() => void pollQuery.refetch()} />
          ) : (
            <div className="flex flex-col gap-3.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {POLLING_PRESETS.map((preset) => {
                  const active = matchedPresetId === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="ghost"
                      aria-pressed={active}
                      disabled={locked}
                      onClick={() =>
                        setPollDraft({
                          ...pollDraft,
                          ...preset.values,
                        })
                      }
                      className={cn(
                        "flex h-auto flex-col items-start gap-1 rounded-lg border px-3.5 py-3 text-left font-normal whitespace-normal transition-colors",
                        active
                          ? "border-foreground bg-accent text-accent-foreground"
                          : "border-border bg-card text-foreground hover:bg-muted/35",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                          {preset.label}
                          {preset.recommended && (
                            <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-medium">
                              推荐
                            </Badge>
                          )}
                        </span>
                        {active && (
                          <CheckIcon className="size-3.5 shrink-0 text-foreground" aria-hidden="true" />
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-foreground/80 tabular-nums">
                        {preset.summary}
                      </span>
                      <span className="text-[11px] leading-snug text-muted-foreground">
                        {preset.detail}
                      </span>
                    </Button>
                  );
                })}
              </div>

              <Disclosure
                variant="bordered"
                label={
                  <span className="inline-flex items-center gap-2">
                    <span>自定义轮询参数</span>
                    {!matchedPresetId && (
                      <Badge variant="secondary" className="h-4 px-1.5 text-[10px] font-medium">
                        自定义
                      </Badge>
                    )}
                  </span>
                }
                hint={`活跃 ${pollDraft.active_scan_interval_seconds}s · 空闲 ${pollDraft.scan_interval_seconds}s`}
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(
                    [
                      { key: "active_scan_interval_seconds", label: "活跃间隔（秒）", hint: "存在待付订单时（5–3600）", min: 5, max: 3600 },
                      { key: "scan_interval_seconds", label: "常规间隔（秒）", hint: "无待付订单时（5–3600）", min: 5, max: 3600 },
                      { key: "minimum_scan_interval_seconds", label: "最小间隔（秒）", hint: "防接口限流（5–3600）", min: 5, max: 3600 },
                      { key: "safety_lag_seconds", label: "回看延迟（秒）", hint: "防账单延迟漏单（5–300）", min: 5, max: 300 },
                    ] as const
                  ).map((f) => (
                    <Field key={f.key}>
                      <FieldLabel htmlFor={`cp-${f.key}`}>{f.label}</FieldLabel>
                      <IntegerInput
                        id={`cp-${f.key}`}
                        min={f.min}
                        max={f.max}
                        value={pollDraft[f.key]}
                        fallback={pollDraft[f.key]}
                        disabled={locked}
                        className="tabular-nums"
                        onCommit={(n) =>
                          setPollDraft({
                            ...pollDraft,
                            [f.key]: Math.max(f.min, Math.min(f.max, n)),
                          })
                        }
                      />
                      <FieldDescription>{f.hint}</FieldDescription>
                    </Field>
                  ))}
                  <Field>
                    <FieldLabel htmlFor="cp-timeout_seconds">请求超时（秒）</FieldLabel>
                    <IntegerInput
                      id="cp-timeout_seconds"
                      min={1}
                      max={120}
                      value={Math.max(1, Math.min(120, Math.round(pollDraft.timeout_milliseconds / 1000)))}
                      fallback={Math.max(1, Math.min(120, Math.round(pollDraft.timeout_milliseconds / 1000)))}
                      disabled={locked}
                      className="tabular-nums"
                      onCommit={(sec) =>
                        setPollDraft({
                          ...pollDraft,
                          timeout_milliseconds: Math.max(1000, Math.min(120_000, sec * 1000)),
                        })
                      }
                    />
                    <FieldDescription>范围 1–120 秒</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="cp-maximum_success_age_seconds">
                      同步超时告警阈值（秒）
                    </FieldLabel>
                    <IntegerInput
                      id="cp-maximum_success_age_seconds"
                      min={10}
                      max={86400}
                      value={pollDraft.maximum_success_age_seconds}
                      fallback={pollDraft.maximum_success_age_seconds}
                      disabled={locked}
                      className="tabular-nums"
                      onCommit={(n) =>
                        setPollDraft({
                          ...pollDraft,
                          maximum_success_age_seconds: Math.max(10, Math.min(86400, n)),
                        })
                      }
                    />
                    <FieldDescription>超时未成功同步则告警（10–86400 秒）</FieldDescription>
                  </Field>
                </div>
              </Disclosure>
            </div>
          )}
        </SettingsSectionRow>

        <SettingsSectionRow
          title="新站点默认策略"
          description="仅作为新建网站时的初始值，不会覆盖已有网站的自定义配置。"
        >
          {defaultsQuery.error || !policyDraft ? (
            <ErrorState error={defaultsQuery.error} onRetry={() => void defaultsQuery.refetch()} />
          ) : (
            <div className="flex flex-col gap-5">
              <OrderPolicyCard
                value={policyDraft.orders}
                disabled={locked}
                onChange={(orders) => setPolicyDraft({ ...policyDraft, orders })}
              />
              <NotificationPolicyCard
                value={policyDraft.notification_delivery}
                disabled={locked}
                onChange={(notification_delivery) =>
                  setPolicyDraft({ ...policyDraft, notification_delivery })
                }
              />
            </div>
          )}
        </SettingsSectionRow>

        {policyDraft && (() => {
          const normDisplay = normalizeSiteDisplay(policyDraft.display);
          const layoutName =
            CHECKOUT_DESKTOP_LAYOUT_LABELS[normDisplay.checkout_desktop_layout] ??
            normDisplay.checkout_desktop_layout;
          const accentName =
            normDisplay.checkout_brand_color ??
            CHECKOUT_BRAND_ACCENT_LABELS[normDisplay.checkout_brand_accent] ??
            normDisplay.checkout_brand_accent;
          return (
            <SettingsSectionRow
              title="默认收银台外观与主题库"
              description="配置新建业务网站时的默认收银台皮肤，或统一管理跨站点复用的共享收银台主题库。"
            >
              <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="outline">版式：{layoutName}</Badge>
                    <Badge variant="outline" className="gap-1.5">
                      {normDisplay.checkout_brand_color ? (
                        <svg viewBox="0 0 12 12" className="size-2.5 rounded-full" aria-hidden="true">
                          <rect width="12" height="12" rx="6" fill={normDisplay.checkout_brand_color} />
                        </svg>
                      ) : (
                        <span
                          aria-hidden="true"
                          data-accent-swatch={normDisplay.checkout_brand_accent}
                          className="inline-block size-2.5 rounded-full ring-1 ring-foreground/15 ring-inset"
                        />
                      )}
                      <span>主色：{accentName}</span>
                    </Badge>
                    <Badge variant="outline">
                      默认主题：
                      {normDisplay.checkout_theme_mode === "dark"
                        ? "深色"
                        : normDisplay.checkout_theme_mode === "light"
                          ? "浅色"
                          : "跟随系统"}
                    </Badge>
                    {normDisplay.checkout_logo_png_base64 && (
                      <Badge variant="secondary">含默认 Logo</Badge>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 border-t border-border/60 pt-3 sm:flex sm:w-auto sm:items-center sm:border-t-0 sm:pt-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setThemeLibOpen(true)}
                    >
                      <PaletteIcon data-icon="inline-start" aria-hidden="true" />
                      管理主题库
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setStudioModalOpen(true)}
                    >
                      <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
                      打开可视化设计器
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  在独立全宽工作台中支持 1:1 真实收银台实时预览、自由取色、上传素材、积木编排与 JSON 主题导入导出。
                </p>
              </div>

              <Dialog
                open={studioModalOpen}
                onOpenChange={(open) => {
                  setStudioModalOpen(open);
                  if (!open) setStudioInvalid(false);
                }}
              >
                <DialogContent className="flex h-[94dvh] w-[calc(100vw-1rem)] max-w-[1440px] flex-col gap-0 overflow-hidden p-0 sm:h-[90dvh] sm:w-[96vw] sm:max-w-[1440px]">
                  <DialogHeader className="shrink-0 border-b border-border px-3.5 py-2.5 pr-12 sm:px-4 sm:py-3">
                    <DialogTitle className="truncate text-sm font-semibold">
                      新站点默认收银台外观设计器
                    </DialogTitle>
                  </DialogHeader>
                  <div className="flex min-h-0 flex-1 flex-col p-1.5 sm:p-3">
                    <CheckoutStudio
                      inDialog
                      assetOwner={{ ownerType: "defaults", ownerId: "defaults" }}
                      value={policyDraft.display}
                      disabled={locked}
                      dirty={policyDirty && !disabled}
                      saving={saving}
                      onChange={(display) => setPolicyDraft({ ...policyDraft, display })}
                      onValidationChange={setStudioInvalid}
                      onSave={() => void handleSave()}
                      onReset={() => {
                        if (defaultsData) {
                          const norm: SitePolicy = {
                            ...defaultsData.policy,
                            display: normalizeSiteDisplay(defaultsData.policy.display),
                          };
                          setPolicyDraft(structuredClone(norm));
                          setPolicyBase(JSON.stringify(norm));
                          setPolicyBaseRev(defaultsData.revision);
                        }
                        setStudioInvalid(false);
                      }}
                    />
                  </div>
                </DialogContent>
              </Dialog>

              <CheckoutThemeLibraryDialog
                open={themeLibOpen}
                onOpenChange={setThemeLibOpen}
                currentDisplay={normDisplay}
                currentAssetOwner={{ ownerType: "defaults", ownerId: "defaults" }}
                disabled={locked}
                onApplyTheme={(display) => {
                  setPolicyDraft({ ...policyDraft, display });
                  void queryClient.invalidateQueries({ queryKey: ["checkout-assets"] });
                }}
                onUnboundTheme={(removedId) => {
                  if (normDisplay.checkout_theme_id === removedId) {
                    setPolicyDraft({
                      ...policyDraft,
                      display: { ...normDisplay, checkout_theme_id: null },
                    });
                  }
                }}
              />
            </SettingsSectionRow>
          );
        })()}
      </div>

      <DirtyBar
        dirty={dirty && !disabled}
        saving={saving}
        onSave={() => void handleSave()}
        onReset={() => {
          if (pollData) {
            setPollDraft({ ...pollData });
            setPollBase(serializePollFields(pollData));
          }
          if (defaultsData) {
            const norm: SitePolicy = {
              ...defaultsData.policy,
              display: normalizeSiteDisplay(defaultsData.policy.display),
            };
            setPolicyDraft(structuredClone(norm));
            setPolicyBase(JSON.stringify(norm));
            setPolicyBaseRev(defaultsData.revision);
          }
        }}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. 备份与高级 (Human hours/days unit + folded low-level parameters)          */
/* -------------------------------------------------------------------------- */
function BackupAndAdvancedSection({
  disabled,
  defaultAdvancedOpen = false,
  onDirtyChange,
}: {
  disabled: boolean;
  defaultAdvancedOpen?: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { settings } = useWorkspace();
  const s = settings!;

  const [intervalSeconds, setIntervalSeconds] = useState(s.backup.interval_seconds);
  const [unit, setUnit] = useState<"hours" | "days">(() =>
    s.backup.interval_seconds >= 86_400 && s.backup.interval_seconds % 86_400 === 0
      ? "days"
      : "hours",
  );
  const [keepCount, setKeepCount] = useState(s.backup.keep_count);
  const [rotationDays, setRotationDays] = useState(s.advanced.checkout_key_rotation_days);
  const [obsSeconds, setObsSeconds] = useState(s.advanced.checkout_terminal_observation_seconds);
  const [backupBase, setBackupBase] = useState(() => ({
    intervalSeconds: s.backup.interval_seconds,
    keepCount: s.backup.keep_count,
  }));
  const [advBase, setAdvBase] = useState(() => ({
    rotationDays: s.advanced.checkout_key_rotation_days,
    obsSeconds: s.advanced.checkout_terminal_observation_seconds,
  }));
  const [baseRevision, setBaseRevision] = useState(s.revision);
  const [saving, setSaving] = useState(false);

  const backupDirty =
    intervalSeconds !== backupBase.intervalSeconds || keepCount !== backupBase.keepCount;
  const advDirty =
    rotationDays !== advBase.rotationDays || obsSeconds !== advBase.obsSeconds;
  const backupDirtyRef = useRef(backupDirty);
  backupDirtyRef.current = backupDirty;
  const advDirtyRef = useRef(advDirty);
  advDirtyRef.current = advDirty;

  useEffect(() => {
    if (!backupDirtyRef.current && !advDirtyRef.current) {
      setBaseRevision(s.revision);
    }
    if (!backupDirtyRef.current) {
      setIntervalSeconds(s.backup.interval_seconds);
      setUnit(
        s.backup.interval_seconds >= 86_400 && s.backup.interval_seconds % 86_400 === 0
          ? "days"
          : "hours",
      );
      setKeepCount(s.backup.keep_count);
      setBackupBase({
        intervalSeconds: s.backup.interval_seconds,
        keepCount: s.backup.keep_count,
      });
    }
    if (!advDirtyRef.current) {
      setRotationDays(s.advanced.checkout_key_rotation_days);
      setObsSeconds(s.advanced.checkout_terminal_observation_seconds);
      setAdvBase({
        rotationDays: s.advanced.checkout_key_rotation_days,
        obsSeconds: s.advanced.checkout_terminal_observation_seconds,
      });
    }
  }, [s.revision]);

  const dirty = backupDirty || advDirty;
  const locked = disabled || saving;

  useEffect(() => {
    onDirtyChange(dirty && !disabled);
    return () => onDirtyChange(false);
  }, [dirty, disabled, onDirtyChange]);

  const displayInterval =
    unit === "days"
      ? Math.max(1, Math.min(7, Math.round(intervalSeconds / 86_400)))
      : Math.max(1, Math.min(168, Math.round(intervalSeconds / 3600)));

  const obsMinutes = Math.max(1, Math.round(obsSeconds / 60));

  const handleSave = async () => {
    setSaving(true);
    let backupSaved = false;
    try {
      let currentRev = baseRevision;
      if (backupDirty) {
        const res = await result(
          api.updateBackupSettings({
            body: {
              revision: currentRev,
              interval_seconds: intervalSeconds,
              keep_count: keepCount,
            },
          }),
        );
        syncRuntimeSettingsCaches(res);
        backupSaved = true;
        setIntervalSeconds(res.data.backup.interval_seconds);
        setUnit(
          res.data.backup.interval_seconds >= 86_400 &&
            res.data.backup.interval_seconds % 86_400 === 0
            ? "days"
            : "hours",
        );
        setKeepCount(res.data.backup.keep_count);
        setBackupBase({
          intervalSeconds: res.data.backup.interval_seconds,
          keepCount: res.data.backup.keep_count,
        });
        currentRev = res.data.revision;
        setBaseRevision(currentRev);
      }
      if (advDirty) {
        const res = await result(
          api.updateAdvancedSettings({
            body: {
              revision: currentRev,
              checkout_key_rotation_days: rotationDays,
              checkout_terminal_observation_seconds: obsSeconds,
            },
          }),
        );
        syncRuntimeSettingsCaches(res);
        setRotationDays(res.data.advanced.checkout_key_rotation_days);
        setObsSeconds(res.data.advanced.checkout_terminal_observation_seconds);
        setAdvBase({
          rotationDays: res.data.advanced.checkout_key_rotation_days,
          obsSeconds: res.data.advanced.checkout_terminal_observation_seconds,
        });
        setBaseRevision(res.data.revision);
      }
      await queryClient.invalidateQueries({ queryKey: statusKey });
      toast.add({ title: "备份与高级设置已保存", type: "success" });
    } catch (err) {
      if (backupSaved) {
        await queryClient.invalidateQueries({ queryKey: statusKey });
      }
      toast.add({
        title: backupSaved ? "自动备份计划已保存，但高级参数保存失败" : "保存失败",
        description: err instanceof Error ? err.message : undefined,
        type: backupSaved ? "warning" : "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="自动备份计划"
          description={
            <span className="tabular-nums">
              当前计划：{backupIntervalLabel(intervalSeconds)}，保留最近 {keepCount} 份（约覆盖最近{" "}
              {durationLabel(intervalSeconds * keepCount)}）。
            </span>
          }
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="bp-interval">备份频率</FieldLabel>
              <div className="flex max-w-xs items-center gap-2">
                <IntegerInput
                  id="bp-interval"
                  min={1}
                  max={unit === "days" ? 7 : 168}
                  value={displayInterval}
                  fallback={displayInterval}
                  disabled={locked}
                  className="tabular-nums"
                  onCommit={(n) => {
                    const clamped = Math.max(1, n);
                    const nextSec = unit === "days" ? clamped * 86_400 : clamped * 3600;
                    setIntervalSeconds(Math.max(3600, Math.min(604_800, nextSec)));
                  }}
                />
                <Select
                  items={UNIT_ITEMS}
                  value={unit}
                  disabled={locked}
                  onValueChange={(next) => {
                    if (next === "hours" || next === "days") {
                      setUnit(next);
                      if (next === "days") {
                        const days = Math.max(1, Math.min(7, Math.round(intervalSeconds / 86_400)));
                        setIntervalSeconds(days * 86_400);
                      }
                    }
                  }}
                >
                  <SelectTrigger aria-label="备份间隔单位" className="w-24 shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end" alignItemWithTrigger={false}>
                    <SelectGroup>
                      {UNIT_ITEMS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {BACKUP_PRESETS.map((p) => {
                  const active = intervalSeconds === p.seconds;
                  return (
                    <Button
                      key={p.seconds}
                      type="button"
                      size="xs"
                      aria-pressed={active}
                      disabled={locked}
                      variant="outline"
                      className={cn(
                        "tabular-nums",
                        active &&
                          "border-foreground bg-accent font-medium text-accent-foreground",
                      )}
                      onClick={() => {
                        setIntervalSeconds(p.seconds);
                        setUnit(p.seconds >= 86_400 ? "days" : "hours");
                      }}
                    >
                      {p.label}
                    </Button>
                  );
                })}
              </div>
              <FieldDescription>支持 1 小时至 7 天之间。</FieldDescription>
            </Field>

            <Field className="max-w-xs">
              <FieldLabel htmlFor="bp-keep">保留份数</FieldLabel>
              <IntegerInput
                id="bp-keep"
                min={1}
                max={365}
                value={keepCount}
                fallback={keepCount}
                disabled={locked}
                className="tabular-nums"
                onCommit={(n) => setKeepCount(Math.max(1, Math.min(365, n)))}
              />
              <FieldDescription>超出后自动清理最旧常规备份（1–365）。</FieldDescription>
            </Field>
          </FieldGroup>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="高级参数"
          description="底层令牌密钥轮换与终态收银台保留时间，常规部署无需调整。"
          className="border-b-0"
        >
          <Disclosure
            variant="bordered"
            label="展开底层运行参数"
            hint={`轮换 ${rotationDays} 天 · 可查看 ${obsMinutes} 分钟`}
            defaultOpen={defaultAdvancedOpen}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="adv-rot">令牌签名密钥轮换周期（天）</FieldLabel>
                <IntegerInput
                  id="adv-rot"
                  min={1}
                  max={3650}
                  value={rotationDays}
                  fallback={rotationDays}
                  disabled={locked}
                  className="tabular-nums"
                  onCommit={(n) => setRotationDays(Math.max(1, Math.min(3650, n)))}
                />
                <FieldDescription>范围 1–3650 天。</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="adv-obs">订单完结后收银台可查看时长（分钟）</FieldLabel>
                <IntegerInput
                  id="adv-obs"
                  min={1}
                  max={10_080}
                  value={obsMinutes}
                  fallback={obsMinutes}
                  disabled={locked}
                  className="tabular-nums"
                  onCommit={(mins) => {
                    const clamped = Math.max(1, Math.min(10_080, mins));
                    setObsSeconds(clamped * 60);
                  }}
                />
                <FieldDescription>范围 1–10080 分钟（最长 7 天）。</FieldDescription>
              </Field>
            </div>
          </Disclosure>
        </SettingsSectionRow>
      </div>

      <DirtyBar
        dirty={dirty && !disabled}
        saving={saving}
        onSave={() => void handleSave()}
        onReset={() => {
          setBaseRevision(s.revision);
          setIntervalSeconds(s.backup.interval_seconds);
          setUnit(
            s.backup.interval_seconds >= 86_400 && s.backup.interval_seconds % 86_400 === 0
              ? "days"
              : "hours",
          );
          setKeepCount(s.backup.keep_count);
          setBackupBase({
            intervalSeconds: s.backup.interval_seconds,
            keepCount: s.backup.keep_count,
          });
          setRotationDays(s.advanced.checkout_key_rotation_days);
          setObsSeconds(s.advanced.checkout_terminal_observation_seconds);
          setAdvBase({
            rotationDays: s.advanced.checkout_key_rotation_days,
            obsSeconds: s.advanced.checkout_terminal_observation_seconds,
          });
        }}
      />
    </>
  );
}
