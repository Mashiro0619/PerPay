import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useSearchParams } from "react-router";
import { auditMetadataQuery } from "@/api/audit";
import { auditCaptureLabel } from "@/lib/audit";
import { dateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDetailBack } from "@/navigation";
import { MetaRow, PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { MobileHeaderActions } from "@/components/site-header";
import { AuditCaptureNotice, AuditRetention } from "@/components/audit-record";
import { QueryView } from "@/components/request-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function AuditStatus() {
  const metadata = useQuery(auditMetadataQuery());
  const [search] = useSearchParams();
  const requestedSnapshot = search.get("snapshot_at");
  const snapshot =
    requestedSnapshot && Number.isFinite(Date.parse(requestedSnapshot))
      ? requestedSnapshot
      : null;
  const back = useDetailBack("/audit", "返回审计日志");

  return (
    <PageShell width="sm">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新"
          title="刷新"
          disabled={metadata.isFetching}
          onClick={() => void metadata.refetch()}
        >
          <RefreshCw
            aria-hidden="true"
            className={cn(metadata.isFetching && "animate-spin")}
          />
        </Button>
      </MobileHeaderActions>
      <PageHeader
        back={{ ...back, global: true }}
        title="审计日志采集状态"
        description="核查异步审计缓冲区写入进度、保留周期策略与导出规范。"
        hideActionsOnMobile
        actions={
          <PageRefreshButton
            busy={metadata.isFetching}
            onClick={() => void metadata.refetch()}
          />
        }
      />

      <QueryView query={metadata}>
        {({ data }) => (
          <div className="flex flex-col gap-5">
            <AuditCaptureNotice capture={data.capture} compact />

            <Card>
              <CardHeader>
                <CardTitle>{auditCaptureLabel(data.capture)}</CardTitle>
              </CardHeader>
              <CardContent className="divide-y">
                <MetaRow
                  label="最近成功落盘"
                  value={
                    data.capture.last_flush_at
                      ? dateTime(data.capture.last_flush_at)
                      : "等待首次写入"
                  }
                />
                <MetaRow
                  label="内存待写入缓冲"
                  value={`${data.capture.buffered_events.toLocaleString("zh-CN")} 条`}
                />
                {snapshot && (
                  <MetaRow label="列表快照时间" value={dateTime(snapshot)} />
                )}
                {data.capture.last_error_code && (
                  <MetaRow
                    label="最近错误代码"
                    value={data.capture.last_error_code}
                    mono
                  />
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>保留期与导出说明</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2.5 text-sm leading-relaxed text-muted-foreground">
                <AuditRetention className="text-sm leading-relaxed" />
                <p className="text-pretty">
                  CSV 导出包含当前筛选下的全部匹配记录（单次最多 10,000 行，时间跨度最长 366 天）。
                </p>
              </CardContent>
            </Card>
          </div>
        )}
      </QueryView>
    </PageShell>
  );
}
