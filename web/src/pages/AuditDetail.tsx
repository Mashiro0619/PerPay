import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, RefreshCw } from "lucide-react";
import { useParams } from "react-router";
import { auditEventQuery } from "@/api/audit";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  auditActionLabel,
  auditClientLabel,
  auditContextUnavailable,
  auditDuration,
  auditSubjectLabel,
} from "@/lib/audit";
import { dateTime } from "@/lib/format";
import { Link, useDetailBack } from "@/navigation";
import {
  BackLink,
  DetailTwoColumn,
  MetaRow,
  PageHeader,
  PageRefreshButton,
  PageShell,
} from "@/components/admin/page-shell";
import { MobileHeaderActions, MobileHeaderBack } from "@/components/site-header";
import { StatusPill } from "@/components/admin/status-pill";
import { AuditActor, AuditChanges, AuditSite } from "@/components/audit-record";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

export default function AuditDetail() {
  const { source = "", eventId = "" } = useParams();
  const valid = (source === "core" || source === "activity") && Boolean(eventId);
  const back = useDetailBack("/audit", "返回审计日志");
  const globalBack = { ...back, global: true as const };
  const [detailsCopied, setDetailsCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  function copyDetailsJson(text: string) {
    if (!navigator.clipboard?.writeText) {
      toast.add({ title: "当前浏览器不支持自动复制", type: "error", timeout: 3000 });
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setDetailsCopied(true);
        toast.add({ title: "已复制附加元数据 JSON", type: "success", timeout: 2400 });
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setDetailsCopied(false), 1800);
      },
      () => {
        toast.add({ title: "复制失败，请手动选中复制", type: "error", timeout: 3000 });
      },
    );
  }

  const eventQuery = useQuery({
    ...auditEventQuery(source === "activity" ? "activity" : "core", eventId),
    enabled: valid,
  });

  return (
    <PageShell width="lg">
      <MobileHeaderBack back={globalBack} />
      {valid && (
        <MobileHeaderActions>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="刷新"
            title="刷新"
            disabled={eventQuery.isFetching}
            onClick={() => void eventQuery.refetch()}
          >
            <RefreshCw
              aria-hidden="true"
              className={cn(eventQuery.isFetching && "animate-spin")}
            />
          </Button>
        </MobileHeaderActions>
      )}
      {!valid ? (
        <div className="flex flex-col items-start gap-4">
          <div className="hidden md:flex">
            <BackLink back={globalBack} />
          </div>
          <ErrorNotice error={new Error("日志地址无效，请返回审计日志列表。")} />
        </div>
      ) : (
        <>
        {!eventQuery.data && (
          <div className="hidden md:flex">
            <BackLink back={globalBack} />
          </div>
        )}
        <QueryView query={eventQuery}>
          {({ data: event }) => {
            const failReason =
              event.outcome === "FAILURE"
                ? typeof event.details.reason === "string" && event.details.reason
                  ? event.details.reason
                  : typeof event.details.error_code === "string"
                    ? apiErrorMessage(
                        event.details.error_code,
                        null,
                        event.http_status ?? 500,
                      )
                    : "未记录详细原因"
                : null;
            const isHttp =
              event.source_type === "HTTP" ||
              Boolean(event.http_method || event.route || event.http_status !== null);
            const detailEntries = Object.entries(event.details);
            const avgDurationMs =
              event.is_aggregate && event.duration_ms !== null && event.event_count > 0
                ? event.duration_ms / event.event_count
                : null;

            return (
              <div className="flex flex-col gap-6">
                <PageHeader
                  back={{ ...back, global: true }}
                  eyebrow={
                    <span className="font-mono text-xs text-muted-foreground">
                      {event.source === "core" ? "核心审计" : "活动记录"} #{event.event_id}
                    </span>
                  }
                  title={auditActionLabel(event.action)}
                  badge={
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        tone={event.outcome === "SUCCESS" ? "success" : "danger"}
                      >
                        {event.outcome === "SUCCESS" ? "执行成功" : "失败 / 拦截"}
                      </StatusPill>
                      {event.is_aggregate && (
                        <Badge variant="secondary" className="tabular-nums font-normal">
                          同类合并 · {event.event_count.toLocaleString("zh-CN")} 次
                        </Badge>
                      )}
                    </div>
                  }
                  description={
                    event.is_aggregate
                      ? `发生时段：${dateTime(event.first_occurred_at)} ~ ${dateTime(event.last_occurred_at)}`
                      : `发生时间：${dateTime(event.occurred_at)}`
                  }
                  keepDescriptionOnMobile
                  hideActionsOnMobile
                  actions={
                    <PageRefreshButton
                      busy={eventQuery.isFetching}
                      onClick={() => void eventQuery.refetch()}
                    />
                  }
                />

                <DetailTwoColumn
                  main={
                    <>
                      {failReason && (
                        <Alert variant="destructive" className="rounded-xl px-4 py-3">
                          <AlertTitle>失败或拒绝原因</AlertTitle>
                          <AlertDescription>{failReason}</AlertDescription>
                        </Alert>
                      )}
                      <Card>
                        <CardHeader>
                          <CardTitle>{isHttp ? "请求与执行上下文" : "执行上下文"}</CardTitle>
                        </CardHeader>
                        <CardContent className="divide-y">
                          <MetaRow
                            label="执行者"
                            value={<AuditActor event={event} />}
                          />
                          <MetaRow
                            label="操作对象"
                            value={auditSubjectLabel(event.subject_type)}
                          />
                          {event.subject_id && (
                            <MetaRow
                              label="对象编号"
                              value={
                                event.subject_type?.toUpperCase() === "ORDER" ? (
                                  <Link
                                    global
                                    to={`/orders/${encodeURIComponent(event.subject_id)}`}
                                    className="font-mono underline underline-offset-4 hover:text-primary"
                                  >
                                    {event.subject_id}
                                  </Link>
                                ) : (
                                  event.subject_id
                                )
                              }
                              mono
                              copyValue={event.subject_id}
                            />
                          )}
                          {event.site_id && (
                            <MetaRow
                              label="关联网站"
                              value={<AuditSite event={event} record />}
                            />
                          )}
                          {(isHttp || event.source_address) && (
                            <MetaRow
                              label="来源 IP"
                              value={
                                event.source_address ??
                                auditContextUnavailable(event)
                              }
                              mono
                              copyValue={event.source_address}
                            />
                          )}
                          {(isHttp || event.user_agent) && (
                            <MetaRow
                              label="客户端"
                              value={auditClientLabel(event)}
                            />
                          )}
                          {(event.http_method || event.route) && (
                            <MetaRow
                              label="HTTP 路由"
                              value={`${event.http_method ?? ""} ${event.route ?? ""}`.trim()}
                              mono
                              multiline
                            />
                          )}
                          {event.http_status !== null && (
                            <MetaRow
                              label="HTTP 状态码"
                              value={`HTTP ${event.http_status}`}
                              mono
                            />
                          )}
                          {event.is_aggregate ? (
                            <>
                              <MetaRow
                                label="合并次数"
                                value={`${event.event_count.toLocaleString("zh-CN")} 次`}
                              />
                              <MetaRow
                                label="首次发生"
                                value={dateTime(event.first_occurred_at)}
                              />
                              <MetaRow
                                label="最后发生"
                                value={dateTime(event.last_occurred_at)}
                              />
                              {event.duration_ms !== null && (
                                <MetaRow
                                  label="累计耗时"
                                  value={auditDuration(event.duration_ms)}
                                />
                              )}
                              {avgDurationMs !== null && (
                                <MetaRow
                                  label="平均耗时"
                                  value={auditDuration(avgDurationMs)}
                                />
                              )}
                            </>
                          ) : (
                            event.duration_ms !== null && (
                              <MetaRow
                                label={isHttp ? "处理耗时" : "执行耗时"}
                                value={auditDuration(event.duration_ms)}
                              />
                            )
                          )}
                          {event.user_agent && (
                            <MetaRow
                              label="User-Agent"
                              value={event.user_agent}
                              mono
                              multiline
                              copyValue={event.user_agent}
                            />
                          )}
                        </CardContent>
                      </Card>

                      {event.changes.length > 0 && (
                        <Card>
                          <CardContent>
                            <AuditChanges
                              changes={event.changes}
                              category={event.category}
                            />
                          </CardContent>
                        </Card>
                      )}

                      {event.related_events.length > 0 && (
                        <Card>
                          <CardHeader>
                            <CardTitle>关联事件 ({event.related_events.length})</CardTitle>
                          </CardHeader>
                          <CardContent className="divide-y">
                            {event.related_events.map((rel) => (
                              <div
                                key={`${rel.source}:${rel.event_id}`}
                                className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-sm"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <Link
                                    global
                                    to={`/audit/${rel.source}/${encodeURIComponent(rel.event_id)}`}
                                    className="truncate font-medium underline underline-offset-4"
                                  >
                                    {auditActionLabel(rel.action)}
                                  </Link>
                                  <StatusPill
                                    tone={rel.outcome === "SUCCESS" ? "success" : "danger"}
                                    dot={false}
                                  >
                                    {rel.outcome === "SUCCESS" ? "成功" : "失败"}
                                  </StatusPill>
                                </div>
                                <span className="text-xs text-muted-foreground tabular-nums">
                                  {dateTime(rel.occurred_at)}
                                </span>
                              </div>
                            ))}
                          </CardContent>
                        </Card>
                      )}

                      {detailEntries.length > 0 && (() => {
                        const detailsJson = JSON.stringify(event.details, null, 2);
                        return (
                          <Card>
                            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                              <CardTitle>附加元数据</CardTitle>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                className="max-md:min-h-9 max-md:px-3"
                                onClick={() => copyDetailsJson(detailsJson)}
                              >
                                {detailsCopied ? (
                                  <Check data-icon="inline-start" className="text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <Copy data-icon="inline-start" />
                                )}
                                {detailsCopied ? "已复制" : "复制 JSON"}
                              </Button>
                            </CardHeader>
                            <CardContent>
                              <pre
                                tabIndex={0}
                                aria-label="附加元数据 JSON"
                                className="max-h-72 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs leading-relaxed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                              >
                                {detailsJson}
                              </pre>
                            </CardContent>
                          </Card>
                        );
                      })()}
                    </>
                  }
                  rail={
                    <Card size="sm">
                      <CardHeader>
                        <CardTitle>
                          {event.source === "core" ? "防篡改校验摘要" : "记录标识"}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="divide-y">
                        <MetaRow
                          label="日志编号"
                          value={event.event_id}
                          mono
                          copyValue={event.event_id}
                        />
                        {event.request_id && (
                          <MetaRow
                            label="请求编号"
                            value={event.request_id}
                            mono
                            copyValue={event.request_id}
                          />
                        )}
                        {(event.source === "core" || event.event_hash) && (
                          <MetaRow
                            label="事件哈希"
                            value={event.event_hash ?? "—"}
                            mono
                            copyValue={event.event_hash}
                          />
                        )}
                      </CardContent>
                    </Card>
                  }
                />
              </div>
            );
          }}
        </QueryView>
        </>
      )}
    </PageShell>
  );
}
