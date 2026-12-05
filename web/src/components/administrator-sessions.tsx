import { useRef, useState } from "react";
import { useParams } from "react-router";
import { onlineManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, MoreHorizontal, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Link, useDetailBack } from "@/navigation";
import { useListReturnRestoration } from "@/lib/list-return";
import { MobileHeaderActions } from "@/components/site-header";
import { BusinessTable, type BusinessColumn } from "@/components/business-table";
import { OverlaySummary } from "@/components/overlay-actions";
import { OverlayRecordList } from "@/components/overlay-record-list";
import { useOverlayCloseGuard, useOverlayContext } from "@/lib/overlay-context";
import { MetaRow, PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { api, result, type AdminLoginSession } from "@/api/client";
import { useSession } from "@/auth";
import { useDraftGuard } from "@/drafts";
import { dateTime, naturalCollator } from "@/lib/format";
import { sessionActivity, sessionDevice } from "@/lib/session-device";
import { useSuccessToast } from "@/components/Feedback";
import { ErrorNotice, Loading } from "@/components/request-state";
import { PageHeading } from "@/components/page-heading";
import { DetailPage } from "@/components/detail/DetailPrimitives";
import { ActionBar } from "@/components/record/ActionBar";
import { Disclosure } from "@/components/record/Disclosure";
import { FieldList } from "@/components/record/FieldList";
import { RecordSummary } from "@/components/record/RecordSummary";
import { RecordTime } from "@/components/record/Timeline";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  DialogBody,
} from "@/components/admin-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/admin-empty";
import { Spinner } from "@/components/ui/spinner";

export const administratorSessionsKey = ["administrator-sessions"] as const;

export function AdministratorSessionDetailOverlay() {
  const { sessionId } = useParams();
  return <AdministratorSessions detailSessionId={sessionId} />;
}

type SessionAction =
  | { kind: "logout" | "others" | "all" }
  | { kind: "single"; session: AdminLoginSession };

function confirmation(action: SessionAction) {
  switch (action.kind) {
    case "logout": return { title: "退出当前登录？", description: "当前设备需要重新登录。", label: "退出当前登录" };
    case "others": return { title: "退出其他设备？", description: "其他设备将立即下线，当前设备保持登录。", label: "退出其他设备" };
    case "all": return { title: "退出全部设备？", description: "包括当前设备，所有已登录设备都需要重新登录。", label: "退出全部设备" };
    case "single": return {
      title: "强制下线此设备？",
      description: `${sessionDevice(action.session.user_agent).label}，登录 IP：${action.session.ip_address ?? "未记录"}。此设备将立即下线，需要重新登录。`,
      label: "强制下线",
    };
  }
}

/** When the session was last used: what tells active sessions apart at a glance. */
function conclusion(session: AdminLoginSession) {
  return <>最近活跃：<RecordTime value={session.last_seen_at} /></>;
}

