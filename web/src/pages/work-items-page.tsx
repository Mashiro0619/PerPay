import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  EyeIcon,
  EyeOffIcon,
  InboxIcon,
  MoreHorizontalIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { cn } from "cn";
import {
  refreshOperationalData,
  type AdminWorkItem,
  type AdminWorkItemTypeFilter,
} from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorPaginationBar } from "@/components/data-table";
import { DetailLinks, useDetailSelection, useRelatedDetails } from "@/components/detail-navigation";
import { DetailSheet } from "@/components/detail-sheet";
import { ErrorState } from "@/components/error-state";
import { MultiFacetedFilter } from "@/components/faceted-filter";
import { PageShell } from "@/components/page-header";
import {
  PageToolbar,
  TOOLBAR_CONTROL_CLS,
  ToolbarResetButton,
  ToolbarSearch,
  ToolbarSelect,
} from "@/components/page-toolbar";
import { SelectionBar } from "@/components/selection-bar";
import { CompactId } from "@/components/copy-text";
import { StatusPill } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/context/auth";
import { useWorkspace } from "@/context/workspace";
import { NotificationDetailView } from "@/features/notifications/notification-detail-view";
import {
  ConflictDetailView,
  ExceptionDetailView,
} from "@/features/reconciliation/reconciliation-views";
import { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { useScrollFade } from "@/hooks/use-scroll-fade";
import { compactDateTime, count, money, preciseDateTime } from "@/lib/format";
import { settleBatch } from "@/lib/admin-batch";
import { useOperationKey } from "@/lib/idempotency";
import {
  CONFLICT_TYPE_LABEL,
  EXCEPTION_TYPE_LABEL,
  WORK_ITEM_TYPE_LABEL,
  webhookErrorLabel,
  webhookEventLabel,
} from "@/lib/labels";
import { workItemDetailPath } from "@/lib/scope";
import {
  fetchWorkItems,
  ignoreAllWorkItems,
  ignoreSelectedWorkItems,
  restoreWorkItem,
} from "@/lib/site-api";
import {
  apiSiteBodyScope,
  apiSiteQueryParam,
  parseMultiSiteParam,
  serializeMultiSiteParam,
} from "@/lib/site-filter";

type WorkItemVisibility = "ACTIVE" | "IGNORED";
type WorkItemSortKey = "priority" | "actionable_at" | "created_at";

const TONE_DOT_CLS: Record<"danger" | "warning" | "muted", string> = {
  danger: "bg-danger-foreground",
  warning: "bg-warning-foreground",
  muted: "bg-muted-foreground/60",
};

const TYPE_TABS: ReadonlyArray<{ value: AdminWorkItemTypeFilter; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "FINANCIAL_EXCEPTION", label: "账务异常" },
  { value: "LEDGER_CONFLICT", label: "账本冲突" },
  { value: "NOTIFICATION_FAILURE", label: "需关注的通知" },
];

const SORT_ITEMS: ReadonlyArray<{ value: WorkItemSortKey; label: string }> = [
  { value: "priority", label: "按优先级" },
  { value: "actionable_at", label: "按触发时间" },
  { value: "created_at", label: "按创建时间" },
];

function parseTypeFilter(raw: string | null): AdminWorkItemTypeFilter {
  if (
    raw === "FINANCIAL_EXCEPTION" ||
    raw === "LEDGER_CONFLICT" ||
    raw === "NOTIFICATION_FAILURE"
  ) {
    return raw;
  }
  return "ALL";
}

function parseVisibility(raw: string | null): WorkItemVisibility {
  return raw === "IGNORED" ? "IGNORED" : "ACTIVE";
}

function parseSort(raw: string | null): WorkItemSortKey {
  return raw === "actionable_at" || raw === "created_at" ? raw : "priority";
}

function itemKey(item: Pick<AdminWorkItem, "type" | "resource_id">): string {
  return `${item.type}:${item.resource_id}`;
}

function itemSummary(item: AdminWorkItem): {
  title: string;
  tone: "danger" | "warning" | "muted";
  diag?: string;
} {
  if (item.type === "FINANCIAL_EXCEPTION") {
    return {
      title: EXCEPTION_TYPE_LABEL[item.exception_type] ?? item.exception_type,
      tone: item.ended ? "muted" : "warning",
    };
  }
  if (item.type === "LEDGER_CONFLICT") {
    return {
      title: CONFLICT_TYPE_LABEL[item.conflict_type] ?? item.conflict_type,
      tone: item.ended ? "muted" : "danger",
    };
  }
  const retrying = item.status === "RETRY_WAIT";
  const diagParts = [
    item.last_error_code ? webhookErrorLabel(item.last_error_code) : null,
    item.attempt_count > 0 ? `${item.attempt_count} 次` : null,
    retrying && !item.ended && item.next_attempt_at ? `下次重试 ${compactDateTime(item.next_attempt_at)}` : null,
  ].filter(Boolean);
  return {
    title: `${item.ended ? "通知已结束" : retrying ? "通知待重试" : "通知失败"} · ${webhookEventLabel(item.event_type)}`,
    tone: item.ended ? "muted" : retrying ? "warning" : "danger",
    diag: diagParts.length > 0 ? diagParts.join(" · ") : undefined,
  };
}

function itemRefText(item: AdminWorkItem): string {
  if (item.order_summary?.merchant_order_no) return item.order_summary.merchant_order_no;
  if (item.type === "LEDGER_CONFLICT" && item.external_event_id) {
    return item.external_event_id;
  }
  return item.resource_id;
}

function itemScopeCaption(
  item: AdminWorkItem,
  siteId: string | null,
  siteName: (id?: string | null) => string,
): string | null {
  if (siteId) return null;
  if (item.order_summary?.site_name) return item.order_summary.site_name;
  if (item.order_summary?.api_client_id) return siteName(item.order_summary.api_client_id);
  if (item.type === "LEDGER_CONFLICT" || item.type === "FINANCIAL_EXCEPTION") return "全局账本";
  return "未关联网站";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (
    target.closest(
      "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='combobox'], [role='listbox'], [role='menu'], [data-slot='select-trigger']",
    )
  ) {
    return true;
  }
  return Boolean(
    document.querySelector(
      '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-slot="popover-content"], [data-slot="context-menu-content"], [data-slot="sheet-content"]',
    ),
  );
}

/** Matches Tailwind v4 `@4xl/main` (`56rem`) honoring OS/browser root font-size scaling. */
function splitMinPx(): number {
  if (typeof document === "undefined") return 896;
  const fs = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
  return (Number.isFinite(fs) && fs > 0 ? fs : 16) * 56;
}

function readMainContentWidth(): number | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById("main-content");
  if (!el) return null;
  const cs = window.getComputedStyle(el);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  return el.clientWidth - padX;
}

