import { Component, createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { isReleaseVersion, isPrereleaseVersion } from "../../src/shared/release-version";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, queryClient, result, sessionKey, type OfficialUpdate } from "@/api/client";
import { isUpdateChannel, setUpdatePreferences, useUpdatePreferences, type UpdateChannel } from "@/lib/update-preferences";
import { dismissUpdateVersion, restoreUpdateReminders, useUpdateReminder } from "@/lib/update-reminders";
import type { UpdateDialogRequest } from "@/components/update-dialog";
import { readActiveSelfUpdateHint, type ActiveSelfUpdateHint } from "@/api/self-update";

const UpdateDialog = lazy(() =>
  import("@/components/update-dialog").then((module) => ({
    default: module.UpdateDialog,
  })),
);
const SelfUpdateDialog = lazy(() =>
  import("@/components/self-update-dialog").then((module) => ({
    default: module.SelfUpdateDialog,
  })),
);
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { CopyValue } from "@/components/copy-value";
export const officialUpdateKey = ["official-update", "prerelease"] as const;
const checkInterval = 6 * 60 * 60 * 1000;
const channels: { value: UpdateChannel; label: string }[] = [
  { value: "stable", label: "仅稳定版" },
  { value: "prerelease", label: "包含预发布版" },
];
export const upgradeGuide =
  "https://github.com/Mashiro0619/PerPay/blob/main/README.md#更新";
const defaultUnavailableBackoffMs = 10 * 60 * 1000;
function backoffStorageKey(channel: UpdateChannel): string {
  return `perpay:official-update-retry:${channel}`;
}
function readStoredRetryDeadline(channel: UpdateChannel): number {
  try {
    const raw = window.sessionStorage.getItem(backoffStorageKey(channel));
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed > Date.now() ? parsed : 0;
  } catch {
    return 0;
  }
}
function writeStoredRetryDeadline(channel: UpdateChannel, deadline: number): void {
  try {
    if (deadline > Date.now()) {
      window.sessionStorage.setItem(backoffStorageKey(channel), String(deadline));
    } else {
      window.sessionStorage.removeItem(backoffStorageKey(channel));
    }
  } catch {
    // Ignore storage unavailability in restricted browsing contexts.
  }
}
function retryDeadline(error: unknown, updatedAt: number): number {
  const seconds = error instanceof ApiError ? error.retryAfter : null;
  return seconds !== null && Number.isFinite(seconds)
    ? updatedAt + seconds * 1000 : 0;
}

