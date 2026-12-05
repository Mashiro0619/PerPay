import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api, csvResult } from "@/api/client";
import type { AuditFilters } from "../../../src/shared/audit";
import {
  beijingDate,
  createdDatePreset,
  createdDateRange,
} from "../../../src/shared/created-dates";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ListActionsMenu } from "@/components/list-actions-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

export function useAuditExport(filters: AuditFilters) {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const scope = JSON.stringify(filters);
  useEffect(() => {
    setError(null);
    setPending(false);
    setGenerated(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [scope]);

  async function download(override?: { from: string; to: string }) {
    if (active.current) return;
    setGenerated(false);
    setError(null);
    const createdFrom = override?.from ?? filters.created_from;
    const createdTo = override?.to ?? filters.created_to;
    if (!createdFrom && !createdTo && !override) {
      // Prompt for a date range inline instead of throwing a dead-end error (especially on mobile).
      setPickerOpen(true);
      return;
    }
    try {
      const range = createdDateRange(createdFrom, createdTo);
      if (!range) throw new Error("请先选择发生日期范围，再导出全部匹配日志。");
      if (range.days > 366) throw new Error("导出日期跨度最多 366 天，请缩小范围。");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason
          : new Error("请检查发生日期范围。", { cause: reason }),
      );
      return;
    }
    const operation = new AbortController();
    active.current = operation;
    setPending(true);
    try {
      const blob = await csvResult(
        api.exportAuditEvents({
          signal: operation.signal,
          parseAs: "text",
          headers: { Origin: window.location.origin },
          body: { ...filters, created_from: createdFrom!, created_to: createdTo! },
        }),
      );
      if (active.current !== operation || operation.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `audit-${createdFrom}-${createdTo}.csv`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setGenerated(true);
      setPickerOpen(false);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      if (active.current === operation && !operation.signal.aborted) {
        setError(
          reason instanceof Error
            ? reason
            : new Error("导出失败，请重试。", { cause: reason }),
        );
      }
    } finally {
      if (active.current === operation) {
        active.current = null;
        setPending(false);
      }
    }
  }
  return { pending, generated, error, download, pickerOpen, setPickerOpen };
}
type ExportState = ReturnType<typeof useAuditExport>;

export function AuditExportDateDialog({ state }: { state: ExportState }) {
  const today = beijingDate();
  const defaultRange = createdDatePreset(7);
  const [from, setFrom] = useState(defaultRange.from);
  const [to, setTo] = useState(defaultRange.to);

  const presets = [
    { label: "今天", apply: () => createdDatePreset(1) },
    { label: "近 7 天", apply: () => createdDatePreset(7) },
    { label: "近 30 天", apply: () => createdDatePreset(30) },
  ];

  return (
    <Dialog open={state.pickerOpen} onOpenChange={state.setPickerOpen}>
      <DialogContent kind="compact">
        <DialogHeader>
          <DialogTitle>导出审计日志 CSV</DialogTitle>
          <DialogDescription>
            单次最多导出 10,000 行，日期跨度不超过 366 天（北京时间）。
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="gap-3">
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => {
              const r = p.apply();
              const active = from === r.from && to === r.to;
              return (
                <Button
                  key={p.label}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  className="min-h-9 rounded-full px-3 text-xs"
                  onClick={() => {
                    setFrom(r.from);
                    setTo(r.to);
                  }}
                >
                  {p.label}
                </Button>
              );
            })}
          </div>
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
            <Input
              type="date"
              max={today}
              aria-label="导出开始日期"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="h-10 text-base tabular-nums"
            />
            <span className="text-xs text-muted-foreground">~</span>
            <Input
              type="date"
              max={today}
              min={from || undefined}
              aria-label="导出结束日期"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-10 text-base tabular-nums"
            />
          </div>
          {state.error && (
            <p className="text-xs text-destructive">{state.error.message}</p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={state.pending}
            onClick={() => state.setPickerOpen(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={state.pending || !from || !to}
            onClick={() => void state.download({ from, to })}
          >
            {state.pending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Download data-icon="inline-start" />
            )}
            开始导出
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AuditExportButton({ state }: { state: ExportState }) {
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={state.pending}
        onClick={() => {
          void state.download();
        }}
      >
        {state.pending ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <Download data-icon="inline-start" />
        )}
        导出 CSV
      </Button>
      <AuditExportDateDialog state={state} />
    </>
  );
}

export function AuditActions({
  state,
  refresh,
  refreshing,
}: {
  state: ExportState;
  refresh: () => void;
  refreshing: boolean;
}) {
  return (
    <ListActionsMenu label="更多审计日志操作">
      {() => (
        <>
          <DropdownMenuItem
            disabled={state.pending}
            onClick={() => {
              void state.download();
            }}
          >
            {state.pending ? <Spinner /> : <Download />}导出 CSV
          </DropdownMenuItem>
          <DropdownMenuItem disabled={refreshing} onClick={refresh}>
            <RefreshCw />刷新日志
          </DropdownMenuItem>
        </>
      )}
    </ListActionsMenu>
  );
}