export function AdministratorSessions({ detailSessionId }: { detailSessionId?: string } = {}) {
  const overlay = useOverlayContext();
  const queryClient = useQueryClient();
  const session = useSession();
  const { requestDiscard } = useDraftGuard();
  const success = useSuccessToast();
  const detailBack = useDetailBack("/settings/security", "返回登录与访问安全", { global: true });
  const [action, setAction] = useState<SessionAction | null>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLDivElement | null>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const sending = useRef(false);
  const sessions = useQuery({
    queryKey: administratorSessionsKey,
    queryFn: ({ signal }) => result(api.listAdministratorSessions({ signal })),
    staleTime: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const operation = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async (nextAction: SessionAction) => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，会话操作未提交。恢复连接后请重新确认。");
      switch (nextAction.kind) {
        case "logout": await result(api.logoutAdministratorSession({ body: {} })); return null;
        case "all": await result(api.revokeAllAdministratorSessions({ body: {} })); return null;
        case "single": await result(api.revokeAdministratorSession({ path: { session_id: nextAction.session.session_id }, body: {} })); return null;
        case "others": return (await result(api.revokeOtherAdministratorSessions({ body: {} }))).data.revoked_sessions;
      }
    },
    onSuccess: (count, completed) => {
      if (completed.kind === "logout" || completed.kind === "all") {
        session.forget();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: administratorSessionsKey });
      setAction(null);
      success(completed.kind === "single" ? "已强制下线该设备" : count ? `已退出 ${count} 台其他设备` : "没有其他已登录设备");
    },
    onSettled: () => { sending.current = false; },
  });
  useOverlayCloseGuard(() => sending.current || operation.isPending);
  const rows = (sessions.data?.data ?? []).toSorted((left, right) =>
    Number(right.is_current) - Number(left.is_current) ||
    new Date(right.last_seen_at).getTime() - new Date(left.last_seen_at).getTime() ||
    naturalCollator.compare(left.session_id, right.session_id),
  );
  const { returnState, recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration({
    ready: !detailSessionId && Boolean(sessions.data),
    notifyWhenMissing: false,
  });
  const hasOthers = rows.some(row => !row.is_current);
  const details = action ? confirmation(action) : null;
  function open(nextAction: SessionAction, trigger: HTMLButtonElement | null) {
    origin.current = trigger;
    const show = () => {
      operation.reset();
      setAction(nextAction);
    };
    if (nextAction.kind === "logout" || nextAction.kind === "all") requestDiscard(show);
    else show();
  }
  function restoreFocus() {
    return origin.current?.isConnected && !origin.current.disabled ? origin.current : heading.current;
  }
  const selected = rows.find(row => row.session_id === detailSessionId);
  const columns: BusinessColumn<AdminLoginSession>[] = [
    { id: "device", label: "设备", layout: "identity", hideable: false, cell: row => <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Link data-row-link to={"/settings/security/sessions/" + encodeURIComponent(row.session_id)}>{sessionDevice(row.user_agent).label}</Link>
      {row.is_current && <Badge variant="secondary">当前</Badge>}
    </div> },
    { id: "ip", label: "登录 IP", summaryDefault: true, cell: row => row.ip_address ?? "未记录" },
    { id: "activity", label: "最近活跃", layout: "datetime", summaryDefault: true, cell: row => <time dateTime={row.last_seen_at} title={dateTime(row.last_seen_at) + "（北京时间）"}>{sessionActivity(row.last_seen_at)}</time> },
    { id: "actions", label: "操作", layout: "actions", hideable: false, cell: row => <Button variant="outline" size="sm" className={row.is_current ? undefined : "text-destructive hover:bg-destructive/10 hover:text-destructive dark:text-red-300 dark:hover:text-red-200"} disabled={operation.isPending}
      aria-label={row.is_current ? "退出当前登录" : `强制下线 ${sessionDevice(row.user_agent).label}`}
      onClick={event => open(row.is_current ? { kind: "logout" } : { kind: "single", session: row }, event.currentTarget)}>{row.is_current ? "退出当前登录" : "强制下线"}</Button> },
  ];
  return (
    <>
      {detailSessionId ? (
        overlay ? (
          <DetailPage>
            {/* Until a session is found, the overlay shows its route title as the heading. */}
            {selected && <PageHeading title={sessionDevice(selected.user_agent).label} />}
            <ErrorNotice error={sessions.error} retry={() => { void sessions.refetch(); }} />
            {sessions.isPending ? <Loading label="正在读取登录会话…" /> : selected ? <>
              <OverlaySummary>
                <RecordSummary label="会话概况" status={<Badge variant={selected.is_current ? "secondary" : "outline"}>{selected.is_current ? "当前设备" : "其他设备"}</Badge>} meta={[conclusion(selected)]} />
              </OverlaySummary>
              <div className="flex min-w-0 flex-col gap-3">
                <FieldList items={[
                  { label: "登录 IP", value: selected.ip_address ?? "未记录", kind: selected.ip_address ? "id" : undefined, copy: selected.ip_address ?? undefined },
                  { label: "登录方式", value: "密码" },
                  { label: "到期时间", value: <RecordTime value={selected.expires_at} />, kind: "time" },
                  !selected.user_agent && { label: "设备信息", value: "未记录" },
                ]} />
                {/* The title already names the browser and system; the raw User-Agent is kept for checking. */}
                {selected.user_agent && <Disclosure label="设备信息">
                  <p className="font-mono text-xs leading-5 text-muted-foreground wrap-anywhere">{selected.user_agent}</p>
                </Disclosure>}
              </div>
            </> : !sessions.error && <Empty><EmptyHeader><EmptyTitle>此会话已结束</EmptyTitle><EmptyDescription>已失效的会话不再出现在有效会话列表中。</EmptyDescription></EmptyHeader></Empty>}
            {selected && <ActionBar menuLabel="更多操作，会话操作" primary={{
              label: selected.is_current ? "退出当前登录" : "强制下线",
              danger: true,
              disabled: operation.isPending,
              onSelect: trigger => open(selected.is_current ? { kind: "logout" } : { kind: "single", session: selected }, trigger),
            }} />}
          </DetailPage>
        ) : (
          <PageShell width="sm" data-settings-section="security">
            <MobileHeaderActions>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="刷新"
                title="刷新"
                disabled={operation.isPending || sessions.isFetching}
                onClick={() => { void sessions.refetch(); }}
              >
                <RefreshCw aria-hidden="true" className={sessions.isFetching ? "animate-spin" : undefined} />
              </Button>
            </MobileHeaderActions>
            <PageHeader
              back={detailBack}
              title={selected ? sessionDevice(selected.user_agent).label : "登录会话详情"}
              badge={selected ? (
                <Badge variant={selected.is_current ? "secondary" : "outline"}>
                  {selected.is_current ? "当前设备" : "其他设备"}
                </Badge>
              ) : undefined}
              description={selected ? conclusion(selected) : "查看当前管理员登录设备、来源 IP 与过期时间。"}
              keepDescriptionOnMobile={Boolean(selected)}
              actions={
                <>
                  <PageRefreshButton
                    busy={sessions.isFetching}
                    disabled={operation.isPending}
                    className="hidden md:inline-flex"
                    onClick={() => { void sessions.refetch(); }}
                  />
                  {selected && (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={operation.isPending}
                      onClick={(event) => open(selected.is_current ? { kind: "logout" } : { kind: "single", session: selected }, event.currentTarget)}
                    >
                      <LogOut data-icon="inline-start" />
                      {selected.is_current ? "退出当前登录" : "强制下线"}
                    </Button>
                  )}
                </>
              }
            />
            <ErrorNotice error={sessions.error} retry={() => { void sessions.refetch(); }} />
            {sessions.isPending ? (
              <Loading label="正在读取登录会话…" />
            ) : selected ? (
              <Card>
                <CardHeader>
                  <CardTitle>会话信息</CardTitle>
                  <CardDescription>核对本次登录的来源网络、有效期与浏览器标识。</CardDescription>
                </CardHeader>
                <CardContent className="flex min-w-0 flex-col gap-4">
                  <div className="divide-y">
                    <MetaRow
                      label="登录 IP"
                      value={selected.ip_address ?? "未记录"}
                      mono={Boolean(selected.ip_address)}
                      copyValue={selected.ip_address ?? undefined}
                    />
                    <MetaRow label="到期时间" value={<RecordTime value={selected.expires_at} />} />
                    {!selected.user_agent && <MetaRow label="设备信息" value="未记录" />}
                  </div>
                  {selected.user_agent && (
                    <Disclosure label="原始 User-Agent">
                      <p className="font-mono text-xs leading-5 text-muted-foreground wrap-anywhere">{selected.user_agent}</p>
                    </Disclosure>
                  )}
                </CardContent>
              </Card>
            ) : !sessions.error && (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>此会话已结束</EmptyTitle>
                  <EmptyDescription>已失效的会话不再出现在有效会话列表中。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </PageShell>
        )
      ) : <Card size="sm" className="administrator-sessions-card" data-login-sessions>
        <CardHeader className="administrator-sessions-header">
          <CardTitle ref={heading} tabIndex={-1} role="heading" aria-level={2}>登录会话</CardTitle>
          <CardDescription>查看并退出当前正在使用此账号的登录会话。</CardDescription>
          <CardAction className="administrator-sessions-actions flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="刷新登录会话"
              disabled={operation.isPending || sessions.isFetching}
              onClick={() => { clearRecent(); void sessions.refetch(); }}
            >
              <RefreshCw className={cn(sessions.isFetching && "animate-spin")} />
            </Button>
            {hasOthers && (
              <>
                <Button variant="outline" size="sm" disabled={operation.isPending} onClick={event => open({ kind: "others" }, event.currentTarget)}>
                  <LogOut data-icon="inline-start" />退出其他设备
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button ref={menuTrigger} variant="ghost" size="icon-sm" aria-label="会话操作" disabled={operation.isPending} />}>
                    <MoreHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      <DropdownMenuItem variant="destructive" onClick={() => open({ kind: "all" }, menuTrigger.current)}>退出全部设备</DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </CardAction>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <ErrorNotice scope="page" error={sessions.error} retry={() => { void sessions.refetch(); }} />
          {sessions.isPending ? <Loading label="正在读取登录会话…" /> : sessions.data && (
            rows.length ? (
              <OverlayRecordList items={rows.map(row => "/settings/security/sessions/" + encodeURIComponent(row.session_id))}>
                <div className="flex flex-col gap-2.5 md:hidden" data-mobile-sessions>
                  {rows.map((row) => (
                    <div
                      key={row.session_id}
                      {...recordAttrs(row.session_id)}
                      className="rounded-lg border bg-muted/15 px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 pb-2">
                        <Link
                          global
                          to={"/settings/security/sessions/" + encodeURIComponent(row.session_id)}
                          onClick={() => rememberBeforeLeave(row.session_id)}
                          className="min-w-0 truncate text-sm font-medium text-foreground underline-offset-4 hover:underline"
                        >
                          {sessionDevice(row.user_agent).label}
                        </Link>
                        {row.is_current && <Badge variant="secondary">当前</Badge>}
                      </div>
                      <div className="divide-y border-t text-xs">
                        <MetaRow label="登录 IP" value={row.ip_address ?? "未记录"} mono={Boolean(row.ip_address)} />
                        <MetaRow
                          label="最近活跃"
                          value={
                            <time dateTime={row.last_seen_at} title={dateTime(row.last_seen_at) + "（北京时间）"}>
                              {sessionActivity(row.last_seen_at)}
                            </time>
                          }
                        />
                      </div>
                      <div className="mt-2.5 flex justify-end border-t pt-2.5">
                        <Button
                          variant={row.is_current ? "outline" : "ghost"}
                          size="sm"
                          disabled={operation.isPending}
                          aria-label={row.is_current ? "退出当前登录" : `强制下线 ${sessionDevice(row.user_agent).label}`}
                          onClick={(event) => open(row.is_current ? { kind: "logout" } : { kind: "single", session: row }, event.currentTarget)}
                        >
                          {row.is_current ? "退出当前登录" : "强制下线"}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block">
                  <BusinessTable id="administrator-sessions" items={rows} columns={columns} rowId={row => row.session_id} returnState={returnState} density="compact" columnsMenu={false} aria-label="登录会话列表" />
                </div>
              </OverlayRecordList>
            ) : (
              <Empty><EmptyHeader><EmptyTitle>没有可显示的登录会话</EmptyTitle><EmptyDescription>刷新后查看当前有效的登录会话。</EmptyDescription></EmptyHeader></Empty>
            )
          )}
        </CardContent>
      </Card>}
      <AlertDialog open={action !== null} onOpenChange={(open, event) => {
        if (!open && sending.current) event.cancel();
        else if (!open) setAction(null);
      }}>
        <AlertDialogContent finalFocus={restoreFocus}>
          <AlertDialogHeader><AlertDialogTitle>{details?.title}</AlertDialogTitle></AlertDialogHeader>
          <DialogBody>
            <AlertDialogDescription>{details?.description}</AlertDialogDescription>
            <ErrorNotice error={operation.error} />
          </DialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={operation.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={operation.isPending} onClick={() => {
              if (!action || sending.current) return;
              sending.current = true;
              operation.mutate(action);
            }}>
              {operation.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
              {details?.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