function useUpdateOwner() {
  const preferences = useUpdatePreferences();
  const { channel, automatic } = preferences;
  const toastId = useId();
  const selection = useMemo(() => ({
    queryKey: ["official-update", channel] as const,
    active: false,
    pending: null as { manual: boolean } | null,
    wake: undefined as (() => void) | undefined,
    lastAttemptAt: null as number | null,
  }), [channel]);
  const [completedSelection, setCompletedSelection] = useState<typeof selection | null>(null);
  const [dialogRequest, setDialogRequest] = useState<(UpdateDialogRequest & { selection: typeof selection }) | null>(null);
  const [selfUpdateRequest, setSelfUpdateRequest] = useState<{
    readonly targetVersion: string;
    readonly currentVersion: string;
    readonly releaseUrl?: string | undefined;
    readonly returnFocus: HTMLElement | null;
  } | null>(null);
  const [activeHint, setActiveHint] = useState<ActiveSelfUpdateHint | null>(() => readActiveSelfUpdateHint());
  const update = useQuery({
    queryKey: selection.queryKey,
    queryFn: async ({ signal }) => {
      if (queryClient.getQueryData(sessionKey) == null) {
        throw new DOMException("当前不能检查更新。", "AbortError");
      }
      const response = await result(api.checkOfficialUpdate({
        signal,
        query: { channel, ...(selection.pending?.manual ? { refresh: true } : {}) },
      }));
      signal.throwIfAborted();
      const data = response?.data;
      if (data?.status === "disabled") {
        if (
          !isReleaseVersion(data.current_version) ||
          !Number.isFinite(Date.parse(data.checked_at)) ||
          typeof data.reason !== "string" ||
          data.reason.trim().length === 0
        ) {
          throw new Error("官方更新响应无效，请稍后重试。");
        }
        return response;
      }
      if (
        !data ||
        !isReleaseVersion(data.current_version) ||
        !isReleaseVersion(data.latest_version) ||
        (channel === "stable" && isPrereleaseVersion(data.latest_version)) ||
        !["update_available", "up_to_date", "ahead"].includes(data.status) ||
        data.release_url !==
          "https://github.com/Mashiro0619/PerPay/releases/tag/v" +
            data.latest_version ||
        !Number.isFinite(Date.parse(data.checked_at)) ||
        !Number.isFinite(Date.parse(data.published_at))
      ) {
        throw new Error("官方更新响应无效，请稍后重试。");
      }
      return response;
    },
    // Only this owner schedules requests; observers and global refreshes cannot start one.
    enabled: false,
    staleTime: Infinity,
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: "always",
  });
  const { refetch } = update;
  const showDetails = useCallback((data: OfficialUpdate, returnFocus: HTMLElement | null = null) => {
    if (!selection.active || queryClient.getQueryData(sessionKey) == null || data.status !== "update_available") return;
    setDialogRequest({ data, channel, returnFocus, selection });
  }, [channel, selection]);
  const clearDialogRequest = useCallback((request: UpdateDialogRequest) => {
    setDialogRequest(previous => previous === request ? null : previous);
  }, []);
  const openSelfUpdate = useCallback((
    data: { readonly latest_version: string; readonly current_version: string; readonly release_url?: string | undefined },
    returnFocus: HTMLElement | null = null,
  ) => {
    if (queryClient.getQueryData(sessionKey) == null) return;
    setSelfUpdateRequest({
      targetVersion: data.latest_version,
      currentVersion: data.current_version,
      releaseUrl: data.release_url,
      returnFocus,
    });
  }, []);
  const closeSelfUpdate = useCallback(() => {
    setSelfUpdateRequest(null);
    setActiveHint(readActiveSelfUpdateHint());
  }, []);
  useEffect(() => {
    const hint = readActiveSelfUpdateHint();
    setActiveHint(hint);
    if (hint && queryClient.getQueryData(sessionKey) != null) {
      setSelfUpdateRequest({
        targetVersion: hint.target_version,
        currentVersion: hint.previous_version,
        returnFocus: null,
      });
    }
  }, []);
  const check = useCallback(async (manual = true, returnFocus: HTMLElement | null = null) => {
    if (!selection.active || selection.pending || queryClient.getQueryData(sessionKey) == null) return;
    const state = queryClient.getQueryState(selection.queryKey);
    if (!manual && Date.now() < Math.max(retryDeadline(state?.error, state?.errorUpdatedAt ?? 0), readStoredRetryDeadline(channel))) return;
    const previousAttemptAt = selection.lastAttemptAt;
    const attempt = { manual };
    selection.pending = attempt;
    selection.lastAttemptAt = Date.now();
    if (manual) toast.close(toastId);
    try {
      const outcome = await refetch();
      if (selection.active && selection.pending === attempt && outcome.status !== "pending" && outcome.error?.name !== "AbortError") {
        // A request refused by the cooldown has not checked the upstream and
        // must not postpone the next scheduled check for another six hours.
        if (outcome.error instanceof ApiError && outcome.error.status === 429) selection.lastAttemptAt = previousAttemptAt;
        if (outcome.isSuccess) {
          writeStoredRetryDeadline(channel, 0);
        } else if (outcome.error instanceof ApiError && outcome.error.status === 503) {
          const until = Math.max(
            retryDeadline(outcome.error, Date.now()),
            Date.now() + defaultUnavailableBackoffMs,
          );
          writeStoredRetryDeadline(channel, until);
        }
        setCompletedSelection(selection);
        if (manual && outcome.isSuccess) {
          const data = outcome.data.data;
          if (data.status === "disabled") {
            toast.add({
              id: toastId,
              title: data.reason,
              type: "info",
              timeout: 4000,
            });
          } else if (data.status === "update_available") showDetails(data, returnFocus);
          else toast.add({
            id: toastId,
            title: data.status === "up_to_date" ? "已是当前通道最新版本。" : "当前版本高于此通道最新发布版本。",
            type: data.status === "up_to_date" ? "success" : "info",
            timeout: 4000,
          });
        }
      }
    } finally {
      if (selection.pending === attempt) {
        selection.pending = null;
        selection.wake?.();
      }
    }
  }, [refetch, selection, showDetails, toastId]);

  useEffect(() => {
    selection.active = true;
    return () => {
      selection.active = false;
      // StrictMode can replay effects without recreating this selection. A canceled
      // attempt must neither suppress its replacement nor complete that replacement.
      if (selection.pending) selection.lastAttemptAt = null;
      selection.pending = null;
      toast.close(toastId);
      void queryClient.cancelQueries({ queryKey: selection.queryKey, exact: true });
    };
  }, [selection, toastId]);

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!automatic || !selection.active || selection.pending ||
        document.visibilityState === "hidden" || !navigator.onLine ||
        queryClient.getQueryData(sessionKey) == null) return;
      const state = queryClient.getQueryState(selection.queryKey);
      const next = Math.max(
        selection.lastAttemptAt === null ? 0 : selection.lastAttemptAt + checkInterval,
        retryDeadline(state?.error, state?.errorUpdatedAt ?? 0),
        readStoredRetryDeadline(channel),
      );
      const delay = next - Date.now();
      if (delay <= 0) {
        void check(false);
      } else {
        // Browsers clamp larger delays to 1ms; bound unusually long Retry-After values.
        timer = window.setTimeout(schedule, Math.min(delay, 2_147_483_647));
      }
    };
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    window.addEventListener("offline", schedule);
    selection.wake = schedule;
    schedule();
    return () => {
      window.clearTimeout(timer);
      if (selection.wake === schedule) selection.wake = undefined;
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
      window.removeEventListener("offline", schedule);
    };
  }, [automatic, selection, check]);

  return {
    update, check, preferences, checked: completedSelection === selection,
    selection, showDetails, clearDialogRequest,
    dialogRequest: dialogRequest?.selection === selection ? dialogRequest : null,
    selfUpdateRequest, openSelfUpdate, closeSelfUpdate, activeHint,
  };
}