function useDesktopSplit(): boolean {
  const [matches, setMatches] = useState(() => {
    const w = readMainContentWidth();
    if (w !== null) return w >= splitMinPx();
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1200px)").matches
      : true;
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const el = document.getElementById("main-content");
    if (el && typeof ResizeObserver !== "undefined") {
      const update = () => {
        const w = readMainContentWidth();
        if (w !== null) setMatches(w >= splitMinPx());
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1200px)");
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return matches;
}

const WORK_ITEM_PARAM_DEFAULTS = {
  type: "ALL",
  visibility: "ACTIVE",
  sort: "priority",
} as const;

export function WorkItemsPage() {
  const navigate = useNavigate();
  const {
    searchParams,
    searchRef,
    patchParams: patchSearchParams,
    cancelPendingSearch,
  } = useListSearchParams(WORK_ITEM_PARAM_DEFAULTS);
  const { demoReadOnly } = useAuth();
  const { siteId, sites, siteName, workItemsSummary, status } = useWorkspace();
  const getOpKey = useOperationKey();
  const restoreKeys = useRef(new Map<string, { ignoredAt: string | null; id: string }>());

  const visibility = parseVisibility(searchParams.get("visibility"));
  const typeFilter = parseTypeFilter(searchParams.get("type"));
  const rawSiteParam = !siteId ? searchParams.get("site") : null;
  const siteFilters = useMemo(() => parseMultiSiteParam(rawSiteParam), [rawSiteParam]);
  const siteFilterParam = apiSiteQueryParam(siteFilters);
  const q = searchParams.get("q") ?? "";
  const sortBy = parseSort(searchParams.get("sort"));

  const isSiteScoped = Boolean(siteId) || siteFilters.length > 0;
  const effectiveTypeFilter: AdminWorkItemTypeFilter =
    isSiteScoped && typeFilter === "LEDGER_CONFLICT" ? "ALL" : typeFilter;

  const cursorOwner = `${siteId ?? "all"}|${visibility}|${effectiveTypeFilter}|${siteFilterParam ?? "ALL"}|${q}|${sortBy}`;
  const paging = useCursorPagination(cursorOwner);
  const tabScrollRef = useScrollFade<HTMLDivElement>(effectiveTypeFilter);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [ignoreAllOpen, setIgnoreAllOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busy = busyKey !== null;

  const [splitKey, setSplitKey] = useState<string | null>(null);
  const [mobileSheetKey, setMobileSheetKey] = useDetailSelection();
  const relatedOpen = useRelatedDetails().length > 0;
  const lastSplitIndexRef = useRef(0);
  const lastMobileIndexRef = useRef(0);
  const prevOwnerRef = useRef(cursorOwner);

  const isDesktopSplit = useDesktopSplit();
  const queueRailRef = useRef<HTMLDivElement | null>(null);
  const inspectorBodyRef = useRef<HTMLDivElement | null>(null);
  const rowBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const shouldScrollActiveRef = useRef(false);

  const currentCursor = paging.cursor;

  const patchParams = (updates: Record<string, string | undefined>) => {
    patchSearchParams(updates);
    paging.reset();
    setSelected(new Set());
    setIgnoreAllOpen(false);
    lastSplitIndexRef.current = 0;
    lastMobileIndexRef.current = 0;
  };

  useEffect(() => {
    if (prevOwnerRef.current !== cursorOwner) {
      prevOwnerRef.current = cursorOwner;
      setSelected(new Set());
      setIgnoreAllOpen(false);
      lastSplitIndexRef.current = 0;
      lastMobileIndexRef.current = 0;
    }
  }, [cursorOwner]);

  useEffect(() => {
    setIgnoreAllOpen(false);
  }, [siteId]);

  // Promote an open mobile DetailSheet into the desktop split pane when widening viewport.
  useEffect(() => {
    if (isDesktopSplit && mobileSheetKey && !relatedOpen) {
      setSplitKey(mobileSheetKey);
      setMobileSheetKey(null);
      shouldScrollActiveRef.current = true;
    }
  }, [isDesktopSplit, mobileSheetKey, relatedOpen]);

  const visibleTypeTabs = useMemo(
    () => (isSiteScoped ? TYPE_TABS.filter((t) => t.value !== "LEDGER_CONFLICT") : TYPE_TABS),
    [isSiteScoped],
  );

  const tabCountFor = (val: AdminWorkItemTypeFilter): number | null => {
    if (isSiteScoped || visibility !== "ACTIVE" || !workItemsSummary) return null;
    if (val === "ALL") return workItemsSummary.total;
    if (val === "FINANCIAL_EXCEPTION") return workItemsSummary.financial_exceptions;
    if (val === "LEDGER_CONFLICT") return workItemsSummary.ledger_conflicts;
    return workItemsSummary.notification_failures;
  };

  const sortOptions = useMemo(
    () =>
      SORT_ITEMS.map((item) =>
        item.value === "priority" && visibility === "IGNORED"
          ? { value: item.value, label: "按忽略时间" }
          : item,
      ),
    [visibility],
  );

  const query = useQuery({
    queryKey: [
      "work-items",
      siteId ?? "all",
      visibility,
      effectiveTypeFilter,
      siteFilterParam ?? "ALL",
      q,
      sortBy,
      currentCursor ?? null,
    ],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      fetchWorkItems(
        siteId,
        {
          visibility,
          type: effectiveTypeFilter,
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(!siteId && siteFilterParam ? { api_client_id: siteFilterParam } : {}),
          sort_by: visibility === "IGNORED" && sortBy === "priority" ? "ignored_at" : sortBy,
          sort_order: "desc",
          limit: 50,
          ...(currentCursor ? { cursor: currentCursor } : {}),
        },
        signal,
      ),
  });

  const rows = query.data?.data ?? [];
  const nextCursor = query.data?.page.next_cursor ?? null;
  const isPlaceholder = query.isPlaceholderData;

  // Prune selected IDs removed by inline resolution or background refetch (prevents dead batch button).
  useEffect(() => {
    if (isPlaceholder || selected.size === 0) return;
    const present = new Set(rows.map(itemKey));
    let stale = false;
    for (const key of selected) {
      if (!present.has(key)) {
        stale = true;
        break;
      }
    }
    if (stale) {
      setSelected(new Set([...selected].filter((k) => present.has(k))));
    }
  }, [isPlaceholder, rows, selected]);

  // Smart auto-advance: resolving/ignoring item #N selects next item (#N, or last item) instead of jumping to #0.
  useEffect(() => {
    if (isPlaceholder || query.isPending || relatedOpen) return;
    if (rows.length === 0) {
      setSplitKey(null);
      setMobileSheetKey(null);
      return;
    }
    if (isDesktopSplit) {
      const idx = splitKey ? rows.findIndex((r) => itemKey(r) === splitKey) : -1;
      if (idx >= 0) {
        lastSplitIndexRef.current = idx;
      } else {
        const targetIdx = splitKey
          ? Math.min(lastSplitIndexRef.current, rows.length - 1)
          : 0;
        if (splitKey) shouldScrollActiveRef.current = true;
        setSplitKey(itemKey(rows[targetIdx]!));
        lastSplitIndexRef.current = targetIdx;
      }
    }
    if (mobileSheetKey) {
      const mIdx = rows.findIndex((r) => itemKey(r) === mobileSheetKey);
      if (mIdx >= 0) {
        lastMobileIndexRef.current = mIdx;
      } else {
        const targetIdx = Math.min(lastMobileIndexRef.current, rows.length - 1);
        setMobileSheetKey(itemKey(rows[targetIdx]!));
        lastMobileIndexRef.current = targetIdx;
      }
    }
  }, [isPlaceholder, query.isPending, relatedOpen, rows, splitKey, mobileSheetKey, isDesktopSplit]);

  // Reset right inspector scroll & scroll active row into view on keyboard step or auto-advance.
  useEffect(() => {
    if (inspectorBodyRef.current) {
      inspectorBodyRef.current.scrollTop = 0;
    }
    if (!splitKey || !shouldScrollActiveRef.current) return;
    shouldScrollActiveRef.current = false;
    const btn = rowBtnRefs.current.get(splitKey);
    if (!btn) return;
    const scroller = btn.closest<HTMLElement>(".overflow-y-auto");
    if (scroller) {
      const br = btn.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      if (br.top < sr.top) {
        scroller.scrollTop += br.top - sr.top;
      } else if (br.bottom > sr.bottom) {
        scroller.scrollTop += br.bottom - sr.bottom;
      }
    }
    if (queueRailRef.current && queueRailRef.current.contains(document.activeElement)) {
      btn.focus({ preventScroll: true });
    }
  }, [splitKey]);

  // Synchronously resolve active split / mobile items without dropping to null for 1 frame
  // during filter refetches or right after ignoring/restoring a row (prevents blank inspector
  // flash on desktop and DetailSheet close-reopen snap on mobile).
  const rawSplitIndex = splitKey ? rows.findIndex((r) => itemKey(r) === splitKey) : -1;
  const fallbackSplitIndex =
    isDesktopSplit && rows.length > 0
      ? Math.min(lastSplitIndexRef.current, rows.length - 1)
      : -1;
  const splitIndex = rawSplitIndex >= 0 ? rawSplitIndex : fallbackSplitIndex;
  const splitItem = splitIndex >= 0 ? rows[splitIndex] : null;

  const rawMobileIndex = mobileSheetKey ? rows.findIndex((r) => itemKey(r) === mobileSheetKey) : -1;
  const fallbackMobileIndex =
    mobileSheetKey && rows.length > 0
      ? Math.min(lastMobileIndexRef.current, rows.length - 1)
      : -1;
  const mobileIndex = rawMobileIndex >= 0 ? rawMobileIndex : fallbackMobileIndex;
  const mobileItem = mobileIndex >= 0 ? rows[mobileIndex] : null;
  const detailItem = mobileItem ?? (isDesktopSplit ? splitItem : null);
  const detailPath = detailItem && !isPlaceholder ? workItemDetailPath(detailItem, siteId) : undefined;

  const siteOptions = useMemo(() => {
    const opts = sites.map((s) => ({ value: s.client_id, label: s.configuration.name }));
    const seen = new Set(opts.map((o) => o.value));
    for (const id of siteFilters) {
      if (!seen.has(id)) {
        seen.add(id);
        opts.push({ value: id, label: siteName(id) });
      }
    }
    return opts;
  }, [sites, siteFilters, siteName]);

  const isSelectableRow = (row: AdminWorkItem) =>
    visibility === "ACTIVE" || !row.ended;
  const selectableRows = useMemo(
    () => (demoReadOnly ? [] : rows.filter((r) => visibility === "ACTIVE" || !r.ended)),
    [demoReadOnly, rows, visibility],
  );
  const canSelect = !demoReadOnly && selectableRows.length > 0;
  const selectedRows = useMemo(
    () => selectableRows.filter((r) => selected.has(itemKey(r))),
    [selectableRows, selected],
  );
  const allSelected = canSelect && selectableRows.length > 0 && selectedRows.length === selectableRows.length;
  const someSelected = canSelect && selectedRows.length > 0 && !allSelected;

  const toggleAll = () => {
    if (busy || !canSelect || isPlaceholder) return;
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(selectableRows.map(itemKey)));
  };

  const toggleOne = (key: string) => {
    if (busy || !canSelect || isPlaceholder) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleIgnoreSingle = async (item: AdminWorkItem) => {
    if (demoReadOnly || busy || isPlaceholder) return;
    setBusyKey(itemKey(item));
    try {
      const items = [{ type: item.type, resource_id: item.resource_id }];
      const opId = getOpKey({
        kind: "ignore-single",
        siteId: siteId ?? null,
        siteFilter: !siteId ? (siteFilterParam ?? null) : null,
        type: item.type,
        id: item.resource_id,
      });
      await ignoreSelectedWorkItems(siteId, {
        operation_id: opId,
        ...(!siteId ? apiSiteBodyScope(siteFilters) : {}),
        items,
      });
      toast.add({ title: "已忽略并切到下一条", type: "success" });
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "忽略失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleIgnoreSelected = async () => {
    if (demoReadOnly || busy || isPlaceholder) return;
    const items = selectedRows
      .map((r) => ({ type: r.type, resource_id: r.resource_id }))
      .sort((a, b) => `${a.type}:${a.resource_id}`.localeCompare(`${b.type}:${b.resource_id}`));
    if (items.length === 0) return;

    setBusyKey("batch-selected");
    try {
      const opId = getOpKey({
        kind: "ignore-selected",
        siteId: siteId ?? null,
        siteFilter: !siteId ? (siteFilterParam ?? null) : null,
        items,
      });
      const res = await ignoreSelectedWorkItems(siteId, {
        operation_id: opId,
        ...(!siteId ? apiSiteBodyScope(siteFilters) : {}),
        items,
      });
      toast.add({ title: `已忽略 ${res.data.ignored_count} 条事项`, type: "success" });
      getOpKey.reset();
      setSelected(new Set());
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "批量忽略失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleIgnoreAll = async () => {
    if (demoReadOnly || busy || isPlaceholder) return;
    setBusyKey("batch-all");
    try {
      const opId = getOpKey({
        kind: "ignore-all",
        siteId: siteId ?? null,
        typeFilter: effectiveTypeFilter,
        siteFilter: !siteId ? (siteFilterParam ?? null) : null,
        q: q.trim(),
      });
      const res = await ignoreAllWorkItems(siteId, {
        operation_id: opId,
        type: effectiveTypeFilter,
        ...(!siteId ? apiSiteBodyScope(siteFilters) : {}),
        ...(q.trim() ? { q: q.trim() } : {}),
      });
      toast.add({ title: `已忽略 ${res.data.ignored_count} 条提醒`, type: "success" });
      getOpKey.reset();
      setIgnoreAllOpen(false);
      setSelected(new Set());
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "忽略失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreSelected = async () => {
    if (demoReadOnly || busy || isPlaceholder) return;
    const targets = selectedRows.filter((r) => !r.ended);
    if (targets.length === 0) return;

    setBusyKey("batch-restore");
    try {
      const settled = await settleBatch(targets, async (item) => {
        const key = itemKey(item);
        const previous = restoreKeys.current.get(key);
        const opId = previous && previous.ignoredAt === item.ignored_at ? previous.id : crypto.randomUUID();
        restoreKeys.current.set(key, { ignoredAt: item.ignored_at, id: opId });
        const { data } = await restoreWorkItem(siteId, item.type, item.resource_id, opId);
        restoreKeys.current.delete(key);
        return data.restored;
      });
      if (!settled) return;
      const completed = new Set<string>();
      let restored = 0;
      for (const [index, entry] of settled.entries()) {
        if (entry.status !== "fulfilled") continue;
        completed.add(itemKey(targets[index]!));
        if (entry.value) restored++;
      }
      const failed = targets.length - completed.size;
      const unchanged = completed.size - restored;
      const firstError = settled.find((entry) => entry.status === "rejected");
      const summary = [
        restored && `已恢复 ${restored} 条提醒`,
        unchanged && `${unchanged} 条已在待处理中`,
        failed && `${failed} 条恢复失败`,
      ].filter(Boolean).join("，");
      toast.add({
        title: summary,
        description: firstError?.reason instanceof Error ? firstError.reason.message : undefined,
        type: failed ? (completed.size ? "warning" : "error") : restored ? "success" : "info",
      });
      setSelected((prev) => new Set([...prev].filter((key) => !completed.has(key))));
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "批量恢复失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestore = async (item: AdminWorkItem) => {
    if (demoReadOnly || busy || isPlaceholder) return;
    setBusyKey(itemKey(item));
    try {
      const opId = getOpKey({
        kind: "restore",
        siteId: siteId ?? null,
        type: item.type,
        id: item.resource_id,
      });
      const { data } = await restoreWorkItem(siteId, item.type, item.resource_id, opId);
      restoreKeys.current.delete(itemKey(item));
      toast.add(data.restored ? { title: "已恢复提醒", type: "success" } : { title: "提醒已在待处理中", type: "info" });
      getOpKey.reset();
      await refreshOperationalData();
    } catch (err) {
      toast.add({
        title: "恢复失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const actionsRef = useRef({ handleIgnoreSingle, handleRestore, toggleOne });
  actionsRef.current = { handleIgnoreSingle, handleRestore, toggleOne };

  // Keyboard triage workbench for desktop split inbox: J/K (or ↑/↓), X select, I ignore/restore, O open full page.
  useEffect(() => {
    if (!isDesktopSplit || isPlaceholder || rows.length === 0 || mobileSheetKey !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) {
        return;
      }
      if (isEditableElement(event.target)) return;
      const inInspector =
        event.target instanceof Node && Boolean(inspectorBodyRef.current?.contains(event.target));
      const key = event.key.toLowerCase();
      if (key === "j" || (event.key === "ArrowDown" && !inInspector)) {
        if (splitIndex < rows.length - 1) {
          event.preventDefault();
          shouldScrollActiveRef.current = true;
          const next = splitIndex < 0 ? 0 : splitIndex + 1;
          lastSplitIndexRef.current = next;
          setSplitKey(itemKey(rows[next]!));
        }
      } else if (key === "k" || (event.key === "ArrowUp" && !inInspector)) {
        if (splitIndex > 0) {
          event.preventDefault();
          shouldScrollActiveRef.current = true;
          const prev = splitIndex - 1;
          lastSplitIndexRef.current = prev;
          setSplitKey(itemKey(rows[prev]!));
        }
      } else if (key === "x" && canSelect && splitItem && isSelectableRow(splitItem)) {
        event.preventDefault();
        actionsRef.current.toggleOne(itemKey(splitItem));
      } else if (key === "i" && !demoReadOnly && splitItem && !splitItem.ended) {
        event.preventDefault();
        if (visibility === "ACTIVE") void actionsRef.current.handleIgnoreSingle(splitItem);
        else void actionsRef.current.handleRestore(splitItem);
      } else if (key === "o" && splitItem) {
        event.preventDefault();
        void navigate(workItemDetailPath(splitItem, siteId), {
          state: { from: "work-items" },
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isDesktopSplit,
    isPlaceholder,
    rows,
    splitIndex,
    splitItem,
    mobileSheetKey,
    canSelect,
    demoReadOnly,
    visibility,
    navigate,
    siteId,
  ]);

  const renderDetailContent = (item: AdminWorkItem) => {
    if (item.type === "FINANCIAL_EXCEPTION") {
      return (
        <ExceptionDetailView
          key={item.resource_id}
          exceptionId={item.resource_id}
          siteId={siteId}
          mode="sheet"
          hideReminderAction
        />
      );
    }
    if (item.type === "LEDGER_CONFLICT") {
      return (
        <ConflictDetailView
          key={item.resource_id}
          conflictId={item.resource_id}
          mode="sheet"
          hideReminderAction
        />
      );
    }
    return (
      <NotificationDetailView
        key={item.resource_id}
        deliveryId={item.resource_id}
        siteId={siteId}
        mode="sheet"
        hideReminderAction
      />
    );
  };

  const ignoreAllScopeParts = [
    siteId
      ? `网站「${siteName(siteId)}」`
      : siteFilters.length === 1
        ? `网站「${siteName(siteFilters[0])}」`
        : siteFilters.length > 1
          ? `网站「${siteName(siteFilters[0])}」等 ${siteFilters.length} 个网站`
          : "全部网站",
    `分类「${visibleTypeTabs.find((t) => t.value === effectiveTypeFilter)?.label ?? "全部"}」`,
    ...(q.trim() ? [`关键词「${q.trim()}」`] : []),
  ];
  const ignoreAllEstimate =
    !q.trim() && (siteId || siteFilters.length === 0)
      ? tabCountFor(effectiveTypeFilter)
      : null;

  const dirty = (!siteId && siteFilters.length > 0) || q !== "";
  const showSiteFilter = !siteId && (siteOptions.length > 1 || siteFilters.length > 0);
  const mobileMenuCount = (!siteId ? siteFilters.length : 0) + (sortBy !== "priority" ? 1 : 0);
  const hasPrev = paging.hasPrev;
  const hasNext = Boolean(nextCursor);

  return (
    <PageShell width="xl">
      {/* Type pill tabs paired with visibility toggle & ignore-all action */}
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <Tabs
          value={effectiveTypeFilter}
          onValueChange={(next) => patchParams({ type: String(next) })}
          className="max-w-full min-w-0"
        >
          <TabsList
            ref={tabScrollRef}
            className={cn(
              "admin-scroll-fade sm:flex-nowrap sm:overflow-x-auto **:data-[slot=badge]:h-5 **:data-[slot=badge]:min-w-5 **:data-[slot=badge]:rounded-full **:data-[slot=badge]:px-1.5",
              visibleTypeTabs.length === 3
                ? "max-sm:flex max-sm:w-full max-sm:flex-wrap"
                : "max-sm:grid max-sm:w-full max-sm:grid-cols-1 max-sm:@min-[17rem]/main:grid-cols-2",
            )}
          >
            {visibleTypeTabs.map((t) => {
              const badgeCount = tabCountFor(t.value);
              return (
                <TabsTrigger
                  key={t.value}
                  value={t.value}
                  className={cn(
                    "shrink-0 gap-1 px-1.5 text-xs sm:gap-1.5 sm:px-3 sm:text-sm",
                    visibleTypeTabs.length === 3 && "max-sm:flex-auto",
                  )}
                >
                  <span>{t.label}</span>
                  {badgeCount !== null && badgeCount > 0 && (
                    <Badge
                      variant="outline"
                      className="bg-background text-xs text-foreground tabular-nums"
                    >
                      {badgeCount > 99 ? "99+" : count(badgeCount)}
                    </Badge>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 md:ml-auto md:justify-end">
          <ToggleGroup
            value={[visibility]}
            onValueChange={(vals) => {
              const next = vals[0];
              if (next === "ACTIVE" || next === "IGNORED") {
                patchParams({ visibility: next });
              }
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="切换待处理与已忽略"
          >
            <ToggleGroupItem value="ACTIVE" className="h-8 px-3 @max-[15rem]/main:px-1! @max-[15rem]/main:text-xs">
              待处理
            </ToggleGroupItem>
            <ToggleGroupItem value="IGNORED" className="h-8 px-3 @max-[15rem]/main:px-1! @max-[15rem]/main:text-xs">
              已忽略
            </ToggleGroupItem>
          </ToggleGroup>
          {!demoReadOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className={cn(TOOLBAR_CONTROL_CLS, "ml-auto shrink-0")}
                    disabled={busy || visibility !== "ACTIVE" || isPlaceholder || rows.length === 0}
                    aria-label="待处理批量操作"
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      searchRef.current?.flush();
                      setIgnoreAllOpen(true);
                    }}
                  >
                    <EyeOffIcon aria-hidden="true" />
                    忽略当前筛选的全部提醒
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <PageToolbar>
        <div className="flex w-full min-w-0 items-center gap-2 sm:contents">
          <ToolbarSearch
            searchRef={searchRef}
            value={q}
            onChange={(v) => patchParams({ q: v || undefined })}
            placeholder="搜索单号、流水或错误…"
            ariaLabel="搜索待处理事项"
            className="min-w-0 flex-1 sm:flex-none"
          />
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  size={mobileMenuCount > 0 ? "default" : "icon-sm"}
                  aria-label={showSiteFilter ? "筛选与排序" : "排序方式"}
                  className={cn(
                    TOOLBAR_CONTROL_CLS,
                    "shrink-0 bg-background sm:hidden",
                    mobileMenuCount > 0
                      ? "gap-1.5 border-foreground/40 bg-accent/50 px-2.5 text-xs font-normal"
                      : "w-9",
                  )}
                />
              }
            >
              <SlidersHorizontalIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              {mobileMenuCount > 0 && (
                <Badge
                  variant="secondary"
                  className="h-4.5 min-w-4.5 rounded-sm px-1 font-mono text-[11px] tabular-nums"
                >
                  {mobileMenuCount}
                </Badge>
              )}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3.5">
              <FieldGroup className="gap-3">
                {showSiteFilter && (
                  <Field>
                    <FieldLabel className="text-xs">网站</FieldLabel>
                    <MultiFacetedFilter
                      variant="field"
                      label="网站"
                      placeholder="全部网站"
                      ariaLabel="按网站筛选"
                      values={siteFilters}
                      options={siteOptions}
                      onChange={(vals) =>
                        patchParams({
                          site: serializeMultiSiteParam(vals),
                          type:
                            vals.length > 0 && typeFilter === "LEDGER_CONFLICT"
                              ? "ALL"
                              : effectiveTypeFilter,
                        })
                      }
                    />
                  </Field>
                )}
                <Field>
                  <FieldLabel className="text-xs">排序方式</FieldLabel>
                  <ToolbarSelect
                    value={sortBy}
                    onChange={(v) => patchParams({ sort: v })}
                    items={sortOptions}
                    ariaLabel="排序方式"
                    className="w-full"
                  />
                </Field>
              </FieldGroup>
            </PopoverContent>
          </Popover>
        </div>
        {!siteId && (
          <div className="hidden sm:contents">
            <MultiFacetedFilter
              label="网站"
              values={siteFilters}
              options={siteOptions}
              hideIfSingle
              onChange={(vals) =>
                patchParams({
                  site: serializeMultiSiteParam(vals),
                  type:
                    vals.length > 0 && typeFilter === "LEDGER_CONFLICT"
                      ? "ALL"
                      : effectiveTypeFilter,
                })
              }
            />
          </div>
        )}
        <ToolbarResetButton
          visible={dirty}
          onReset={() => {
            cancelPendingSearch();
            patchParams({ site: undefined, q: undefined });
          }}
        />
        <div className="hidden sm:contents">
          <ToolbarSelect
            value={sortBy}
            onChange={(v) => patchParams({ sort: v })}
            items={sortOptions}
            ariaLabel="排序方式"
            align="end"
            className="ml-auto"
          />
        </div>
      </PageToolbar>

      {isPlaceholder && <p role="status" className="text-sm text-muted-foreground">正在筛选，暂时显示上次结果。</p>}
      {rows.length > 0 && !isPlaceholder && (
        visibility === "IGNORED" ? (
          <p className="text-xs text-muted-foreground">已结束的提醒无法恢复。</p>
        ) : effectiveTypeFilter === "NOTIFICATION_FAILURE" && (
          <p className="text-xs text-muted-foreground">仅显示最近一次投递失败或等待重试的通知。</p>
        )
      )}
      {query.error && (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      )}

      {query.error && rows.length === 0 ? (
        <ErrorPaginationBar
          hasPrev={paging.hasPrev}
          pageNumber={paging.pageIndex}
          loading={query.isFetching}
          onPrev={() => {
            setSelected(new Set());
            setSplitKey(null);
            paging.goPrev();
          }}
          onFirst={() => {
            setSelected(new Set());
            setSplitKey(null);
            paging.reset();
          }}
        />
      ) : (
        <>
          {!query.isPending && rows.length === 0 ? (
            <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 rounded-lg border bg-card px-6 py-16 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <InboxIcon className="size-5" aria-hidden="true" />
              </span>
              <h2 className="mt-1 text-sm font-semibold text-foreground">
                {hasPrev
                  ? "当前页已无记录"
                  : dirty || effectiveTypeFilter !== "ALL"
                    ? visibility === "ACTIVE"
                      ? "没有匹配的待处理事项"
                      : "没有匹配的已忽略事项"
                    : visibility === "ACTIVE"
                      ? "暂无待处理提醒"
                      : "暂无已忽略的提醒"}
              </h2>
              {visibility === "ACTIVE" && !hasPrev && !dirty && effectiveTypeFilter === "ALL" && (
                <>
                  <p className="text-xs text-muted-foreground">已忽略的提醒可能仍需处理。</p>
                  {!siteId && status?.ledger.last_success_at && (
                    <p className="text-xs text-muted-foreground">最近成功同步 {preciseDateTime(status.ledger.last_success_at)}</p>
                  )}
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => patchParams({ visibility: "IGNORED" })}>
                      查看已忽略
                    </Button>
                    <Button variant="outline" size="sm" render={<Link to="/accounts" />}>查看收款账号</Button>
                  </div>
                </>
              )}
              {hasPrev ? (
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSelected(new Set());
                      setSplitKey(null);
                      paging.goPrev();
                    }}
                  >
                    <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                    返回上一页
                  </Button>
                  {paging.pageIndex > 2 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setSelected(new Set());
                        setSplitKey(null);
                        paging.reset();
                      }}
                    >
                      回到第一页
                    </Button>
                  )}
                </div>
              ) : dirty || effectiveTypeFilter !== "ALL" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    cancelPendingSearch();
                    patchParams({ type: undefined, site: undefined, q: undefined });
                  }}
                >
                  重置筛选
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {/* Linear-style 2-pane split triage workbench (sidebar-aware @4xl/main) */}
              <div className="relative hidden min-h-[460px] overflow-hidden rounded-lg border bg-card @4xl/main:grid @4xl/main:grid-cols-[336px_minmax(0,1fr)] @5xl/main:grid-cols-[372px_minmax(0,1fr)]">
                {query.isFetching && !query.isPending && (
                  <div
                    aria-hidden="true"
                    className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
                  />
                )}

                {/* Left queue rail */}
                <div
                  ref={queueRailRef}
                  className="flex min-w-0 flex-col border-r border-border/75 bg-muted/15"
                >
                  <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 text-xs text-muted-foreground">
                    {canSelect ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                        <Checkbox
                          checked={allSelected}
                          indeterminate={someSelected}
                          disabled={busy || query.isPending || isPlaceholder || rows.length === 0}
                          onCheckedChange={toggleAll}
                          aria-label="全选当前页"
                        />
                        <span className="tabular-nums">
                          {selectedRows.length > 0
                            ? `已选 ${selectedRows.length} 项`
                            : `当前 ${rows.length} 条`}
                        </span>
                      </label>
                    ) : (
                      <span className="tabular-nums">当前 {rows.length} 条</span>
                    )}
                  </div>

                  <div className="work-items-scroll max-h-[calc(100dvh-16rem)] min-h-[420px] flex-1 divide-y divide-border/70 overflow-y-auto">
                    {query.isPending
                      ? Array.from({ length: 7 }).map((_, idx) => (
                          <div key={`wsk-${idx}`} className="flex flex-col gap-2 px-3.5 py-3">
                            <Skeleton className="h-4 w-40" />
                            <Skeleton className="h-3 w-52" />
                          </div>
                        ))
                      : rows.map((row, idx) => {
                          const key = itemKey(row);
                          const active = splitKey === key;
                          const rowSelectable = canSelect && isSelectableRow(row);
                          const checked = rowSelectable && selected.has(key);
                          const summary = itemSummary(row);
                          const refText = itemRefText(row);
                          const scopeLabel = itemScopeCaption(row, siteId, siteName);
                          const ts = visibility === "IGNORED" ? row.ignored_at : row.actionable_at;
                          const secondaryLeft = [summary.diag, scopeLabel]
                            .filter(Boolean)
                            .join(" · ");

                          return (
                            <div
                              key={key}
                              className={cn(
                                "flex items-stretch border-l-2 border-l-transparent transition-colors",
                                active
                                  ? "border-l-foreground bg-card dark:bg-muted/45"
                                  : "hover:bg-muted/40",
                              )}
                            >
                              {canSelect && (
                                <div className="flex shrink-0 items-start pt-2.5 pr-2 pl-3">
                                  <Checkbox
                                    checked={checked}
                                    disabled={busy || isPlaceholder || !rowSelectable}
                                    onCheckedChange={() => rowSelectable && toggleOne(key)}
                                    aria-label={`选择 ${summary.title} ${refText}`}
                                  />
                                </div>
                              )}
                              <Button
                                ref={(el) => {
                                  if (el) rowBtnRefs.current.set(key, el);
                                  else rowBtnRefs.current.delete(key);
                                }}
                                type="button"
                                variant="ghost"
                                disabled={isPlaceholder}
                                aria-current={active ? "true" : undefined}
                                onClick={() => {
                                  if (isPlaceholder) return;
                                  cancelPendingSearch();
                                  lastSplitIndexRef.current = idx;
                                  setSplitKey(key);
                                }}
                                className={cn(
                                  "flex h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0.5 rounded-none border-0 py-2.5 pr-3 text-left font-normal whitespace-normal hover:bg-transparent focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                  canSelect ? "pl-0" : "pl-3",
                                )}
                              >
                                <span className="flex items-center justify-between gap-2">
                                  <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
                                    <span
                                      aria-hidden="true"
                                      className={cn(
                                        "size-1.5 shrink-0 rounded-full",
                                        TONE_DOT_CLS[summary.tone],
                                      )}
                                    />
                                    <span className="truncate">{summary.title}</span>
                                  </span>
                                  {row.order_summary ? (
                                    <span className="shrink-0 text-xs font-semibold text-foreground tabular-nums">
                                      应付 {money(row.order_summary.payable_amount_cents)}
                                    </span>
                                  ) : row.ended ? (
                                    <Badge variant="outline" className="h-4 px-1 text-[10px]">
                                      已结束
                                    </Badge>
                                  ) : null}
                                </span>
                                <span className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground tabular-nums">
                                  <CompactId value={refText} className="text-[11.5px]" />
                                  <span title={preciseDateTime(ts)} className="shrink-0 text-[11px]">
                                    {compactDateTime(ts)}
                                  </span>
                                </span>
                                {secondaryLeft && (
                                  <span className="truncate pl-3 text-[11px] text-muted-foreground">
                                    {secondaryLeft}
                                  </span>
                                )}
                              </Button>
                            </div>
                          );
                        })}
                  </div>

                  {(hasPrev || hasNext) && (
                    <div className="flex items-center justify-between border-t border-border/70 px-3 py-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">第 {paging.pageIndex} 页</span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="上一页"
                          disabled={!hasPrev || query.isFetching}
                          onClick={() => {
                            setSelected(new Set());
                            setSplitKey(null);
                            paging.goPrev();
                          }}
                        >
                          <ChevronLeftIcon aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="下一页"
                          disabled={!hasNext || query.isFetching}
                          onClick={() => {
                            if (!nextCursor) return;
                            setSelected(new Set());
                            setSplitKey(null);
                            paging.goNext(nextCursor);
                          }}
                        >
                          <ChevronRightIcon aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Right live inspector pane (`@container` enables side-by-side Order ⇄ Ledger cards!) */}
                <div className="@container flex min-w-0 flex-col bg-card">
                  {isDesktopSplit && !mobileSheetKey && splitItem ? (
                    <>
                      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4">
                        <div className="flex min-w-0 items-center gap-2">
                          <StatusPill
                            label={WORK_ITEM_TYPE_LABEL[splitItem.type] ?? splitItem.type}
                            tone={itemSummary(splitItem).tone}
                            size="xs"
                          />
                          <CompactId value={itemRefText(splitItem)} className="text-xs text-muted-foreground" />
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {splitIndex >= 0 && (
                            <span className="mr-1 text-xs text-muted-foreground tabular-nums">
                              {splitIndex + 1} / {rows.length}
                            </span>
                          )}
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label="上一条"
                                  disabled={isPlaceholder || splitIndex <= 0}
                                  onClick={() => {
                                    if (!isPlaceholder && splitIndex > 0) {
                                      shouldScrollActiveRef.current = true;
                                      lastSplitIndexRef.current = splitIndex - 1;
                                      setSplitKey(itemKey(rows[splitIndex - 1]!));
                                    }
                                  }}
                                />
                              }
                            >
                              <ChevronUpIcon aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent className="inline-flex items-center gap-1.5">
                              <span>上一条</span>
                              <Kbd>K</Kbd>
                            </TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label="下一条"
                                  disabled={isPlaceholder || splitIndex < 0 || splitIndex >= rows.length - 1}
                                  onClick={() => {
                                    if (!isPlaceholder && splitIndex >= 0 && splitIndex < rows.length - 1) {
                                      shouldScrollActiveRef.current = true;
                                      lastSplitIndexRef.current = splitIndex + 1;
                                      setSplitKey(itemKey(rows[splitIndex + 1]!));
                                    }
                                  }}
                                />
                              }
                            >
                              <ChevronDownIcon aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent className="inline-flex items-center gap-1.5">
                              <span>下一条</span>
                              <Kbd>J</Kbd>
                            </TooltipContent>
                          </Tooltip>
                          {!demoReadOnly && visibility === "ACTIVE" && !splitItem.ended && (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    disabled={busy || isPlaceholder}
                                    onClick={() => void handleIgnoreSingle(splitItem)}
                                    className="text-muted-foreground hover:text-foreground"
                                  />
                                }
                              >
                                {busyKey === itemKey(splitItem) ? (
                                  <Spinner data-icon="inline-start" aria-hidden="true" />
                                ) : (
                                  <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
                                )}
                                忽略提醒
                              </TooltipTrigger>
                              <TooltipContent className="inline-flex items-center gap-1.5">
                                <span>忽略提醒并切下一条</span>
                                <Kbd>I</Kbd>
                              </TooltipContent>
                            </Tooltip>
                          )}
                          {!demoReadOnly && visibility === "IGNORED" && !splitItem.ended && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={busy || isPlaceholder}
                              onClick={() => void handleRestore(splitItem)}
                            >
                              {busyKey === itemKey(splitItem) ? (
                                <Spinner data-icon="inline-start" aria-hidden="true" />
                              ) : (
                                <EyeIcon data-icon="inline-start" aria-hidden="true" />
                              )}
                              恢复提醒
                            </Button>
                          )}
                          {!isPlaceholder && (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label="在独立页面打开"
                                    className="text-muted-foreground hover:text-foreground"
                                    render={
                                      <Link
                                        to={workItemDetailPath(splitItem, siteId)}
                                        state={{ from: "work-items" }}
                                      />
                                    }
                                    nativeButton={false}
                                  />
                                }
                              >
                                <ArrowUpRightIcon aria-hidden="true" />
                              </TooltipTrigger>
                              <TooltipContent className="inline-flex items-center gap-1.5">
                                <span>在独立页面打开</span>
                                <Kbd>O</Kbd>
                              </TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      </div>
                      <div
                        ref={inspectorBodyRef}
                        className="work-items-scroll max-h-[calc(100dvh-16rem)] flex-1 overflow-y-auto p-5"
                      >
                        {isPlaceholder ? (
                          <div className="flex flex-1 items-center justify-center py-12 text-muted-foreground">
                            <Spinner aria-hidden="true" />
                          </div>
                        ) : (
                          <DetailLinks.Provider value={{ root: detailPath, depth: 0 }}>
                            {renderDetailContent(splitItem)}
                          </DetailLinks.Provider>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-muted-foreground">
                      {(query.isPending || isPlaceholder) && <Spinner aria-hidden="true" />}
                    </div>
                  )}
                </div>
              </div>

              {/* Mobile & narrower tablet card stack (< @4xl/main) */}
              <div className="flex flex-col divide-y overflow-hidden rounded-lg border bg-card @4xl/main:hidden">
                {!query.isPending && canSelect && rows.length > 0 && (
                  <div className="flex items-center justify-between gap-2 bg-muted/30 px-2.5 text-xs text-muted-foreground">
                    <label className="inline-flex cursor-pointer items-center gap-2 py-2 select-none">
                      <Checkbox
                        checked={allSelected}
                        indeterminate={someSelected}
                        disabled={busy || isPlaceholder}
                        onCheckedChange={toggleAll}
                        aria-label="全选当前页"
                      />
                      <span className="tabular-nums">全选当前页（{selectableRows.length}）</span>
                    </label>
                    {selectedRows.length > 0 && (
                      <span className="font-medium text-foreground tabular-nums">
                        已选 {selectedRows.length} 项
                      </span>
                    )}
                  </div>
                )}

                {query.isPending
                  ? Array.from({ length: 4 }).map((_, idx) => (
                      <div
                        key={`mwsk-${idx}`}
                        className="flex flex-col gap-2 p-3"
                      >
                        <Skeleton className="h-4 w-36" />
                        <Skeleton className="h-3.5 w-48" />
                      </div>
                    ))
                  : rows.map((row, idx) => {
                      const key = itemKey(row);
                      const rowSelectable = canSelect && isSelectableRow(row);
                      const checked = rowSelectable && selected.has(key);
                      const s = itemSummary(row);
                      const refText = itemRefText(row);
                      const scopeLabel = itemScopeCaption(row, siteId, siteName);
                      const amountCents = row.order_summary?.payable_amount_cents ?? null;
                      const ts = visibility === "IGNORED" ? row.ignored_at : row.actionable_at;
                      const canRestoreRow =
                        !isPlaceholder && !demoReadOnly && visibility === "IGNORED" && !row.ended;
                      return (
                        <div
                          key={key}
                          className={cn(
                            "flex flex-col transition-colors",
                            checked && "bg-muted/50",
                            isPlaceholder && "opacity-60",
                          )}
                        >
                          <div className="flex items-stretch">
                            {canSelect && (
                              <div className="flex w-9 shrink-0 items-start justify-center pt-3.5">
                                <Checkbox
                                  checked={checked}
                                  disabled={busy || isPlaceholder || !rowSelectable}
                                  onCheckedChange={() => rowSelectable && toggleOne(key)}
                                  aria-label={`选择 ${s.title} ${refText}`}
                                />
                              </div>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={isPlaceholder}
                              onClick={() => {
                                if (isPlaceholder) return;
                                cancelPendingSearch();
                                lastMobileIndexRef.current = idx;
                                setMobileSheetKey(key);
                              }}
                              className={cn(
                                "grid h-auto min-w-0 flex-1 grid-cols-1 items-center gap-x-2 gap-y-1 rounded-none border-0 py-3 pr-3 text-left text-xs font-normal whitespace-normal text-muted-foreground tabular-nums hover:bg-muted/35 active:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[36rem]/main:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] @min-[36rem]/main:gap-x-5",
                                canSelect ? "pl-0" : "pl-3",
                              )}
                            >
                              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 @min-[36rem]/main:contents">
                                <span className="col-start-1 row-start-1 flex min-w-0 grow basis-[7rem] items-center gap-1.5 text-sm font-medium text-foreground">
                                  <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT_CLS[s.tone])} />
                                  <span className="wrap-anywhere">{s.title}</span>
                                </span>
                                {amountCents !== null && (
                                  <span className="col-start-3 row-start-1 ml-auto max-w-full text-right">
                                    应付 <span className="text-sm font-semibold whitespace-nowrap text-foreground">{money(amountCents)}</span>
                                  </span>
                                )}
                              </span>
                              <span className="col-span-full row-start-2 flex min-w-0 items-center justify-between gap-2 @min-[36rem]/main:contents">
                                <CompactId value={refText} className="col-start-1 row-start-2" />
                                <span
                                  title={preciseDateTime(ts)}
                                  className="col-start-3 row-start-2 shrink-0 text-right text-[11px] @min-[36rem]/main:text-xs"
                                >
                                  {visibility === "IGNORED" && "忽略于 "}{compactDateTime(ts)}
                                </span>
                              </span>
                              {(scopeLabel || s.diag || row.ended) && (
                                <span className="col-span-full flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @min-[36rem]/main:col-span-1 @min-[36rem]/main:col-start-2 @min-[36rem]/main:row-span-2 @min-[36rem]/main:row-start-1 @min-[36rem]/main:flex-col @min-[36rem]/main:items-start">
                                  {scopeLabel && <span title={scopeLabel} className="max-w-full truncate">{scopeLabel}</span>}
                                  {s.diag && <span className="wrap-anywhere">{s.diag}</span>}
                                  {row.ended && <Badge variant="outline" className="text-xs">已结束</Badge>}
                                </span>
                              )}
                            </Button>
                          </div>
                          {canRestoreRow && (
                            <div className="flex justify-end border-t border-border/70 px-3.5 py-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busy}
                                onClick={() => void handleRestore(row)}
                              >
                                {busyKey === itemKey(row) ? (
                                  <Spinner data-icon="inline-start" aria-hidden="true" />
                                ) : (
                                  <EyeIcon data-icon="inline-start" aria-hidden="true" />
                                )}
                                恢复提醒
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}

                {(hasPrev || hasNext) && (
                  <div className="flex items-center justify-between px-1 pt-1 text-xs text-muted-foreground">
                    <span className="tabular-nums">第 {paging.pageIndex} 页</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!hasPrev || query.isFetching}
                        onClick={() => {
                          setSelected(new Set());
                          paging.goPrev();
                        }}
                      >
                        <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
                        上一页
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!hasNext || query.isFetching}
                        onClick={() => {
                          if (!nextCursor) return;
                          setSelected(new Set());
                          paging.goNext(nextCursor);
                        }}
                      >
                        下一页
                        <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

      <SelectionBar
        count={canSelect && !isPlaceholder ? selectedRows.length : 0}
        onClear={() => setSelected(new Set())}
        disabled={busy || isPlaceholder}
      >
        {visibility === "ACTIVE" ? (
          <Button
            type="button"
            size="sm"
            disabled={busy || isPlaceholder || selectedRows.length === 0}
            onClick={() => void handleIgnoreSelected()}
          >
            {busy ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
            )}
            忽略已选
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            disabled={busy || isPlaceholder || selectedRows.length === 0}
            onClick={() => void handleRestoreSelected()}
          >
            {busy ? (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            ) : (
              <EyeIcon data-icon="inline-start" aria-hidden="true" />
            )}
            恢复已选
          </Button>
        )}
      </SelectionBar>

      <ConfirmDialog
        open={ignoreAllOpen && !isPlaceholder}
        onOpenChange={setIgnoreAllOpen}
        title="忽略当前筛选的全部提醒"
        description={`${ignoreAllScopeParts.join(" · ")}${ignoreAllEstimate !== null ? `（共约 ${count(ignoreAllEstimate)} 条）` : `（本页 ${rows.length} 条${hasNext ? "，其他页也会忽略" : ""}）`}。只隐藏提醒，不改变订单、流水或异常状态，也不会停止重试。未结束的提醒可在「已忽略」中恢复。`}
        confirmLabel="确认全部忽略"
        destructive
        pending={busyKey === "batch-all"}
        onConfirm={handleIgnoreAll}
      />

      {/* Mobile item or a related record opened from the desktop inspector */}
      <DetailSheet
        open={mobileItem !== null && !isPlaceholder}
        onOpenChange={(open) => !open && setMobileSheetKey(null)}
        scrollResetKey={mobileSheetKey}
        title={mobileItem?.type === "LEDGER_CONFLICT" ? "账本冲突" : mobileItem ? itemSummary(mobileItem).title : splitItem ? itemSummary(splitItem).title : "待处理"}
        description={mobileItem && mobileItem.type !== "LEDGER_CONFLICT" ? itemRefText(mobileItem) : undefined}
        position={
          mobileIndex >= 0 ? { current: mobileIndex + 1, total: rows.length } : null
        }
        fullPageTo={detailPath}
        fullPageState={{ from: "work-items" }}
        hasPrev={!isPlaceholder && mobileIndex > 0}
        hasNext={!isPlaceholder && mobileIndex >= 0 && mobileIndex < rows.length - 1}
        onPrev={() => {
          if (!isPlaceholder && mobileIndex > 0) {
            lastMobileIndexRef.current = mobileIndex - 1;
            setMobileSheetKey(itemKey(rows[mobileIndex - 1]!));
          }
        }}
        onNext={() => {
          if (!isPlaceholder && mobileIndex >= 0 && mobileIndex < rows.length - 1) {
            lastMobileIndexRef.current = mobileIndex + 1;
            setMobileSheetKey(itemKey(rows[mobileIndex + 1]!));
          }
        }}
        footer={
          !demoReadOnly && mobileItem && !mobileItem.ended ? (
            visibility === "ACTIVE" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || isPlaceholder}
                onClick={() => void handleIgnoreSingle(mobileItem)}
              >
                {busy ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <EyeOffIcon data-icon="inline-start" aria-hidden="true" />
                )}
                忽略提醒
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || isPlaceholder}
                onClick={() => void handleRestore(mobileItem)}
              >
                {busy ? (
                  <Spinner data-icon="inline-start" aria-hidden="true" />
                ) : (
                  <EyeIcon data-icon="inline-start" aria-hidden="true" />
                )}
                恢复提醒
              </Button>
            )
          ) : undefined
        }
      >
        {mobileItem && !isPlaceholder && renderDetailContent(mobileItem)}
      </DetailSheet>
    </PageShell>
  );
}
