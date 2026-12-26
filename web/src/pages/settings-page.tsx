import { useEffect, useState } from "react";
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
  ApiError,
  queryClient,
  result,
  type AdminLoginSession,
  type CollectionPolicyRequest,
  type DashboardChartType,
  type SitePolicy,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsSectionRow } from "@/components/detail-layout";
import { AdminTokensSection } from "@/features/settings/admin-tokens";
import { DirtyBar } from "@/components/dirty-bar";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { PageShell } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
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
import { StudioWorkspace } from "@/features/checkout-studio/studio-workspace";
import { CheckoutThemeLibraryDialog } from "@/features/checkout-studio/checkout-theme-library-dialog";
import {
  IntegerInput,
  NotificationPolicyCard,
  OrderPolicyCard,
} from "@/features/sites/site-policy-fields";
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

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function toastError(title: string, err: unknown, type: "error" | "warning" = "error") {
  toast.add({
    title,
    description: err instanceof Error ? err.message : undefined,
    type,
  });
}

function useReportDirty(
  dirty: boolean,
  disabled: boolean,
  onDirtyChange: (dirty: boolean) => void,
) {
  useEffect(() => {
    onDirtyChange(dirty && !disabled);
    return () => onDirtyChange(false);
  }, [dirty, disabled, onDirtyChange]);
}

function useRevisionDraft<S extends { revision: number }, D>(
  data: S | undefined,
  read: (source: S) => D,
  isDirty: (draft: D, base: D) => boolean,
) {
  function snapshot(source: S) {
    const draft = read(source);
    return { draft, base: structuredClone(draft), revision: source.revision };
  }

  const [state, setState] = useState(() => (data ? snapshot(data) : null));
  // Seed on first render with data, before a switch or an error placeholder can flash.
  if (data && !state) setState(snapshot(data));
  const dirty = state !== null && isDirty(state.draft, state.base);

  // A new server revision may refresh a clean form. Never rebase unsaved changes.
  useEffect(() => {
    if (data && !dirty && state?.revision !== data.revision) setState(snapshot(data));
  }, [data?.revision]);

  function patch(changes: Partial<D>) {
    setState((prev) => prev && { ...prev, draft: { ...prev.draft, ...changes } });
  }

  function sync(source: S, edits?: Partial<D>) {
    const next = snapshot(source);
    if (edits) next.draft = { ...next.draft, ...edits };
    setState(next);
  }

  function setRevision(revision: number) {
    setState((prev) => prev && { ...prev, revision });
  }

  return { state, dirty, patch, sync, setRevision };
}

function normalizeChartType(raw: unknown): DashboardChartType {
  return raw === "BAR" || raw === "CUMULATIVE" ? raw : "AREA";
}

function normalizePolicy(policy: SitePolicy): SitePolicy {
  return {
    ...policy,
    display: normalizeSiteDisplay(policy.display),
  };
}

function backupIntervalUnit(seconds: number): "hours" | "days" {
  return seconds >= 86_400 && seconds % 86_400 === 0 ? "days" : "hours";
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
  values: Omit<CollectionPolicyRequest, "revision">;
}> = [
  {
    id: "fast",
    label: "高频",
    values: {
      active_scan_interval_seconds: 5,
      scan_interval_seconds: 30,
      minimum_scan_interval_seconds: 5,
      safety_lag_seconds: 10,
      timeout_milliseconds: 8_000,
      maximum_success_age_seconds: 90,
    },
  },
  {
    id: "balanced",
    label: "标准",
    recommended: true,
    values: {
      active_scan_interval_seconds: 8,
      scan_interval_seconds: 60,
      minimum_scan_interval_seconds: 8,
      safety_lag_seconds: 10,
      timeout_milliseconds: 8_000,
      maximum_success_age_seconds: 120,
    },
  },
  {
    id: "quiet",
    label: "低频",
    values: {
      active_scan_interval_seconds: 15,
      scan_interval_seconds: 180,
      minimum_scan_interval_seconds: 10,
      safety_lag_seconds: 20,
      timeout_milliseconds: 12_000,
      maximum_success_age_seconds: 420,
    },
  },
];

type PollFieldValues = Omit<CollectionPolicyRequest, "revision">;

function samePollFields(a: PollFieldValues, b: PollFieldValues): boolean {
  return POLLING_FIELDS.every(({ key }) => a[key] === b[key]);
}

function matchPollingPreset(value: PollFieldValues | null | undefined): string | null {
  if (!value) return null;
  return POLLING_PRESETS.find((p) => samePollFields(p.values, value))?.id ?? null;
}

const POLLING_FIELDS: ReadonlyArray<{
  key: keyof PollFieldValues;
  id?: string;
  label: string;
  hint: string;
  min: number;
  max: number;
  scale?: number;
}> = [
  { key: "active_scan_interval_seconds", label: "活跃间隔（秒）", hint: "存在待付订单时（5–3600）", min: 5, max: 3600 },
  { key: "scan_interval_seconds", label: "常规间隔（秒）", hint: "无待付订单时（5–3600）", min: 5, max: 3600 },
  { key: "minimum_scan_interval_seconds", label: "最小间隔（秒）", hint: "防接口限流（5–3600）", min: 5, max: 3600 },
  { key: "safety_lag_seconds", label: "回看延迟（秒）", hint: "暂不查最近多少秒的流水（5–300）", min: 5, max: 300 },
  { key: "timeout_milliseconds", id: "cp-timeout_seconds", label: "请求超时（秒）", hint: "范围 1–120 秒", min: 1, max: 120, scale: 1000 },
  { key: "maximum_success_age_seconds", label: "同步超时告警阈值（秒）", hint: "超时未成功同步则告警（10–86400 秒）", min: 10, max: 86400 },
];