const OfficialUpdateContext = createContext<ReturnType<typeof useUpdateOwner> | null>(null);

class LazyDialogBoundary extends Component<
  { children: ReactNode; resetKey?: unknown; onFailure?: () => void },
  { hasError: boolean }
> {
  override state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  override componentDidUpdate(prevProps: { resetKey?: unknown }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }
  override componentDidCatch() {
    toast.add({
      title: "更新窗口加载失败，请刷新页面后重试。",
      type: "error",
      timeout: 5000,
    });
    this.props.onFailure?.();
  }
  override render() {
    return this.state.hasError ? null : this.props.children;
  }
}

function UpdateOwner({ children }: { children: ReactNode }) {
  const value = useUpdateOwner();
  const [lastSelfUpdateRequest, setLastSelfUpdateRequest] = useState(value.selfUpdateRequest);
  if (value.selfUpdateRequest && value.selfUpdateRequest !== lastSelfUpdateRequest) {
    setLastSelfUpdateRequest(value.selfUpdateRequest);
  }
  const activeSelfUpdate = value.selfUpdateRequest ?? lastSelfUpdateRequest;
  return (
    <OfficialUpdateContext value={value}>
      {children}
      {activeSelfUpdate !== null && (
        <LazyDialogBoundary
          resetKey={value.selfUpdateRequest}
          onFailure={value.closeSelfUpdate}
        >
          <Suspense fallback={null}>
            <SelfUpdateDialog
              open={value.selfUpdateRequest !== null}
              onOpenChange={(opened) => { if (!opened) value.closeSelfUpdate(); }}
              targetVersion={activeSelfUpdate.targetVersion}
              currentVersion={activeSelfUpdate.currentVersion}
              releaseUrl={activeSelfUpdate.releaseUrl}
              returnFocus={activeSelfUpdate.returnFocus}
            />
          </Suspense>
        </LazyDialogBoundary>
      )}
    </OfficialUpdateContext>
  );
}

