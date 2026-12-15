import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DetailLink } from "@/components/detail-navigation";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import { auditEventQuery } from "@/api/audit";
import { CopyText } from "@/components/copy-text";
import { MetaRow, SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { JsonDialog } from "@/components/json-dialog";
import { RawJsonMenu } from "@/components/raw-json-menu";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { durationLabel, money, preciseDateTime, shortId } from "@/lib/format";
import {
  ACTOR_TYPE_LABEL,
  AUDIT_SOURCE_LABEL,
  auditActionLabel,
  auditFieldLabel,
  auditSubjectTypeLabel,
} from "@/lib/labels";
import { formatAuditClient } from "@/lib/session-device";
import {
  AUDIT_CATEGORY_LABELS,
  type AuditJsonValue,
  type AuditSource,
} from "../../../../src/shared/audit";

const TECH_DETAIL_KEY_RE =
  /(?:hash|fingerprint|sequence|token_id|request_id|nonce|signature|cursor|key_id|raw_page_id|raw_event_id|operation_id)$/i;

function formatAuditValue(v: AuditJsonValue | undefined, field?: string): {
  text: string;
  multiline: boolean;
} {
  if (v === undefined || v === null) return { text: "—", multiline: false };
  if (typeof v === "boolean") return { text: v ? "是" : "否", multiline: false };
  if (typeof v === "number") {
    const leaf = field?.split(".").at(-1) ?? "";
    if (leaf.endsWith("_cents")) return { text: money(v), multiline: false };
    if (leaf.endsWith("_seconds") && v >= 0) return { text: durationLabel(v), multiline: false };
    if ((leaf.endsWith("_milliseconds") || leaf.endsWith("_ms")) && v >= 0) {
      return { text: `${v} ms`, multiline: false };
    }
    return { text: String(v), multiline: false };
  }
  if (typeof v === "string") {
    return { text: v, multiline: v.includes("\n") || v.length > 72 };
  }
  try {
    const pretty = JSON.stringify(v, null, 2);
    return { text: pretty, multiline: pretty.includes("\n") };
  } catch {
    return { text: String(v), multiline: false };
  }
}

function subjectEntityPath(subjectType: string | null, subjectId: string | null): string | null {
  if (!subjectType || !subjectId) return null;
  const id = encodeURIComponent(subjectId);
  switch (subjectType) {
    case "order":
      return `/orders/${id}`;
    case "ledger_entry":
      return `/ledger/${id}`;
    case "ledger_conflict":
      return `/reconciliation/conflicts/${id}`;
    case "financial_exception":
      return `/reconciliation/exceptions/${id}`;
    case "payment_match":
      return `/reconciliation/matches/${id}`;
    case "webhook_delivery":
      return `/notifications/${id}`;
    case "website":
    case "site":
      return `/sites/${id}/settings`;
    case "alipay_account":
      return `/accounts/${id}`;
    default:
      return null;
  }
}

export function AuditDetailView({
  source,
  eventId,
  mode = "page",
}: {
  source: AuditSource;
  eventId: string;
  mode?: "page" | "sheet";
}) {
  const [jsonOpen, setJsonOpen] = useState(false);
  const query = useQuery(auditEventQuery(source, eventId));

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }
  if (query.error || !query.data?.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }

  const ev = query.data.data;
  const actionLabel = auditActionLabel(ev.action);
  const hasRawAction = actionLabel !== ev.action;
  const actorLabel = ACTOR_TYPE_LABEL[ev.actor_type] ?? ev.actor_type;
  const subjectTypeLabel = ev.subject_type ? auditSubjectTypeLabel(ev.subject_type) : null;
  const isSiteSubject = ev.subject_type === "site" || ev.subject_type === "website";
  const changedName = ev.changes.find(
    (ch) =>
      ch.kind === "value" &&
      ch.field === "name" &&
      typeof ch.after === "string" &&
      ch.after.trim().length > 0,
  );
  const detailAccountName =
    typeof ev.details?.account_name === "string" ? ev.details.account_name.trim() : "";
  const detailName = typeof ev.details?.name === "string" ? ev.details.name.trim() : "";
  const changedAfterName =
    changedName && typeof changedName.after === "string" ? changedName.after.trim() : "";
  const detailTargetName = detailAccountName || detailName || changedAfterName || null;
  const subjectSummary = isSiteSubject
    ? (ev.site_name ?? detailTargetName ?? (ev.subject_id ? shortId(ev.subject_id) : null))
    : (detailTargetName ?? (ev.subject_id ? shortId(ev.subject_id) : null));
  const targetText = subjectTypeLabel
    ? subjectSummary
      ? `${subjectTypeLabel} · ${subjectSummary}`
      : subjectTypeLabel
    : null;
  const isCreateAction = /(?:^|[._])(?:created|initialized)$/.test(ev.action);
  const isAddedOnly =
    isCreateAction &&
    ev.changes.length > 0 &&
    ev.changes.every((ch) =>
      ch.kind === "redacted_change"
        ? !ch.configured_before
        : ch.before === undefined || ch.before === null,
    );
  const internalChangeFields = ev.changes
    .map((ch) => ({ field: ch.field, label: auditFieldLabel(ch.field) }))
    .filter(
      (item, idx, arr) =>
        item.label !== item.field && arr.findIndex((other) => other.field === item.field) === idx,
    );
  const clientLabel = formatAuditClient(ev.user_agent);
  const hasRawUserAgent = Boolean(ev.user_agent && clientLabel && ev.user_agent !== clientLabel);
  const allDetails = Object.entries(ev.details ?? {});
  const readableDetails = allDetails.filter(([k]) => !TECH_DETAIL_KEY_RE.test(k));
  const techDetails = allDetails.filter(([k]) => TECH_DETAIL_KEY_RE.test(k));
  const hasIntegrityInfo = Boolean(
    hasRawAction ||
      internalChangeFields.length > 0 ||
      ev.request_id ||
      ev.context_fingerprint ||
      hasRawUserAgent ||
      techDetails.length > 0,
  );
  const subjectHref = subjectEntityPath(ev.subject_type, ev.subject_id);
  const sourceBadgeLabel = AUDIT_SOURCE_LABEL[ev.source_type] ?? (ev.source === "core" ? "核心审计" : null);
  const aggregateWindow =
    ev.is_aggregate && ev.first_occurred_at !== ev.last_occurred_at
      ? `${preciseDateTime(ev.first_occurred_at)} – ${preciseDateTime(ev.last_occurred_at)}`
      : null;

  const headerSummary = (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <span className="font-medium text-foreground/85">{actorLabel}</span>
      {ev.site_id && !isSiteSubject && (
        <>
          <span aria-hidden="true">·</span>
          <DetailLink
            to={`/sites/${encodeURIComponent(ev.site_id)}`}
            className="max-w-full truncate text-foreground/85 underline-offset-4 hover:underline"
          >
            {ev.site_name ?? shortId(ev.site_id)}
          </DetailLink>
        </>
      )}
      {targetText && (
        <>
          <span aria-hidden="true">·</span>
          {subjectHref ? (
            <DetailLink
              to={subjectHref}
              className="max-w-full truncate text-foreground/85 underline-offset-4 hover:underline"
            >
              {targetText}
            </DetailLink>
          ) : (
            <span className="max-w-full truncate text-foreground/85">{targetText}</span>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-2 border-b border-border/75 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              label={ev.outcome === "SUCCESS" ? "成功" : "失败"}
              tone={ev.outcome === "SUCCESS" ? "success" : "danger"}
              size="xs"
            />
            <span className="text-xs text-muted-foreground">
              {AUDIT_CATEGORY_LABELS[ev.category] ?? ev.category}
            </span>
            {sourceBadgeLabel && (
              <Badge variant="secondary" className="h-5 text-[10.5px]">
                {sourceBadgeLabel}
              </Badge>
            )}
            {ev.is_aggregate && (
              <Badge variant="secondary" className="h-5 font-mono text-[10.5px] tabular-nums">
                合并 {ev.event_count} 条
              </Badge>
            )}
          </div>
          <RawJsonMenu size="icon-xs" onInspectJson={() => setJsonOpen(true)} />
        </div>
        {mode === "page" ? (
          <>
            <h1 className="text-xl leading-snug font-semibold tracking-tight text-foreground md:text-2xl">
              {actionLabel}
            </h1>
            {headerSummary}
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
              <span>{aggregateWindow ?? preciseDateTime(ev.occurred_at)}</span>
              {ev.duration_ms !== null && (
                <span>
                  {ev.is_aggregate ? "累计耗时" : "耗时"} {ev.duration_ms} ms
                </span>
              )}
            </p>
          </>
        ) : (
          <>
            {headerSummary}
            {(aggregateWindow || ev.duration_ms !== null) && (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                {aggregateWindow && <span>{aggregateWindow}</span>}
                {ev.duration_ms !== null && (
                  <span>
                    {ev.is_aggregate ? "累计耗时" : "耗时"} {ev.duration_ms} ms
                  </span>
                )}
              </p>
            )}
          </>
        )}
      </div>

      {ev.changes.length > 0 && (
        <SectionBlock
          title={<span className="tabular-nums">字段变更（{ev.changes.length}）</span>}
        >
          {isAddedOnly ? (
            <div className="rounded-lg border bg-card px-4 py-3">
              {ev.changes.map((ch, idx) => {
                const fieldLabel = auditFieldLabel(ch.field);
                if (ch.kind === "redacted_change") {
                  return (
                    <MetaRow
                      key={`${ch.field}-${idx}`}
                      label={fieldLabel}
                      labelClassName={
                        fieldLabel === ch.field
                          ? "max-w-[48%] shrink font-mono text-[12px] wrap-anywhere"
                          : undefined
                      }
                      value={
                        <span className="inline-flex items-center gap-1.5">
                          <Badge variant="outline" className="h-5 text-[11px]">
                            已脱敏
                          </Badge>
                          <span>{ch.configured_after ? "已配置" : "未配置"}</span>
                        </span>
                      }
                    />
                  );
                }
                const after = formatAuditValue(ch.after, ch.field);
                return (
                  <MetaRow
                    key={`${ch.field}-${idx}`}
                    label={fieldLabel}
                    labelClassName={
                      fieldLabel === ch.field
                        ? "max-w-[48%] shrink font-mono text-[12px] wrap-anywhere"
                        : undefined
                    }
                    value={after.text}
                    mono={typeof ch.after === "object" || fieldLabel === ch.field}
                    wrap={!after.multiline}
                    multiline={after.multiline}
                  />
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {ev.changes.map((ch, idx) => {
                const fieldLabel = auditFieldLabel(ch.field);
                if (ch.kind === "redacted_change") {
                  return (
                    <div
                      key={`${ch.field}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          title={ch.field}
                          className={cn(
                            "text-xs text-foreground",
                            fieldLabel === ch.field ? "font-mono" : "font-medium",
                          )}
                        >
                          {fieldLabel}
                        </span>
                        <Badge variant="outline" className="h-5 text-[11px]">
                          已脱敏
                        </Badge>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {ch.configured_before ? "已配置" : "未配置"} →{" "}
                        <span className="font-medium text-foreground">
                          {ch.configured_after ? "已配置" : "未配置"}
                        </span>
                      </span>
                    </div>
                  );
                }
                const showBefore = !(isCreateAction && (ch.before === undefined || ch.before === null));
                const before = formatAuditValue(ch.before, ch.field);
                const after = formatAuditValue(ch.after, ch.field);
                return (
                  <div
                    key={`${ch.field}-${idx}`}
                    className="overflow-hidden rounded-lg border bg-card"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3.5 py-1.5">
                      <span
                        title={ch.field}
                        className={cn(
                          "truncate text-xs text-foreground",
                          fieldLabel === ch.field ? "font-mono" : "font-medium",
                        )}
                      >
                        {fieldLabel}
                      </span>
                    </div>
                    <div className="flex flex-col divide-y divide-border/60 font-mono text-xs">
                      {showBefore && (
                        <div className="flex items-start gap-2.5 bg-danger/15 px-3.5 py-2 text-muted-foreground">
                          <span
                            aria-label="变更前"
                            className="mt-0.5 shrink-0 text-[11px] font-semibold text-danger-foreground select-none"
                          >
                            −
                          </span>
                          <span
                            className={cn(
                              "min-w-0 flex-1 wrap-anywhere",
                              before.multiline && "whitespace-pre-wrap",
                            )}
                          >
                            {before.text}
                          </span>
                        </div>
                      )}
                      <div className="flex items-start gap-2.5 bg-success/15 px-3.5 py-2 text-foreground">
                        <span
                          aria-label="变更后"
                          className="mt-0.5 shrink-0 text-[11px] font-semibold text-success-foreground select-none"
                        >
                          +
                        </span>
                        <span
                          className={cn(
                            "min-w-0 flex-1 wrap-anywhere",
                            after.multiline && "whitespace-pre-wrap",
                          )}
                        >
                          {after.text}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionBlock>
      )}

      <SectionBlock title="操作详情">
        <div className="rounded-lg border bg-card px-4 py-3">
          <MetaRow
            label="操作主体"
            value={
              <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                <span>{ACTOR_TYPE_LABEL[ev.actor_type] ?? ev.actor_type}</span>
                {ev.actor_id && (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground">
                      ·
                    </span>
                    <CopyText subtle value={ev.actor_id} label="操作者标识" truncate />
                  </>
                )}
              </span>
            }
          />
          {ev.site_id && (
            <MetaRow
              label="所属网站"
              value={
                <DetailLink
                  to={`/sites/${encodeURIComponent(ev.site_id)}`}
                  className="text-foreground underline-offset-4 hover:underline"
                >
                  {ev.site_name ?? shortId(ev.site_id)}
                </DetailLink>
              }
            />
          )}
          {ev.subject_type && (
            <MetaRow
              label="目标对象"
              value={
                <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                  <span>{auditSubjectTypeLabel(ev.subject_type)}</span>
                  {ev.subject_id && (
                    <>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ·
                      </span>
                      <CopyText subtle value={ev.subject_id} label="对象 ID" truncate />
                    </>
                  )}
                  {subjectHref && (
                    <DetailLink
                      to={subjectHref}
                      aria-label={`查看${auditSubjectTypeLabel(ev.subject_type)}`}
                      className="inline-flex items-center text-muted-foreground hover:text-foreground"
                    >
                      <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                    </DetailLink>
                  )}
                </span>
              }
            />
          )}
          {ev.http_method && ev.route && (
            <MetaRow
              label="HTTP 请求"
              value={`${ev.http_method} ${ev.route}${ev.http_status ? ` (${ev.http_status})` : ""}`}
              mono
              wrap
            />
          )}
          {ev.source_address && (
            <MetaRow
              label="来源地址"
              value={<CopyText subtle value={ev.source_address} label="来源 IP" />}
            />
          )}
          {clientLabel && <MetaRow label="客户端" value={clientLabel} wrap />}
          {ev.is_aggregate && (
            <MetaRow
              label="发生时段"
              value={`${preciseDateTime(ev.first_occurred_at)} 至 ${preciseDateTime(ev.last_occurred_at)}`}
              tabular
              wrap
            />
          )}
        </div>
      </SectionBlock>

      {readableDetails.length > 0 && (
        <SectionBlock title="附加属性">
          <div className="rounded-lg border bg-card px-4 py-3">
            {readableDetails.map(([k, v]) => {
              const label = auditFieldLabel(k);
              const formatted = formatAuditValue(v, k);
              return (
                <MetaRow
                  key={k}
                  label={label}
                  labelClassName={
                    label === k ? "max-w-[44%] shrink font-mono text-[12px] break-all" : undefined
                  }
                  value={formatted.text}
                  mono={typeof v === "object" || label === k}
                  wrap={!formatted.multiline}
                  multiline={formatted.multiline}
                />
              );
            })}
          </div>
        </SectionBlock>
      )}

      {(ev.related_events.length > 0 || ev.related_activity_available === false) && (
        <SectionBlock
          title={
            <span className="tabular-nums">
              关联事件{ev.related_events.length > 0 ? `（${ev.related_events.length}）` : ""}
            </span>
          }
          description={
            ev.related_activity_available === false
              ? "同一请求的部分记录可能已过期或未被采集。"
              : undefined
          }
        >
          {ev.related_events.length > 0 && (
            <div className="divide-y divide-border/70 overflow-hidden rounded-lg border bg-card">
              {ev.related_events.map((rel) => {
                const relLabel = auditActionLabel(rel.action);
                const rowContent = (
                  <>
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          rel.outcome === "SUCCESS"
                            ? "bg-success-foreground"
                            : "bg-danger-foreground",
                        )}
                      />
                      <span className="sr-only">
                        {rel.outcome === "SUCCESS" ? "成功" : "失败"}
                      </span>
                      <span
                        title={rel.action}
                        className={cn(
                          "min-w-0 truncate text-xs font-medium text-foreground",
                          relLabel === rel.action && "font-mono",
                        )}
                      >
                        {relLabel}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {preciseDateTime(rel.occurred_at)}
                    </span>
                  </>
                );
                return (
                  <DetailLink
                    key={`${rel.source}-${rel.event_id}`}
                    to={`/audit/${rel.source}/${encodeURIComponent(rel.event_id)}`}
                    className="flex items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-muted/45"
                  >
                    {rowContent}
                  </DetailLink>
                );
              })}
            </div>
          )}
        </SectionBlock>
      )}

      {hasIntegrityInfo && (
        <Disclosure label="校验与技术标识">
          <div className="rounded-lg border border-border/75 bg-muted/20 px-4 py-2.5">
            {hasRawAction && <MetaRow label="动作标识" value={ev.action} mono wrap />}
            {internalChangeFields.length > 0 && (
              <MetaRow
                label="变更字段键"
                value={internalChangeFields
                  .map((item) => `${item.label}：${item.field}`)
                  .join("\n")}
                mono
                multiline
              />
            )}
            {hasRawUserAgent && ev.user_agent && (
              <MetaRow
                label="User-Agent"
                value={ev.user_agent}
                mono
                wrap
              />
            )}
            {ev.request_id && (
              <MetaRow
                label="请求号"
                value={<CopyText subtle value={ev.request_id} label="请求号" truncate />}
              />
            )}
            {ev.context_fingerprint && (
              <MetaRow
                label="上下文指纹"
                value={
                  <CopyText subtle value={ev.context_fingerprint} label="上下文指纹" truncate />
                }
              />
            )}
            {techDetails.map(([k, v]) => {
              const str = typeof v === "string" ? v : formatAuditValue(v, k).text;
              const label = auditFieldLabel(k);
              return (
                <MetaRow
                  key={k}
                  label={label}
                  labelClassName={
                    label === k ? "max-w-[48%] shrink font-mono text-xs wrap-anywhere" : undefined
                  }
                  value={
                    typeof v === "string" && v.length > 8 ? (
                      <CopyText subtle value={v} label={label} truncate />
                    ) : (
                      str
                    )
                  }
                  mono
                />
              );
            })}
          </div>
        </Disclosure>
      )}

      <JsonDialog open={jsonOpen} onOpenChange={setJsonOpen} title="审计事件原始数据" value={ev} />
    </div>
  );
}