function PollingPresetState({
  active,
  savedCurrent,
  dirty,
  compact = false,
}: {
  active: boolean;
  savedCurrent: boolean;
  dirty: boolean;
  compact?: boolean;
}) {
  if (active) {
    return (
      <span className={cn("inline-flex items-center gap-1 font-medium text-foreground", compact ? "shrink-0 text-[11px]" : "text-xs")}>
        <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{dirty ? "待保存" : "当前"}</span>
      </span>
    );
  }
  if (!savedCurrent) return null;
  return (
    <span className={cn("text-muted-foreground", compact ? "shrink-0 text-[11px]" : "text-xs font-normal")}>
      当前生效
    </span>
  );
}

type PasswordFieldKey = "current" | "new" | "confirm";

const PASSWORD_FIELDS: ReadonlyArray<{
  key: PasswordFieldKey;
  id: string;
  label: string;
  toggleSubject: string;
  autoComplete: string;
}> = [
  { key: "current", id: "pw-cur", label: "当前密码", toggleSubject: "当前密码", autoComplete: "current-password" },
  { key: "new", id: "pw-new", label: "新密码", toggleSubject: "新密码", autoComplete: "new-password" },
  { key: "confirm", id: "pw-cfm", label: "确认新密码", toggleSubject: "确认密码", autoComplete: "new-password" },
];