export function OfficialUpdateProvider({ children }: { children: ReactNode }) {
  const owner = useContext(OfficialUpdateContext);
  // A standalone System view can supply the boundary; the app's existing owner wins.
  return owner ? children : <UpdateOwner>{children}</UpdateOwner>;
}

function useOfficialUpdate() {
  const context = useContext(OfficialUpdateContext);
  if (!context) throw new Error("官方更新需要 OfficialUpdateProvider。");
  return context;
}

export function OfficialUpdateDialog() {
  const { update, checked, preferences, selection, dialogRequest, clearDialogRequest, openSelfUpdate } = useOfficialUpdate();
  const rawCandidate = checked && !selection.pending?.manual && !dialogRequest && !update.isFetching && !update.isError ? update.data?.data : undefined;
  const candidate = rawCandidate && rawCandidate.status !== "disabled" ? rawCandidate : undefined;
  const shouldActivate = candidate?.status === "update_available" || dialogRequest !== null;
  const [mounted, setMounted] = useState(shouldActivate);
  if (shouldActivate && !mounted) {
    setMounted(true);
  }
  if (!mounted) return null;
  return (
    <LazyDialogBoundary resetKey={dialogRequest ?? candidate?.latest_version}>
      <Suspense fallback={null}>
        <UpdateDialog
          channel={preferences.channel}
          selection={selection}
          candidate={candidate}
          request={dialogRequest}
          onRequestHandled={clearDialogRequest}
          onStartUpdate={openSelfUpdate}
          upgradeGuide={upgradeGuide}
        />
      </Suspense>
    </LazyDialogBoundary>
  );
}

export function useOfficialUpdateAvailable(): boolean {
  const { update, checked, preferences } = useOfficialUpdate();
  const raw = update.data?.data;
  const data = raw && raw.status !== "disabled" ? raw : undefined;
  const reminder = useUpdateReminder(preferences.channel, data?.latest_version);
  return checked && !update.isFetching && !update.isError &&
    data?.status === "update_available" && !reminder.ignored;
}
export function OfficialUpdatePanel({ currentVersion }: { currentVersion?: string }) {
  return <OfficialUpdateProvider><UpdatePanel currentVersion={currentVersion} /></OfficialUpdateProvider>;
}

