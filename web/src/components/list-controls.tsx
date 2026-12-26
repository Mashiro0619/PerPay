import { useMemo, useState, type ReactNode } from "react";
import { DownloadIcon, SlidersHorizontalIcon } from "lucide-react";
import { cn } from "cn";
import { Spinner } from "@/components/ui/spinner";
import { TOOLBAR_CONTROL_CLS } from "@/components/page-toolbar";
import { ToolbarDateRange } from "@/components/toolbar-date-range";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/context/workspace";
import { triggerBlobDownload } from "@/lib/download";
import { apiSiteQueryParam, parseMultiSiteParam } from "@/lib/site-filter";
import { createdDatePreset } from "../../../src/shared/created-dates";

export function parseParam<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  fallback: T,
): T {
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

/** Normalize half-bound date ranges so single-sided URL params never hit backend 422. */
export function normalizeDateRange(
  from: string | null | undefined,
  to: string | null | undefined,
): { from: string | undefined; to: string | undefined } {
  return { from: from ?? to ?? undefined, to: to ?? from ?? undefined };
}

export function toggleSortParams<T extends string>(
  key: string,
  allowed: readonly T[],
  sortBy: T,
  sortOrder: "asc" | "desc",
  orderParam: "dir" | "order" = "dir",
): Record<string, string> | null {
  if (!(allowed as readonly string[]).includes(key)) return null;
  return sortBy === key
    ? { [orderParam]: sortOrder === "desc" ? "asc" : "desc" }
    : { sort: key, [orderParam]: "desc" };
}

export function withSelectedOptions(
  base: ReadonlyArray<{ value: string; label: string }>,
  selected: readonly string[],
  formatMissing: (value: string) => string = (value) => value,
): Array<{ value: string; label: string }> {
  const opts = [...base];
  const seen = new Set(opts.map((o) => o.value));
  for (const id of selected) {
    if (!seen.has(id)) {
      seen.add(id);
      opts.push({ value: id, label: formatMissing(id) });
    }
  }
  return opts;
}

export function buildAccountOptions(
  accounts: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): Array<{ value: string; label: string }> {
  return [
    { value: "ALL", label: "全部账号" },
    ...accounts.map((a) => ({ value: a.id, label: a.name })),
  ];
}

export function useSiteFilter(searchParams: URLSearchParams) {
  const { siteId, sites, siteName } = useWorkspace();
  const raw = !siteId ? searchParams.get("site") : null;
  const values = useMemo(() => parseMultiSiteParam(raw), [raw]);
  const queryParam = apiSiteQueryParam(values);
  const options = useMemo(
    () =>
      withSelectedOptions(
        sites.map((s) => ({ value: s.client_id, label: s.configuration.name })),
        values,
        siteName,
      ),
    [sites, values, siteName],
  );
  return { values, queryParam, options };
}

export function ToolbarFilterPopover({
  label = "更多筛选",
  icon,
  badge,
  badgeClassName = "min-w-4.5 px-1",
  open,
  onOpenChange,
  contentClassName = "w-72 p-3.5",
  children,
}: {
  label?: string;
  icon?: ReactNode;
  badge?: string | number | null;
  badgeClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  contentClassName?: string;
  children: ReactNode;
}) {
  const hasBadge = badge != null;

  return (
    <Popover
      {...(open !== undefined ? { open } : {})}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className={cn(
              TOOLBAR_CONTROL_CLS,
              "gap-1.5 border-dashed bg-background px-2.5 text-xs font-normal",
              hasBadge && "border-solid border-foreground/40 bg-accent/50",
            )}
          />
        }
      >
        {icon ?? (
          <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        )}
        <span>{label}</span>
        {hasBadge && (
          <Badge
            variant="secondary"
            className={cn("h-4.5 rounded-sm font-mono text-[11px] tabular-nums", badgeClassName)}
          >
            {badge}
          </Badge>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className={contentClassName}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

function daysBetweenInclusive(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor(Math.abs(b - a) / 86_400_000) + 1;
}

export function useCsvExport() {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState(() => createdDatePreset(30));

  function show(from?: string, to?: string) {
    setRange(from ? { from, to: to ?? from } : createdDatePreset(30));
    setOpen(true);
  }

  return { show, open, setOpen, range, setRange };
}

export function CsvExportDialog({
  dialog: { open, setOpen, range, setRange },
  keepLabel = false,
  title,
  description,
  dateLabel = "日期范围（北京时间）",
  note,
  filenamePrefix,
  successMessage,
  disabled = false,
  onExport,
}: {
  dialog: ReturnType<typeof useCsvExport>;
  keepLabel?: boolean;
  title: string;
  description: string;
  dateLabel?: string;
  note?: ReactNode;
  filenamePrefix: "orders" | "audit";
  successMessage: string;
  disabled?: boolean;
  onExport: (range: { from: string; to: string }) => Promise<Blob>;
}) {
  const [exporting, setExporting] = useState(false);
  const exportDays = daysBetweenInclusive(range.from, range.to);
  const tooLong = exportDays > 366;

  const handleExport = async () => {
    if (tooLong) {
      toast.add({ title: "单次导出最多支持 366 天", type: "warning" });
      return;
    }
    setExporting(true);
    try {
      const blob = await onExport(range);
      triggerBlobDownload(blob, `${filenamePrefix}_${range.from}_${range.to}.csv`);
      toast.add({ title: successMessage, type: "success" });
      setOpen(false);
    } catch (err) {
      toast.add({
        title: "导出失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  const download = (
    <>
      {keepLabel && exporting ? (
        <Spinner data-icon="inline-start" aria-hidden="true" />
      ) : (
        <DownloadIcon data-icon="inline-start" aria-hidden="true" />
      )}
      下载 CSV
    </>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !exporting && setOpen(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel>{dateLabel}</FieldLabel>
          <ToolbarDateRange
            from={range.from}
            to={range.to}
            allowClear={false}
            className="w-full"
            onChange={(f, t) => {
              if (f && t) setRange({ from: f, to: t });
            }}
          />
          {tooLong && (
            <FieldDescription className="text-destructive">
              已选 {exportDays} 天，请缩短至 366 天以内。
            </FieldDescription>
          )}
          {note && <FieldDescription>{note}</FieldDescription>}
        </Field>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={exporting}
            onClick={() => setOpen(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={exporting || tooLong || disabled}
            onClick={() => void handleExport()}
          >
            {keepLabel ? download : <ButtonBusyContent pending={exporting}>{download}</ButtonBusyContent>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