function PasswordInputField({
  id,
  label,
  toggleSubject,
  autoComplete,
  value,
  disabled,
  invalid,
  onChange,
}: {
  id: string;
  label: string;
  toggleSubject: string;
  autoComplete: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            type="button"
            size="icon-xs"
            aria-label={visible ? `隐藏${toggleSubject}` : `显示${toggleSubject}`}
            aria-pressed={visible}
            disabled={disabled}
            onClick={() => setVisible((v) => !v)}
          >
            {visible ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

function validateIpOrCidr(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "请输入 IPv4 / IPv6 地址或 CIDR 网段。";
  const slashIdx = trimmed.indexOf("/");
  const hasPrefix = slashIdx !== -1;
  if (hasPrefix && trimmed.indexOf("/", slashIdx + 1) !== -1) {
    return "格式无效，请填写如 192.168.1.0/24、203.0.113.10 或 2001:db8::/32。";
  }
  const addr = hasPrefix ? trimmed.slice(0, slashIdx) : trimmed;
  const prefixStr = hasPrefix ? trimmed.slice(slashIdx + 1) : null;
  if (prefixStr !== null && !/^\d{1,3}$/.test(prefixStr)) {
    return "掩码前缀必须为非负整数（IPv4 0–32，IPv6 0–128）。";
  }
  const isValidIpv4 = (ip: string) => {
    const parts = ip.split(".");
    if (parts.length !== 4) return false;
    return parts.every(
      (p) => /^\d{1,3}$/.test(p) && (p.length === 1 || !p.startsWith("0")) && Number(p) <= 255,
    );
  };
  const isValidIpv6 = (ip: string) => {
    if (!ip.includes(":")) return false;
    const doubleColons = ip.split("::");
    if (doubleColons.length > 2) return false;
    const checkParts = (part: string) => {
      if (!part) return 0;
      const segments = part.split(":");
      let count = 0;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i]!;
        if (i === segments.length - 1 && seg.includes(".")) {
          if (!isValidIpv4(seg)) return -1;
          count += 2;
        } else if (/^[0-9a-fA-F]{1,4}$/.test(seg)) {
          count += 1;
        } else {
          return -1;
        }
      }
      return count;
    };
    if (doubleColons.length === 2) {
      const left = checkParts(doubleColons[0]!);
      const right = checkParts(doubleColons[1]!);
      return left >= 0 && right >= 0 && left + right < 8;
    }
    return checkParts(ip) === 8;
  };

  if (isValidIpv4(addr)) {
    if (prefixStr !== null && Number(prefixStr) > 32) {
      return "IPv4 掩码前缀须在 0–32 之间。";
    }
    return null;
  }
  if (isValidIpv6(addr)) {
    if (prefixStr !== null && Number(prefixStr) > 128) {
      return "IPv6 掩码前缀须在 0–128 之间。";
    }
    return null;
  }
  return "请输入有效的 IPv4 / IPv6 地址或 CIDR 网段（如 203.0.113.10 或 192.168.1.0/24）。";
}

const IP_ACTION_BTN_CLASS =
  "max-w-full @max-[14rem]/ip-input:h-auto @max-[14rem]/ip-input:min-h-8 @max-[14rem]/ip-input:py-1 @max-[14rem]/ip-input:whitespace-normal";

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
export function SettingsPage({ defaultsStudio = false }: { defaultsStudio?: boolean }) {
  const { tab: rawTab } = useParams();
  const navigate = useNavigate();
  const group = defaultsStudio ? "defaults" : parseGroup(rawTab);
  const { demoReadOnly } = useAuth();
  const { allowNextNavigation } = useDraftNavigation();
  const { settings, settingsError, refetchSettings } = useWorkspace();
  const [activeDirty, setActiveDirty] = useState(false);
  const [pendingGroup, setPendingGroup] = useState<SettingsGroup | null>(null);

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
    <PageShell width={defaultsStudio ? "flush" : "md"}>
      <Tabs
        value={group}
        onValueChange={(v) => {
          if (v === "display" || v === "security" || v === "defaults" || v === "backup") {
            switchGroup(v);
          }
        }}
        className={defaultsStudio ? "hidden" : "@container/settings max-w-full min-w-0"}
      >
        <TabsList className="grid w-full grid-cols-2 @min-[17.5rem]/settings:grid-cols-4 @min-[22rem]/settings:inline-flex @min-[22rem]/settings:w-auto">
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
          <PollingAndDefaultsSection studio={defaultsStudio} disabled={demoReadOnly} onDirtyChange={setActiveDirty} />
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
        description="切换后会丢失本页未保存的修改。"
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

  const display = useRevisionDraft(
    s,
    (r) => ({
      systemName: r.display.system_name ?? "PerPay",
      chartType: normalizeChartType(r.display.dashboard_chart_type),
      notFoundDetail: r.display.checkout_not_found_detail ?? "",
    }),
    (a, b) =>
      a.systemName !== b.systemName ||
      a.chartType !== b.chartType ||
      a.notFoundDetail !== b.notFoundDetail,
  );
  const { draft, revision: baseRevision } = display.state!;
  const [saving, setSaving] = useState(false);

  const locked = disabled || saving;
  useReportDirty(display.dirty, disabled, onDirtyChange);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await result(
        api.updateDisplaySettings({
          body: {
            revision: baseRevision,
            system_name: draft.systemName.trim() || "PerPay",
            checkout_not_found_detail: draft.notFoundDetail.trim() || null,
            dashboard_chart_type: draft.chartType,
          },
        }),
      );
      syncRuntimeSettingsCaches(res);
      display.sync(res.data);
      toast.add({ title: "常规与品牌设置已保存", type: "success" });
    } catch (err) {
      toastError("保存失败", err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="实例品牌"
          description="显示在登录页、侧边栏和浏览器标签页。"
        >
          <div className="max-w-lg">
            <Field>
              <FieldLabel htmlFor="ds-sysname">系统名称</FieldLabel>
              <Input
                id="ds-sysname"
                maxLength={40}
                value={draft.systemName}
                disabled={locked}
                placeholder="PerPay"
                onChange={(e) => display.patch({ systemName: e.target.value })}
              />
            </Field>
          </div>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="总览图表"
        >
          <Field>
            <FieldLabel>默认图表类型</FieldLabel>
            <ToggleGroup
              value={[draft.chartType]}
              onValueChange={(vals) => {
                const next = vals[0];
                if (next === "AREA" || next === "BAR" || next === "CUMULATIVE") {
                  display.patch({ chartType: next });
                }
              }}
              variant="outline"
              spacing={2}
              disabled={locked}
              aria-label="默认图表类型"
              className="grid max-w-lg grid-cols-3 gap-2.5"
            >
              {CHART_TYPE_OPTIONS.map((opt) => {
                const active = draft.chartType === opt.value;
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
          title="失效链接"
          description="买家打开失效或不完整的付款链接时会看到这段提示。"
        >
          <div className="max-w-lg">
            <Field>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="ds-notfound">收银台链接失效提示</FieldLabel>
                <span
                  className={cn(
                    "font-mono text-[11px] tabular-nums",
                    draft.notFoundDetail.length >= 200
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {draft.notFoundDetail.length}/200
                </span>
              </div>
              <Textarea
                id="ds-notfound"
                rows={3}
                maxLength={200}
                value={draft.notFoundDetail}
                disabled={locked}
                placeholder="已付款请联系商家核对，勿重复付款。未付款请向商家获取新链接。"
                onChange={(e) => display.patch({ notFoundDetail: e.target.value })}
              />
            </Field>
          </div>
        </SettingsSectionRow>
      </div>

      <DirtyBar
        dirty={display.dirty && !disabled}
        saving={saving}
        onSave={() => void handleSave()}
        onReset={() => display.sync(s)}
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
  const [passwords, setPasswords] = useState<Record<PasswordFieldKey, string>>({
    current: "",
    new: "",
    confirm: "",
  });
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwErrorField, setPwErrorField] = useState<PasswordFieldKey | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  // Sessions state
  const [revokeDialog, setRevokeDialog] = useState<"others" | "all" | null>(null);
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
  const [newCidr, setNewCidr] = useState("");
  const [cidrHint, setCidrHint] = useState<string | null>(null);
  const [ipSaving, setIpSaving] = useState(false);

  const pendingCidr = newCidr.trim();
  const access = useRevisionDraft(
    accessData,
    (d) => ({ enabled: d.enabled, cidrs: [...d.cidrs] }),
    (draft, base) =>
      draft.enabled !== base.enabled ||
      JSON.stringify(draft.cidrs) !== JSON.stringify(base.cidrs) ||
      (pendingCidr.length > 0 && !draft.cidrs.includes(pendingCidr)),
  );
  const ipEnabled = access.state?.draft.enabled ?? false;
  const cidrs = access.state?.draft.cidrs ?? [];

  useReportDirty(access.dirty, disabled, onDirtyChange);

  const currentIpCidr = accessData?.current_ip
    ? accessData.current_ip.includes(":")
      ? `${accessData.current_ip}/128`
      : `${accessData.current_ip}/32`
    : null;
  const isSelfCidr = (value: string) =>
    value === currentIpCidr || value === accessData?.current_ip;

  const setFieldError = (field: PasswordFieldKey | null, message: string) => {
    setPwError(message);
    setPwErrorField(field);
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPwError(null);
    setPwErrorField(null);
    if (!passwords.current) {
      setFieldError("current", "请输入当前密码。");
      return;
    }
    const err = validatePassword(passwords.new);
    if (err) {
      setFieldError("new", err);
      return;
    }
    if (passwords.new !== passwords.confirm) {
      setFieldError("confirm", "两次输入的新密码不一致。");
      return;
    }
    setPwSaving(true);
    try {
      await result(
        api.changeAdministratorPassword({
          body: { current_password: passwords.current, new_password: passwords.new },
        }),
      );
      setPasswords({ current: "", new: "", confirm: "" });
      toast.add({ title: "管理员密码已更新", type: "success" });
      await sessionsQuery.refetch();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "修改密码失败。";
      const field = /当前密码|原密码|旧密码|密码错误/.test(msg)
        ? "current"
        : /新密码|长度|相同/.test(msg)
          ? "new"
          : null;
      setFieldError(field, msg);
    } finally {
      setPwSaving(false);
    }
  };

  const runRevoke = async (busyKey: string, errorTitle: string, task: () => Promise<void>) => {
    setRevokeBusy(busyKey);
    try {
      await task();
    } catch (e) {
      toastError(errorTitle, e);
    } finally {
      setRevokeBusy(null);
    }
  };

  const handleRevokeOne = (sessionId: string) =>
    runRevoke(sessionId, "撤销失败", async () => {
      await result(api.revokeAdministratorSession({ path: { session_id: sessionId }, body: {} }));
      toast.add({ title: "已下线该会话", type: "success" });
      await sessionsQuery.refetch();
    });

  const handleRevokeOthers = () =>
    runRevoke("others", "操作失败", async () => {
      const res = await result(api.revokeOtherAdministratorSessions({ body: {} }));
      setRevokeDialog(null);
      toast.add({ title: `已下线 ${res.data.revoked_sessions} 个其他设备会话`, type: "success" });
      await sessionsQuery.refetch();
    });

  const handleRevokeAll = () =>
    runRevoke("all", "操作失败", async () => {
      await result(api.revokeAllAdministratorSessions({ body: {} }));
      setRevokeDialog(null);
      allowNextNavigation();
      forceSignedOut("已撤销全部设备会话，请重新登录。");
      void navigate("/login", { replace: true });
    });

  const addCidr = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const formatErr = validateIpOrCidr(trimmed);
    if (formatErr) {
      setCidrHint(formatErr);
      return;
    }
    if (cidrs.includes(trimmed)) {
      setCidrHint(`规则 ${trimmed} 已存在于白名单中。`);
      return;
    }
    access.patch({ cidrs: [...cidrs, trimmed] });
    setNewCidr("");
    setCidrHint(null);
  };

  const handleSaveIp = async () => {
    if (!accessData) return;
    if (pendingCidr) {
      const formatErr = validateIpOrCidr(pendingCidr);
      if (formatErr) {
        setCidrHint(formatErr);
        return;
      }
    }
    const nextCidrs =
      pendingCidr && !cidrs.includes(pendingCidr) ? [...cidrs, pendingCidr] : cidrs;
    setIpSaving(true);
    try {
      const res = await result(
        api.updateAdminAccessSettings({
          body: {
            revision: access.state?.revision ?? accessData.revision,
            enabled: ipEnabled,
            cidrs: nextCidrs,
          },
        }),
      );
      syncRuntimeSettingsCaches(res, "admin-access");
      access.setRevision(res.data.revision);
      const refreshed = await accessQuery.refetch();
      access.sync(refreshed.data?.data ?? {
        ...accessData,
        revision: res.data.revision,
        enabled: ipEnabled,
        cidrs: nextCidrs,
      });
      setNewCidr("");
      setCidrHint(null);
      toast.add({ title: "访问白名单已保存", type: "success" });
    } catch (e) {
      if (e instanceof ApiError && e.fields.cidrs) {
        setCidrHint(e.fields.cidrs);
      }
      toastError("保存失败", e);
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
          description={`新密码至少 ${MIN_ADMIN_PASSWORD_CHARACTERS} 位。`}
        >
          <form
            onSubmit={(e) => void handleChangePassword(e)}
            className="flex max-w-md flex-col gap-4"
          >
            <FieldGroup>
              {PASSWORD_FIELDS.map((field) => (
                <PasswordInputField
                  key={field.key}
                  id={field.id}
                  label={field.label}
                  toggleSubject={field.toggleSubject}
                  autoComplete={field.autoComplete}
                  value={passwords[field.key]}
                  disabled={disabled || pwSaving}
                  invalid={pwErrorField === field.key}
                  onChange={(value) => {
                    setPasswords((prev) => ({ ...prev, [field.key]: value }));
                    if (pwErrorField === field.key) {
                      setPwError(null);
                      setPwErrorField(null);
                    }
                  }}
                />
              ))}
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
              <span className="flex flex-wrap items-center justify-between gap-1.5 tabular-nums">
                活跃设备 · {sessions.length}
                {!disabled && sessions.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="text-danger-foreground hover:bg-danger/40 hover:text-danger-foreground"
                    disabled={revokeBusy !== null}
                    onClick={() => setRevokeDialog("all")}
                  >
                    全部退出（含当前）
                  </Button>
                )}
              </span>
            )
          }
          description="默认 30 分钟无操作自动退出，最长登录 12 小时。勾选「保持登录」后，最长 30 天，不因空闲退出。"
        >
          {sessionsQuery.isPending ? (
            <Skeleton className="h-20 w-full rounded-lg" />
          ) : sessionsQuery.error ? (
            <ErrorState error={sessionsQuery.error} onRetry={() => void sessionsQuery.refetch()} />
          ) : (
            <div className="overflow-hidden rounded-lg border bg-card">
              {!disabled && otherCount > 0 && (
                <div className="flex justify-end border-b border-border/70 bg-muted/35 px-3 py-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={revokeBusy !== null}
                    onClick={() => setRevokeDialog("others")}
                  >
                    下线其他
                  </Button>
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
                      <div className="flex min-w-0 max-w-full items-start gap-3">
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
                          <Disclosure
                            label={`活跃于 ${sessionActivity(sess.last_seen_at)}`}
                            className="tabular-nums"
                          >
                            <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
                              <span className="font-mono wrap-anywhere">{sess.ip_address ?? "未知 IP"}</span>
                              <span>到期时间 {preciseDateTime(sess.expires_at)}</span>
                            </div>
                          </Disclosure>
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

        {!disabled && <AdminTokensSection />}

        <SettingsSectionRow
          title="IP 访问白名单"
          description={
            accessData?.current_ip ? (
              <span className="wrap-anywhere">
                限制后台、管理令牌和 MCP。当前访问 IP：
                <span className="font-mono">{accessData.current_ip}</span>
              </span>
            ) : (
              "限制后台、管理令牌和 MCP，支持 IPv4 / IPv6 单地址或 CIDR 网段。"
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
                    请先将当前 IP 加入白名单，以免无法登录。
                  </span>
                </div>
                <Switch
                  id="aa-enabled"
                  checked={ipEnabled}
                  disabled={ipLocked}
                  onCheckedChange={(c) =>
                    access.patch({ enabled: Boolean(c) })
                  }
                />
              </Field>

              {!disabled && (
                <div className="@container/ip-input flex flex-col gap-1.5">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Input
                      value={newCidr}
                      disabled={ipLocked}
                      aria-invalid={Boolean(cidrHint) || undefined}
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
                    <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        className={IP_ACTION_BTN_CLASS}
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
                          className={IP_ACTION_BTN_CLASS}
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
                !cidrs.some((c) => isSelfCidr(c) || c === "0.0.0.0/0" || c === "::/0") &&
                !isSelfCidr(pendingCidr) && (
                  <p className="flex items-start gap-1.5 rounded-md border border-warning-foreground/30 bg-warning/20 px-3 py-2 text-xs text-foreground">
                    <AlertCircleIcon
                      className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      aria-hidden="true"
                    />
                    <span>
                      白名单中没有当前 IP（
                      <code className="font-mono">{accessData.current_ip}</code>
                      ）。若已有网段也不包含它，保存后将无法访问后台。
                    </span>
                  </p>
                )}

              {cidrs.length > 0 ? (
                <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
                  {cidrs.map((item) => (
                    <div key={item} className="flex items-center justify-between gap-2 px-4 py-2.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 font-mono text-xs wrap-anywhere">{item}</span>
                        {isSelfCidr(item) && (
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
                          onClick={() =>
                              access.patch({ cidrs: cidrs.filter((x) => x !== item) })
                          }
                        >
                          <Trash2Icon aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  ))}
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
        dirty={access.dirty && !disabled}
        saving={ipSaving}
        message="IP 访问白名单有未保存的更改"
        onSave={() => void handleSaveIp()}
        onReset={() => {
          if (!accessData) return;
          access.sync(accessData);
          setNewCidr("");
          setCidrHint(null);
        }}
      />

      <ConfirmDialog
        open={revokeDialog === "others"}
        onOpenChange={(open) => !open && setRevokeDialog(null)}
        title={`下线其他 ${otherCount} 台设备`}
        description="其他设备将立即退出，当前浏览器保持登录。"
        confirmLabel="确认下线"
        destructive
        pending={revokeBusy === "others"}
        onConfirm={handleRevokeOthers}
      />

      <ConfirmDialog
        open={revokeDialog === "all"}
        onOpenChange={(open) => !open && setRevokeDialog(null)}
        title="退出全部设备"
        description="所有设备将立即退出，包括当前浏览器。请确保记得管理员密码。"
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
  studio,
  disabled,
  onDirtyChange,
}: {
  studio: boolean;
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const navigate = useNavigate();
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

  const poll = useRevisionDraft(
    pollData,
    (d) => ({ ...d }),
    (draft, base) => !samePollFields(draft, base),
  );
  const policy = useRevisionDraft(
    defaultsData,
    (d) => structuredClone(normalizePolicy(d.policy)),
    (draft, base) => JSON.stringify(draft) !== JSON.stringify(base),
  );
  const [saving, setSaving] = useState(false);
  const [themeLibOpen, setThemeLibOpen] = useState(false);

  const pollDraft = poll.state?.draft ?? null;
  const policyDraft = policy.state?.draft ?? null;
  const dirty = poll.dirty || policy.dirty;
  useReportDirty(dirty, disabled, onDirtyChange);

  const matchedPresetId = matchPollingPreset(poll.state?.draft);
  const savedPresetId = matchPollingPreset(poll.state?.base);
  const customActive = matchedPresetId === null;
  const customSavedCurrent = Boolean(poll.state?.base) && savedPresetId === null;

  if (pollQuery.isPending || defaultsQuery.isPending) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }

  const locked = disabled || saving;

  const handleSave = async (appearanceOnly = false) => {
    setSaving(true);
    let pollSaved = false;
    try {
      if (!appearanceOnly && poll.dirty && poll.state) {
        const res = await result(api.updateCollectionPolicy({ body: poll.state.draft }));
        syncRuntimeSettingsCaches(res, "collection-policy");
        pollSaved = true;
        const refreshed = await pollQuery.refetch();
        poll.sync(refreshed.data?.data ?? poll.state.draft);
      }
      if (policy.dirty && policy.state && defaultsData) {
        const bodyPolicy = appearanceOnly
          ? { ...policy.state.base, display: policy.state.draft.display }
          : policy.state.draft;
        const res = await result(
          api.updateSiteDefaults({
            body: { revision: policy.state.revision, policy: bodyPolicy },
          }),
        );
        queryClient.setQueryData(["site-defaults"], res);
        const edits = appearanceOnly
          ? { ...policy.state.draft, display: normalizeSiteDisplay(res.data.policy.display) }
          : undefined;
        policy.sync(res.data, edits);
      }
      toast.add({
        title: appearanceOnly ? "新网站默认外观已保存" : "查账与默认策略已保存",
        type: "success",
      });
      return true;
    } catch (err) {
      toastError(
        pollSaved ? "查账策略已保存，但默认策略保存失败" : "保存失败",
        err,
        pollSaved ? "warning" : "error",
      );
      return false;
    } finally {
      setSaving(false);
    }
  };

  if (studio) {
    if (!policy.state || !defaultsData) {
      return (
        <div className="flex flex-col items-start gap-3 p-4">
          <Button variant="ghost" onClick={() => void navigate("/settings/site-defaults", { replace: true })}>
            返回系统设置
          </Button>
          <ErrorState error={defaultsQuery.error} onRetry={() => void defaultsQuery.refetch()} />
        </div>
      );
    }
    const { draft, base } = policy.state;
    const updateDisplay = (display: SitePolicy["display"]) =>
      policy.patch({ display });
    return (
      <StudioWorkspace
        title="新网站默认外观"
        backTo="/settings/site-defaults"
        orderPolicy={draft.orders}
        value={draft.display}
        dirty={JSON.stringify(draft.display) !== JSON.stringify(base.display)}
        otherDirty={
          poll.dirty ||
          JSON.stringify({ ...draft, display: base.display }) !== JSON.stringify(base)
        }
        withinSettings={(path) => ["/settings/site-defaults", "/settings/defaults", "/settings/collection-policy"].includes(path)}
        disabled={locked}
        saving={saving}
        onChange={updateDisplay}
        onReset={() => updateDisplay(base.display)}
        onSave={() => handleSave(true)}
      />
    );
  }

  return (
    <>
      <div className="flex flex-col">
        <SettingsSectionRow
          title="支付宝查账节奏"
          description="有待付订单时会加快查账，调整需保存后生效。付款确认还需等待支付宝更新账单。"
        >
          {pollQuery.error || !pollDraft ? (
            <ErrorState error={pollQuery.error} onRetry={() => void pollQuery.refetch()} />
          ) : (
            <div className="flex flex-col gap-3.5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {POLLING_PRESETS.map((preset) => {
                  const active = matchedPresetId === preset.id;
                  const isSavedCurrent = savedPresetId === preset.id;
                  return (
                    <Button
                      key={preset.id}
                      type="button"
                      variant="ghost"
                      aria-pressed={active}
                      disabled={locked}
                      onClick={() => poll.patch(preset.values)}
                      className={cn(
                        "flex h-auto flex-col items-start gap-1 rounded-lg border px-3.5 py-3 text-left font-normal whitespace-normal transition-colors",
                        active
                          ? "border-foreground bg-accent text-accent-foreground"
                          : "border-border bg-card text-foreground hover:bg-muted/35",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-1.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
                          <span>{preset.label}</span>
                          {preset.recommended && (
                            <span className="text-[11px] font-normal text-muted-foreground">推荐</span>
                          )}
                        </span>
                        <PollingPresetState
                          active={active}
                          savedCurrent={isSavedCurrent}
                          dirty={poll.dirty}
                          compact
                        />
                      </div>
                      <span className="font-mono text-[11px] text-foreground/80 tabular-nums">
                        待付 {preset.values.active_scan_interval_seconds} 秒 · 空闲 {preset.values.scan_interval_seconds} 秒
                      </span>
                      <span className="text-[11px] leading-snug text-muted-foreground">
                        账单延迟 {preset.values.safety_lag_seconds} 秒查询
                      </span>
                    </Button>
                  );
                })}
              </div>

              <Disclosure
                variant="bordered"
                className={cn(
                  customActive &&
                    "border-foreground [&>[data-slot=collapsible-trigger]]:bg-accent [&>[data-slot=collapsible-trigger]]:text-accent-foreground [&>[data-slot=collapsible-trigger]]:hover:bg-accent/90",
                )}
                label={
                  <span className="inline-flex items-center gap-2">
                    <span>自定义查账间隔</span>
                    <PollingPresetState
                      active={customActive}
                      savedCurrent={customSavedCurrent}
                      dirty={poll.dirty}
                    />
                  </span>
                }
                hint={
                  <span className={cn(customActive && "text-foreground/80")}>
                    待付 {pollDraft.active_scan_interval_seconds} 秒 · 空闲 {pollDraft.scan_interval_seconds} 秒 · 延迟 {pollDraft.safety_lag_seconds} 秒
                  </span>
                }
              >
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {POLLING_FIELDS.map((f) => {
                    const id = f.id ?? `cp-${f.key}`;
                    const displayValue = f.scale
                      ? clamp(Math.round(pollDraft[f.key] / f.scale), f.min, f.max)
                      : pollDraft[f.key];
                    return (
                      <Field key={f.key}>
                        <FieldLabel htmlFor={id}>{f.label}</FieldLabel>
                        <IntegerInput
                          id={id}
                          min={f.min}
                          max={f.max}
                          value={displayValue}
                          fallback={displayValue}
                          disabled={locked}
                          className="tabular-nums"
                          onCommit={(n) => {
                            const clamped = clamp(n, f.min, f.max);
                        poll.patch({ [f.key]: f.scale ? clamped * f.scale : clamped });
                          }}
                        />
                        <FieldDescription>{f.hint}</FieldDescription>
                      </Field>
                    );
                  })}
                </div>
              </Disclosure>
              {poll.dirty && (
                <p className="text-xs text-muted-foreground">
                  已调整查账节奏，点击底部「保存更改」后生效。
                </p>
              )}
            </div>
          )}
        </SettingsSectionRow>

        <SettingsSectionRow
          title="新站点默认策略"
          description="只对新建网站生效。"
        >
          {defaultsQuery.error || !policyDraft ? (
            <ErrorState error={defaultsQuery.error} onRetry={() => void defaultsQuery.refetch()} />
          ) : (
            <div className="flex flex-col gap-5">
              <OrderPolicyCard
                value={policyDraft.orders}
                disabled={locked}
                onChange={(orders) => policy.patch({ orders })}
              />
              <NotificationPolicyCard
                value={policyDraft.notification_delivery}
                disabled={locked}
                onChange={(notification_delivery) =>
                  policy.patch({ notification_delivery })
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
              description="默认外观只用于新网站。主题可供多个网站使用。"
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
                      disabled={saving}
                      onClick={() => void navigate("/settings/site-defaults/checkout")}
                    >
                      <SlidersHorizontalIcon data-icon="inline-start" aria-hidden="true" />
                      打开收银台工坊
                    </Button>
                  </div>
                </div>
              </div>

              <CheckoutThemeLibraryDialog
                open={themeLibOpen}
                onOpenChange={setThemeLibOpen}
                currentDisplay={normDisplay}
                currentAssetOwner={{ ownerType: "defaults", ownerId: "defaults" }}
                disabled={locked}
                onApplyTheme={(display) => {
                  policy.patch({ display });
                  void queryClient.invalidateQueries({ queryKey: ["checkout-assets"] });
                }}
                onUnboundTheme={(removedId) => {
                  if (normDisplay.checkout_theme_id === removedId) {
                      policy.patch({ display: { ...normDisplay, checkout_theme_id: null } });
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
        allowPathname={(path) => path === "/settings/site-defaults/checkout"}
        onSave={() => void handleSave()}
        onReset={() => {
          if (pollData) poll.sync(pollData);
          if (defaultsData) policy.sync(defaultsData);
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

  const schedule = useRevisionDraft(
    s,
    ({ backup }) => ({
      intervalSeconds: backup.interval_seconds,
      keepCount: backup.keep_count,
      unit: backupIntervalUnit(backup.interval_seconds),
    }),
    (a, b) => a.intervalSeconds !== b.intervalSeconds || a.keepCount !== b.keepCount,
  );
  const params = useRevisionDraft(
    s,
    ({ advanced }) => ({
      rotationDays: advanced.checkout_key_rotation_days,
      obsSeconds: advanced.checkout_terminal_observation_seconds,
    }),
    (a, b) => a.rotationDays !== b.rotationDays || a.obsSeconds !== b.obsSeconds,
  );
  const backup = schedule.state!.draft;
  const { unit } = backup;
  const advanced = params.state!.draft;
  const [saving, setSaving] = useState(false);
  const [baseRevision, setBaseRevision] = useState(s.revision);
  const dirty = schedule.dirty || params.dirty;
  // Both requests share a revision, even when just one form is dirty.
  useEffect(() => {
    if (!dirty) setBaseRevision(s.revision);
  }, [s.revision]);
  const locked = disabled || saving;
  useReportDirty(dirty, disabled, onDirtyChange);

  const displayInterval =
    unit === "days"
      ? clamp(Math.round(backup.intervalSeconds / 86_400), 1, 7)
      : clamp(Math.round(backup.intervalSeconds / 3600), 1, 168);

  const obsMinutes = Math.max(1, Math.round(advanced.obsSeconds / 60));

  const handleSave = async () => {
    setSaving(true);
    let backupSaved = false;
    try {
      let currentRev = baseRevision;
      if (schedule.dirty) {
        const res = await result(
          api.updateBackupSettings({
            body: {
              revision: currentRev,
              interval_seconds: backup.intervalSeconds,
              keep_count: backup.keepCount,
            },
          }),
        );
        syncRuntimeSettingsCaches(res);
        backupSaved = true;
        schedule.sync(res.data);
        currentRev = res.data.revision;
        setBaseRevision(currentRev);
      }
      if (params.dirty) {
        const res = await result(
          api.updateAdvancedSettings({
            body: {
              revision: currentRev,
              checkout_key_rotation_days: advanced.rotationDays,
              checkout_terminal_observation_seconds: advanced.obsSeconds,
            },
          }),
        );
        syncRuntimeSettingsCaches(res);
        params.sync(res.data);
        setBaseRevision(res.data.revision);
      }
      await queryClient.invalidateQueries({ queryKey: statusKey });
      toast.add({ title: "备份与高级设置已保存", type: "success" });
    } catch (err) {
      if (backupSaved) {
        await queryClient.invalidateQueries({ queryKey: statusKey });
      }
      toastError(
        backupSaved ? "自动备份计划已保存，但高级参数保存失败" : "保存失败",
        err,
        backupSaved ? "warning" : "error",
      );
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
              {backupIntervalLabel(backup.intervalSeconds)}备份一次，保留 {backup.keepCount} 份（约{" "}
              {durationLabel(backup.intervalSeconds * backup.keepCount)}）。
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
                    schedule.patch({ intervalSeconds: clamp(nextSec, 3600, 604_800) });
                  }}
                />
                <Select
                  items={UNIT_ITEMS}
                  value={unit}
                  disabled={locked}
                  onValueChange={(next) => {
                    if (next === "days") {
                      const days = clamp(Math.round(backup.intervalSeconds / 86_400), 1, 7);
                      schedule.patch({ unit: next, intervalSeconds: days * 86_400 });
                    } else if (next === "hours") {
                      schedule.patch({ unit: next });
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
                  const active = backup.intervalSeconds === p.seconds;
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
                      schedule.patch({ intervalSeconds: p.seconds, unit: backupIntervalUnit(p.seconds) });
                      }}
                    >
                      {p.label}
                    </Button>
                  );
                })}
              </div>
              <FieldDescription>间隔 1 小时至 7 天。</FieldDescription>
            </Field>

            <Field className="max-w-xs">
              <FieldLabel htmlFor="bp-keep">保留份数</FieldLabel>
              <IntegerInput
                id="bp-keep"
                min={1}
                max={365}
                value={backup.keepCount}
                fallback={backup.keepCount}
                disabled={locked}
                className="tabular-nums"
                onCommit={(n) =>
                  schedule.patch({ keepCount: clamp(n, 1, 365) })
                }
              />
              <FieldDescription>可保留 1–365 份，超出后自动删除最早的常规备份。</FieldDescription>
            </Field>
          </FieldGroup>
        </SettingsSectionRow>

        <SettingsSectionRow
          title="高级参数"
          description="通常无需修改。"
          className="border-b-0"
        >
          <Disclosure
            variant="bordered"
            label="密钥轮换与收银台保留时间"
            hint={`轮换 ${advanced.rotationDays} 天 · 可查看 ${obsMinutes} 分钟`}
            defaultOpen={defaultAdvancedOpen}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="adv-rot">令牌签名密钥轮换周期（天）</FieldLabel>
                <IntegerInput
                  id="adv-rot"
                  min={1}
                  max={3650}
                  value={advanced.rotationDays}
                  fallback={advanced.rotationDays}
                  disabled={locked}
                  className="tabular-nums"
                  onCommit={(n) =>
                    params.patch({ rotationDays: clamp(n, 1, 3650) })
                  }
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
                  onCommit={(mins) =>
                    params.patch({ obsSeconds: clamp(mins, 1, 10_080) * 60 })
                  }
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
          schedule.sync(s);
          params.sync(s);
        }}
      />
    </>
  );
}