function UpdatePanel({ currentVersion }: { currentVersion?: string | undefined }) {
  const { update, checked, check, preferences, showDetails, openSelfUpdate, activeHint } = useOfficialUpdate();
  const checking = update.isFetching;
  const failed = checked && update.isError;
  const rawData = checked && !checking && !update.isError ? update.data?.data : undefined;
  const disabledData = rawData?.status === "disabled" ? rawData : undefined;
  const data = rawData && rawData.status !== "disabled" ? rawData : undefined;
  const lastKnownVersion = update.data?.data.current_version;
  const knownVersion = isReleaseVersion(currentVersion)
    ? currentVersion
    : isReleaseVersion(lastKnownVersion) ? lastKnownVersion : undefined;
  const latestIsPrerelease = isPrereleaseVersion(data?.latest_version);
  const reminder = useUpdateReminder(preferences.channel, data?.latest_version);
  const status = checking
    ? "正在检查更新…"
    : failed
      ? update.error instanceof ApiError ? update.error.message : "暂时无法检查更新。"
      : disabledData
        ? disabledData.reason
        : data?.status === "update_available"
          ? "有可用更新：v" + data.latest_version + (latestIsPrerelease ? "（预发布）" : "") + (reminder.ignored ? "（已忽略）" : "")
          : null;
  const hasUpdate = data?.status === "update_available";
  const hasNotice = Boolean(status || hasUpdate || activeHint);
  return (
    <section
      className="system-update-strip"
      aria-label="官方更新"
      data-update-state={checking ? "checking" : failed ? "unavailable" : rawData?.status ?? "idle"}
    >
      <Card size="sm" className="system-update-card">
        <CardHeader className="system-update-header">
          <CardTitle role="heading" aria-level={2}>官方更新</CardTitle>
          <CardDescription className="system-update-current">
            <span>当前版本</span>
            {isPrereleaseVersion(knownVersion) && <span>（预发布）</span>}
          </CardDescription>
          <CardAction>
            <Badge variant={hasUpdate ? "warning" : "secondary"} className="font-mono">
              {knownVersion ? `v${knownVersion}` : "未知"}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent className="system-update-body">
          {hasNotice && (
            <Alert variant={hasUpdate ? "warning" : "default"} data-highlight={hasUpdate ? "true" : undefined}>
              <AlertDescription className={hasUpdate ? "flex min-w-0 flex-col gap-2.5 [&>p:not(:last-child)]:mb-0" : "flex min-w-0 flex-col gap-2.5 text-foreground [&>p:not(:last-child)]:mb-0"}>
                {status && (
                  <p className="system-update-status">
                    <span role="status" aria-label="更新状态">{status}</span>
                  </p>
                )}
                {activeHint && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>正在后台更新至 v{activeHint.target_version}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={(event) => openSelfUpdate({
                        latest_version: activeHint.target_version,
                        current_version: activeHint.previous_version,
                      }, event.currentTarget)}
                    >
                      查看更新进度
                    </Button>
                  </div>
                )}
                {hasUpdate && (
                  <div className="flex min-w-0 flex-col gap-2 text-xs">
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="font-medium">目标镜像</span>
                      <CopyValue value={"ghcr.io/mashiro0619/perpay:" + data.latest_version} label="复制目标镜像" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={(event) => openSelfUpdate(data, event.currentTarget)}
                      >
                        立即更新
                      </Button>
                      <span className="text-warning-foreground/85">
                        在线一键更新或使用升级助手。
                      </span>
                    </div>
                  </div>
                )}
              </AlertDescription>
            </Alert>
          )}
          {hasNotice && <Separator />}
          <FieldGroup className="system-update-preferences" role="group" aria-label="更新检查设置">
            <Field orientation="horizontal" className="system-update-auto">
              <FieldLabel htmlFor="official-update-automatic">自动检查更新</FieldLabel>
              <Switch id="official-update-automatic" checked={preferences.automatic} onCheckedChange={(automatic) => setUpdatePreferences({ automatic })} />
            </Field>
            <Field orientation="horizontal" className="system-update-channel">
              <FieldLabel htmlFor="official-update-channel">检查通道</FieldLabel>
              <Select items={channels} value={preferences.channel} onValueChange={(channel) => { if (isUpdateChannel(channel)) setUpdatePreferences({ channel }); }}>
                <SelectTrigger id="official-update-channel" size="sm"><SelectValue /></SelectTrigger>
                <SelectContent><SelectGroup>{channels.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
              </Select>
            </Field>
            <Button variant="outline" size="sm" className="system-update-check"
              disabled={update.isFetching} onClick={(event) => { void check(true, event.currentTarget); }}>
              {update.isFetching && <Spinner aria-hidden="true" data-icon="inline-start" />}
              检查更新
            </Button>
          </FieldGroup>
          {(data || (reminder.dismissedVersion !== null && (!hasUpdate || !reminder.ignored))) && (
            <div className="system-update-actions">
              {hasUpdate && <Button variant="ghost" size="sm" onClick={(event) => showDetails(data, event.currentTarget)}>查看更新</Button>}
              {hasUpdate && <Button variant="ghost" size="sm" onClick={() => {
                if (reminder.ignored) restoreUpdateReminders(preferences.channel);
                else dismissUpdateVersion(preferences.channel, data.latest_version);
              }}>{reminder.ignored ? "恢复此通道更新提醒" : "忽略此版本"}</Button>}
              {data && (
                <>
                  <a data-external-link aria-label="查看发布说明"
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                    href={data.release_url} target="_blank" rel="noopener noreferrer">发布说明</a>
                  <a data-external-link className={buttonVariants({ variant: "ghost", size: "sm" })}
                    href={"https://github.com/Mashiro0619/PerPay/blob/v" + data.latest_version + "/README.md#更新"} target="_blank" rel="noopener noreferrer">更新方法</a>
                </>
              )}
              {reminder.dismissedVersion !== null && (!hasUpdate || !reminder.ignored) && (
                <Button variant="ghost" size="sm" onClick={() => restoreUpdateReminders(preferences.channel)}>
                  恢复此通道更新提醒
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
