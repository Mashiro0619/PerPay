import { memo } from "react";
import { useQuery } from "@tanstack/react-query";
import { DetailLink } from "@/components/detail-navigation";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "cn";
import { auditEventQuery } from "@/api/audit";
import { CopyText } from "@/components/copy-text";
import { MetaRow, SectionBlock } from "@/components/detail-layout";
import { Disclosure } from "@/components/disclosure";
import { ErrorState } from "@/components/error-state";
import { RawJsonAction } from "@/components/raw-json-menu";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { durationLabel, money, preciseDateTime, shortId } from "@/lib/format";
import { auditFieldLabel } from "@/lib/audit-fields";
import {
  ACTOR_TYPE_LABEL,
  AUDIT_SOURCE_LABEL,
  auditActionLabel,
  auditCategoryLabel,
  auditSubjectTypeLabel,
} from "@/lib/audit-labels";
import { formatAuditClient } from "@/lib/session-device";
import {
  type AuditEventDetail,
  type AuditJsonValue,
  type AuditSource,
} from "../../../../src/shared/audit";

const TECH_DETAIL_KEY_RE =
  /(?:hash|fingerprint|sequence|token_id|request_id|nonce|signature|cursor|key_id|raw_page_id|raw_event_id|operation_id)$/i;

function formatAuditValue(v: AuditJsonValue | undefined, field: string) {
  if (v === undefined || v === null) return { text: "—", multiline: false };
  if (typeof v === "boolean") return { text: v ? "是" : "否", multiline: false };
  if (typeof v === "number") {
    if (field.endsWith("_cents")) return { text: money(v), multiline: false };
    if (field.endsWith("_seconds") && v >= 0) return { text: durationLabel(v), multiline: false };
    if ((field.endsWith("_milliseconds") || field.endsWith("_ms")) && v >= 0) {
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

function valueProps(field: string, label: string, value: AuditJsonValue | undefined) {
  const { text, multiline } = formatAuditValue(value, field);
  return { value: text, multiline, wrap: !multiline, mono: typeof value === "object" || label === field };
}

function diffLine(field: string, value: AuditJsonValue | undefined, side: "before" | "after") {
  const { text, multiline } = formatAuditValue(value, field);
  const before = side === "before";
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 px-3.5 py-2",
        before ? "bg-danger/15 text-muted-foreground" : "bg-success/15 text-foreground",
      )}
    >
      <span
        aria-label={before ? "变更前" : "变更后"}
        className={cn(
          "mt-0.5 shrink-0 text-[11px] font-semibold select-none",
          before ? "text-danger-foreground" : "text-success-foreground",
        )}
      >
        {before ? "−" : "+"}
      </span>
      <span className={cn("min-w-0 flex-1 wrap-anywhere", multiline && "whitespace-pre-wrap")}>
        {text}
      </span>
    </div>
  );
}

function nameText(value: AuditJsonValue | undefined) {
  return typeof value === "string" ? value.trim() : "";
}

const redactionBadge = <Badge variant="outline" className="h-5 text-[11px]">已脱敏</Badge>;

function describeChanges(ev: AuditEventDetail) {
  const created = /(?:^|[._])(?:created|initialized)$/.test(ev.action);
  const addedOnly = created && ev.changes.every((ch) =>
    ch.kind === "redacted_change" ? !ch.configured_before : ch.before == null,
  );
  const fieldKeys = new Map<string, string>();
  let name = nameText(ev.details?.account_name) || nameText(ev.details?.name);

  const rows = ev.changes.map((ch, index) => {
    const { field } = ch;
    const label = auditFieldLabel(field);
    const key = `${field}-${index}`;
    if (label !== field) fieldKeys.set(field, `${label}：${field}`);
    if (!name && field === "name" && ch.kind === "value") name = nameText(ch.after);

    const redacted = ch.kind === "redacted_change";
    const configured = ch.configured_after ? "已配置" : "未配置";
    if (addedOnly) {
      const props = redacted
        ? {
            value: (
              <span className="inline-flex items-center gap-1.5">
                {redactionBadge}
                <span>{configured}</span>
              </span>
            ),
          }
        : valueProps(field, label, ch.after);
      return (
        <MetaRow
          key={key}
          label={label}
          labelClassName={
            label === field ? "max-w-[48%] shrink font-mono text-[12px] wrap-anywhere" : undefined
          }
          {...props}
        />
      );
    }

    const heading = (
      <span
        title={field}
        className={cn(
          !redacted && "truncate",
          "text-xs text-foreground",
          label === field ? "font-mono" : "font-medium",
        )}
      >
        {label}
      </span>
    );
    if (redacted) {
      return (
        <div
          key={key}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3.5 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            {heading}
            {redactionBadge}
          </div>
          <span className="text-xs text-muted-foreground">
            {ch.configured_before ? "已配置" : "未配置"} →{" "}
            <span className="font-medium text-foreground">{configured}</span>
          </span>
        </div>
      );
    }
    return (
      <div key={key} className="overflow-hidden rounded-lg border bg-card">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3.5 py-1.5">
          {heading}
        </div>
        <div className="flex flex-col divide-y divide-border/60 font-mono text-xs">
          {(!created || ch.before != null) && diffLine(field, ch.before, "before")}
          {diffLine(field, ch.after, "after")}
        </div>
      </div>
    );
  });

  return {
    name,
    keys: [...fieldKeys.values()].join("\n"),
    content: (
      <div className={addedOnly ? "rounded-lg border bg-card px-4 py-3" : "flex flex-col gap-2.5"}>
        {rows}
      </div>
    ),
  };
}

function describeDetails(details: AuditEventDetail["details"]) {
  const readable = [];
  const technical = [];
  for (const [field, value] of Object.entries(details ?? {})) {
    const label = auditFieldLabel(field);
    if (TECH_DETAIL_KEY_RE.test(field)) {
      technical.push(
        <MetaRow
          key={field}
          label={label}
          labelClassName={label === field ? "max-w-[48%] shrink font-mono text-xs wrap-anywhere" : undefined}
          value={
            typeof value === "string" && value.length > 8
              ? <CopyText subtle value={value} label={label} truncate />
              : formatAuditValue(value, field).text
          }
          mono
        />,
      );
    } else {
      readable.push(
        <MetaRow
          key={field}
          label={label}
          labelClassName={label === field ? "max-w-[44%] shrink font-mono text-[12px] break-all" : undefined}
          {...valueProps(field, label, value)}
        />,
      );
    }
  }
  return { readable, technical };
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

function auditIdentity(label: string | null, id: string | null, idLabel: string, to?: string | null) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
      <span>{label}</span>
      {id && (
        <>
          <span aria-hidden="true" className="text-muted-foreground">·</span>
          <CopyText subtle value={id} label={idLabel} truncate />
        </>
      )}
      {to && (
        <DetailLink
          to={to}
          aria-label={`查看${label}`}
          className="inline-flex items-center text-muted-foreground hover:text-foreground"
        >
          <ChevronRightIcon className="size-3.5" aria-hidden="true" />
        </DetailLink>
      )}
    </span>
  );
}

export const AuditDetailView = memo(function AuditDetailView({
  source,
  eventId,
  mode = "page",
}: {
  source: AuditSource;
  eventId: string;
  mode?: "page" | "sheet";
}) {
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
  const changes = describeChanges(ev);
  const fallbackName = changes.name || (ev.subject_id ? shortId(ev.subject_id) : null);
  const subjectSummary = isSiteSubject ? ev.site_name ?? fallbackName : fallbackName;
  const targetText = subjectTypeLabel && subjectSummary
    ? `${subjectTypeLabel} · ${subjectSummary}`
    : subjectTypeLabel;
  const clientLabel = formatAuditClient(ev.user_agent);
  const hasRawUserAgent = Boolean(ev.user_agent && clientLabel && ev.user_agent !== clientLabel);
  const { readable, technical } = describeDetails(ev.details);
  const hasIntegrityInfo = Boolean(
    hasRawAction ||
      changes.keys ||
      ev.request_id ||
      ev.context_fingerprint ||
      hasRawUserAgent ||
      technical.length,
  );
  const subjectHref = subjectEntityPath(ev.subject_type, ev.subject_id);
  const sourceBadgeLabel = AUDIT_SOURCE_LABEL[ev.source_type] ?? (ev.source === "core" ? "核心审计" : null);
  const eventTime =
    ev.is_aggregate && ev.first_occurred_at !== ev.last_occurred_at
      ? `${preciseDateTime(ev.first_occurred_at)} – ${preciseDateTime(ev.last_occurred_at)}`
      : mode === "page" ? preciseDateTime(ev.occurred_at) : null;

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
              {auditCategoryLabel(ev.category)}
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
          <RawJsonAction key={`${source}:${eventId}`} size="icon-xs" title="审计事件原始数据" value={ev} />
        </div>
        {mode === "page" && (
          <h1 className="text-xl leading-snug font-semibold tracking-tight text-foreground md:text-2xl">
            {actionLabel}
          </h1>
        )}
        {headerSummary}
        {(eventTime || ev.duration_ms !== null) && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            {eventTime && <span>{eventTime}</span>}
            {ev.duration_ms !== null && (
              <span>
                {ev.is_aggregate ? "累计耗时" : "耗时"} {ev.duration_ms} ms
              </span>
            )}
          </p>
        )}
      </div>

      {ev.changes.length > 0 && (
        <SectionBlock
          title={<span className="tabular-nums">字段变更（{ev.changes.length}）</span>}
        >
          {changes.content}
        </SectionBlock>
      )}

      <SectionBlock title="操作详情">
        <div className="rounded-lg border bg-card px-4 py-3">
          <MetaRow label="操作主体" value={auditIdentity(actorLabel, ev.actor_id, "操作者标识")} />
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
              value={auditIdentity(subjectTypeLabel, ev.subject_id, "对象 ID", subjectHref)}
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

      {readable.length > 0 && (
        <SectionBlock title="附加属性">
          <div className="rounded-lg border bg-card px-4 py-3">
            {readable}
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
                return (
                  <DetailLink
                    key={`${rel.source}-${rel.event_id}`}
                    to={`/audit/${rel.source}/${encodeURIComponent(rel.event_id)}`}
                    className="flex items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors hover:bg-muted/45"
                  >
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
            {changes.keys && <MetaRow label="变更字段键" value={changes.keys} mono multiline />}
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
            {technical}
          </div>
        </Disclosure>
      )}
    </div>
  );
});
