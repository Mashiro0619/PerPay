import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  InboxIcon,
} from "lucide-react";
import { cn } from "cn";
import { beijingDate } from "../../../src/shared/created-dates";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { useCursorPagination } from "@/hooks/use-cursor-pagination";
import { useMediaQuery } from "@/hooks/use-mobile";
import { ErrorState } from "./error-state";
import { TOOLBAR_CONTROL_CLS } from "./page-toolbar";

export interface ColumnDef<T> {
  readonly id: string;
  readonly header: string;
  readonly cell: (row: T) => ReactNode;
  readonly align?: "left" | "right" | "center";
  readonly sortKey?: string;
  readonly hideable?: boolean;
  readonly defaultHidden?: boolean;
  readonly className?: string;
  readonly headerClassName?: string;
}

export interface CursorPaginationProps {
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly pageNumber: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onFirst?: () => void;
  readonly loading?: boolean;
  readonly countLabel?: string;
}

export function cursorPagination(
  paging: ReturnType<typeof useCursorPagination>,
  nextCursor: string | null | undefined,
  loading: boolean,
  onNavigate?: () => void,
): CursorPaginationProps {
  function move(action: () => void) {
    onNavigate?.();
    action();
  }
  return {
    hasPrev: paging.hasPrev,
    hasNext: Boolean(nextCursor),
    pageNumber: paging.pageIndex,
    loading,
    onFirst: () => move(paging.reset),
    onPrev: () => move(paging.goPrev),
    onNext: () => {
      if (nextCursor) move(() => paging.goNext(nextCursor));
    },
  };
}

type PreviousPages = Pick<CursorPaginationProps, "hasPrev" | "pageNumber" | "onPrev" | "onFirst" | "loading">;

export function PageButtons({ page, compact = false }: {
  page: CursorPaginationProps | PreviousPages;
  compact?: boolean;
}) {
  const buttonClass = compact ? undefined : "max-w-full flex-1 sm:flex-none";
  const canAdvance = "onNext" in page;
  return (
    <div className={compact ? "flex items-center gap-1.5" : "flex flex-wrap items-center gap-2 sm:gap-1.5"}>
      {!compact && page.onFirst && (!canAdvance || page.pageNumber > 2) && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-full shrink-0 @max-[14rem]/pager:flex-1"
          disabled={page.loading}
          onClick={page.onFirst}
        >
          首页
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={buttonClass}
        disabled={!page.hasPrev || page.loading}
        onClick={page.onPrev}
      >
        <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
        上一页
      </Button>
      {canAdvance && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={buttonClass}
          disabled={!page.hasNext || page.loading}
          onClick={page.onNext}
        >
          下一页
          <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

export function ErrorPaginationBar({ hasPrev, pageNumber, onPrev, onFirst, loading }: PreviousPages) {
  if (!hasPrev) return null;
  return (
    <div className="@container/pager flex flex-col gap-2.5 px-1 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <span className="tabular-nums">第 {pageNumber} 页</span>
      <PageButtons page={{ hasPrev, pageNumber, onPrev, onFirst, loading }} />
    </div>
  );
}

export function ColumnToggleButton<T>({
  columns,
  hiddenIds,
  onToggle,
}: {
  columns: readonly ColumnDef<T>[];
  hiddenIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  const toggleable = columns.filter((col) => col.hideable !== false);
  if (toggleable.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className={cn(TOOLBAR_CONTROL_CLS, "hidden bg-background px-2.5 lg:inline-flex")}
          />
        }
      >
        <Columns3Icon data-icon="inline-start" aria-hidden="true" />
        列
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuLabel>显示列</DropdownMenuLabel>
          {toggleable.map((col) => (
            <DropdownMenuCheckboxItem
              key={col.id}
              checked={!hiddenIds.has(col.id)}
              onCheckedChange={() => onToggle(col.id)}
            >
              {col.header}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function useHiddenColumns<T>(columns: readonly ColumnDef<T>[]) {
  const [hidden, setHidden] = useState<Set<string>>(
    () => new Set(columns.filter((c) => c.defaultHidden).map((c) => c.id)),
  );
  const toggle = (id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return { hidden, toggle };
}

/**
 * Compact desktop data table (`>= lg`, official shadcn style) paired with a
 * clean card list on `< lg` tablet/mobile viewports. Supports Shift-click range
 * selection, `ArrowUp`/`ArrowDown` focused row stepping, and active-row sync.
 */
interface DataTableProps<T> {
  rows: readonly T[];
  columns: readonly ColumnDef<T>[];
  getRowId: (row: T) => string;
  hiddenColumnIds?: ReadonlySet<string>;
  loading?: boolean;
  fetching?: boolean;
  skeletonRows?: number;
  activeRowId?: string | null;
  onRowClick?: (row: T, index: number) => void;
  isRowClickable?: (row: T) => boolean;
  renderMobileCard?: (row: T, index: number) => ReactNode;
  renderMobileActions?: (row: T, index: number) => ReactNode;
  selectedIds?: ReadonlySet<string>;
  onSelectionChange?: (next: Set<string>) => void;
  isRowSelectable?: (row: T) => boolean;
  rowSelectionLabel?: (row: T) => string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  onSortChange?: (sortKey: string) => void;
  pagination?: CursorPaginationProps;
  footerSummary?: ReactNode;
  showSinglePageCount?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  onResetFilters?: () => void;
  error?: unknown;
  onRetry?: () => void;
  tableLabel: string;
  rowClassName?: string;
  cellClassName?: string;
  className?: string;
}

export function DataTable<T>(props: DataTableProps<T>) {
  const { error, onRetry, rows, pagination } = props;
  return (
    <>
      {error ? <ErrorState error={error} onRetry={onRetry} /> : null}
      {error && rows.length === 0
        ? pagination && <ErrorPaginationBar {...pagination} />
        : <TableRows {...props} />}
    </>
  );
}

const ROW_CONTROLS = "button, a, [role='checkbox'], [role='menuitem'], [data-row-ignore]";

function handleRowKey(event: KeyboardEvent<HTMLTableRowElement>, open: () => void) {
  if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
  const { key, currentTarget } = event;
  if (key === "Enter" || key === " ") {
    event.preventDefault();
    open();
    return;
  }

  let sibling: Element | null;
  if (key === "ArrowDown" || key.toLowerCase() === "j") sibling = currentTarget.nextElementSibling;
  else if (key === "ArrowUp" || key.toLowerCase() === "k") sibling = currentTarget.previousElementSibling;
  else return;
  if (sibling instanceof HTMLElement && sibling.tabIndex === 0) {
    event.preventDefault();
    sibling.focus();
  }
}

function TableRows<T>({
  rows,
  columns,
  getRowId,
  hiddenColumnIds,
  loading = false,
  fetching,
  skeletonRows = 6,
  activeRowId,
  onRowClick,
  isRowClickable,
  renderMobileCard,
  renderMobileActions,
  selectedIds,
  onSelectionChange,
  isRowSelectable,
  rowSelectionLabel,
  sortBy,
  sortOrder,
  onSortChange,
  pagination,
  footerSummary,
  showSinglePageCount = false,
  emptyTitle = "暂无记录",
  emptyDescription,
  onResetFilters,
  tableLabel,
  rowClassName,
  cellClassName,
  className,
}: DataTableProps<T>) {
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);

  // Match lg. Mount a view on first use and keep it across resizes so scrolling,
  // expanded file details and focus targets survive a round trip.
  const layout = useMediaQuery("(width < 64rem)") && renderMobileCard ? "cards" : "table";
  const [mounted, setMounted] = useState<"table" | "cards" | "both">(layout);
  if (mounted !== "both" && mounted !== layout) setMounted("both");
  const withTable = mounted !== "cards";
  const renderCard = mounted !== "table" ? renderMobileCard : undefined;

  // Keep active row in view when stepping via DetailSheet J/K shortcuts.
  useEffect(() => {
    if (!activeRowId || !tableContainerRef.current) return;
    const rowsEls = tableContainerRef.current.querySelectorAll<HTMLElement>("tbody tr[data-row-id]");
    for (const el of rowsEls) {
      if (el.dataset.rowId === activeRowId) {
        el.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }, [activeRowId]);

  const selectable = Boolean(selectedIds && onSelectionChange);
  const visibleColumns = useMemo(() => {
    if (!withTable) return [];
    const visible = hiddenColumnIds ? columns.filter(col => !hiddenColumnIds.has(col.id)) : columns;
    return visible.map((col, index) => {
      const padding = [index === 0 && !selectable && "pl-4", index === visible.length - 1 && "pr-4"];
      const align = col.align === "right" ? "text-right" : col.align === "center" ? "text-center" : "text-left";
      return {
        col,
        header: cn("h-10 px-3 text-xs font-medium text-muted-foreground", padding, align, col.className, col.headerClassName),
        cell: loading
          ? cn("h-12 px-3 py-0", padding, col.className)
          : cn(
              "h-12 px-3 py-0 align-middle whitespace-nowrap",
              padding,
              col.align === "right" && "text-right tabular-nums",
              col.align === "center" && "text-center",
              cellClassName,
              col.className,
            ),
      };
    });
  }, [columns, hiddenColumnIds, selectable, loading, cellClassName, withTable]);

  // Row selection reuses cell contents. Relative dates must still change at Beijing midnight.
  const today = beijingDate();
  const cells = useMemo(() => {
    if (loading || !visibleColumns.length) return [];
    return rows.map(row => visibleColumns.map(({ col, cell }) => (
      <TableCell key={col.id} className={cell}>
        {col.cell(row)}
      </TableCell>
    )));
  }, [loading, rows, visibleColumns, today]);

  const cards = useMemo(
    () => !loading && renderCard ? rows.map((row, i) => renderCard(row, i)) : [],
    [loading, renderCard, rows, today],
  );

  const selectableRowIds: string[] = [];
  function setSelected(ids: readonly string[], checked: boolean) {
    if (!onSelectionChange || !selectedIds) return;
    const next = new Set(selectedIds);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onSelectionChange(next);
  }

  function toggleOne(id: string, range: boolean) {
    const anchor = lastSelectedIdRef.current;
    const start = range && anchor ? selectableRowIds.indexOf(anchor) : -1;
    const end = start < 0 ? -1 : selectableRowIds.indexOf(id);
    lastSelectedIdRef.current = id;
    const ids = end < 0 ? [id] : selectableRowIds.slice(Math.min(start, end), Math.max(start, end) + 1);
    setSelected(ids, !selectedIds?.has(id));
  }

  // Share row identity, eligibility and range selection across layouts.
  const items = rows.map((row, index) => {
    const id = getRowId(row);
    const active = id === activeRowId;
    const checked = selectable && selectedIds!.has(id);
    const canSelect = selectable && (!isRowSelectable || isRowSelectable(row));
    if (canSelect) selectableRowIds.push(id);
    const label = canSelect && !loading ? rowSelectionLabel?.(row) : undefined;
    const checkbox = (desktop: boolean) => canSelect && (
      <Checkbox
        checked={checked}
        aria-label={label ?? (desktop ? "选择此行" : "选择此记录")}
        onCheckedChange={(_, { event }) => toggleOne(id, desktop && event instanceof MouseEvent && event.shiftKey)}
      />
    );

    const open = !loading && onRowClick && (!isRowClickable || isRowClickable(row))
      ? () => onRowClick(row, index)
      : undefined;
    const click = open && (() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.toString()) open();
    });
    return { row, index, id, active, selected: active || checked, checkbox, open, click };
  });

  const selectAllLabel = isRowSelectable
    ? `全选本页可处理的 ${selectableRowIds.length} 条`
    : `全选当前页（${selectableRowIds.length}）`;
  const allSelected = selectableRowIds.length > 0 && selectableRowIds.every(id => selectedIds!.has(id));
  const someSelected = !allSelected && selectableRowIds.some(id => selectedIds!.has(id));
  const toggleAll = () => setSelected(selectableRowIds, !allSelected);

  const renderPagination = () => {
    const hasNav = Boolean(pagination && (pagination.hasPrev || pagination.hasNext));
    const hasCount = Boolean(
      pagination?.countLabel ||
        footerSummary ||
        (showSinglePageCount && !loading && rows.length > 0 && pagination),
    );
    if (!hasNav && !hasCount) return null;
    const labelText =
      pagination?.countLabel ??
      (hasNav
        ? `第 ${pagination!.pageNumber} 页 · 当前显示 ${rows.length} 条`
        : `当前显示 ${rows.length} 条`);
    return (
      <div className="@container/pager flex flex-col gap-2.5 px-1 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <span>{labelText}</span>
          {footerSummary && <span>{footerSummary}</span>}
        </div>
        {hasNav && pagination && <PageButtons page={pagination} />}
      </div>
    );
  };

  const progress = !loading && (fetching ?? pagination?.loading) && (
    <div aria-hidden="true" className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]" />
  );

  if (!loading && rows.length === 0) {
    const pagedEmpty = Boolean(pagination?.hasPrev);
    return (
      <div className={cn("flex flex-col gap-3", className)}>
        <div className="relative overflow-hidden rounded-lg border bg-card">
          {progress}
          <Empty className="min-h-56 border-0 py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>{pagedEmpty ? "当前页已无记录" : emptyTitle}</EmptyTitle>
              {!pagedEmpty && emptyDescription && <EmptyDescription>{emptyDescription}</EmptyDescription>}
            </EmptyHeader>
            {pagedEmpty && pagination ? (
              <EmptyContent className="flex flex-row flex-wrap items-center justify-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={pagination.onPrev}>
                  返回上一页
                </Button>
                {pagination.onFirst && pagination.pageNumber > 2 && (
                  <Button type="button" variant="ghost" size="sm" onClick={pagination.onFirst}>
                    回到首页
                  </Button>
                )}
              </EmptyContent>
            ) : (
              onResetFilters && (
                <EmptyContent>
                  <Button type="button" variant="outline" size="sm" onClick={onResetFilters}>
                    重置筛选
                  </Button>
                </EmptyContent>
              )
            )}
          </Empty>
        </div>
        {renderPagination()}
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {withTable && (
        <div
          ref={tableContainerRef}
          className={cn(
            "relative overflow-hidden rounded-lg border bg-card",
            renderMobileCard && "hidden lg:block",
          )}
        >
          {progress}
          <Table containerLabel={tableLabel}>
            <TableHeader className="bg-muted">
              <TableRow className="hover:bg-transparent">
                {selectable && (
                  <TableHead className="w-10 pl-4 pr-2!">
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected}
                      disabled={loading || selectableRowIds.length === 0}
                      onCheckedChange={toggleAll}
                      aria-label={selectAllLabel}
                      title={selectAllLabel}
                    />
                  </TableHead>
                )}
                {visibleColumns.map(({ col, header }) => {
                  const sorted = col.sortKey && col.sortKey === sortBy
                    ? sortOrder === "asc" ? "ascending" : "descending"
                    : undefined;
                  const Icon = !sorted ? ArrowUpDownIcon : sorted === "ascending" ? ArrowUpIcon : ArrowDownIcon;
                  return (
                    <TableHead
                      key={col.id}
                      aria-sort={sorted}
                      className={header}
                    >
                      {col.sortKey && onSortChange ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => onSortChange(col.sortKey!)}
                          className={cn(
                            "-mx-1.5 h-7 gap-1 px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground",
                            col.align === "right" && "ml-auto flex-row-reverse",
                          )}
                        >
                          {col.header}
                          <Icon
                            data-icon="inline-end"
                            className={sorted ? "size-3 text-foreground" : "size-3 text-muted-foreground/60"}
                            aria-hidden="true"
                          />
                        </Button>
                      ) : (
                        col.header
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading
                ? Array.from({ length: skeletonRows }).map((_, rIdx) => (
                    <TableRow key={`sk-${rIdx}`} className="h-12 hover:bg-transparent">
                      {selectable && (
                        <TableCell className="w-10 pl-4 pr-2">
                          <Skeleton className="size-4 rounded" />
                        </TableCell>
                      )}
                      {visibleColumns.map(({ col, cell }, cIdx) => (
                        <TableCell key={col.id} className={cell}>
                          <Skeleton
                            className={cn(
                              "h-4",
                              col.align === "right" ? "ml-auto w-20" : cIdx === 0 ? "w-36" : "w-24",
                            )}
                          />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                : items.map(({ index, id, active, selected, checkbox, open, click }) => (
                    <TableRow
                      key={id}
                      data-row-id={id}
                      data-state={selected ? "selected" : undefined}
                      tabIndex={open ? 0 : undefined}
                      onClick={click && (event => {
                        if (!(event.target as Element).closest(ROW_CONTROLS)) click();
                      })}
                      onKeyDown={open && (event => handleRowKey(event, open))}
                      className={cn(
                        "h-12 transition-colors",
                        open &&
                          "cursor-pointer focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active && "bg-muted/60",
                        rowClassName,
                      )}
                    >
                      {selectable && (
                        <TableCell className="w-10 py-0 pl-4 pr-2">{checkbox(true)}</TableCell>
                      )}
                      {cells[index]}
                    </TableRow>
                  ))}
            </TableBody>
          </Table>
        </div>
      )}

      {renderCard && (
        <div className="relative flex flex-col divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
          {progress}
          {!loading && selectable && selectableRowIds.length > 0 && (
            <div className="flex items-center justify-between gap-2 bg-muted/30 px-2.5 text-xs text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-2 py-2 select-none">
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onCheckedChange={toggleAll}
                  aria-label={selectAllLabel}
                />
                <span className="tabular-nums">{selectAllLabel}</span>
              </label>
              {selectedIds && selectedIds.size > 0 && (
                <span className="font-medium text-foreground tabular-nums">
                  已选 {selectedIds.size} 项
                </span>
              )}
            </div>
          )}
          {loading
            ? Array.from({ length: Math.min(skeletonRows, 4) }).map((_, idx) => (
                <div
                  key={`msk-${idx}`}
                  className="flex flex-col gap-2 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-4 w-36" />
                    <Skeleton className="h-4 w-16" />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="h-3.5 w-28" />
                  </div>
                </div>
              ))
            : items.map(({ row, index, id, selected, checkbox, click }) => {
                const mobileActions = renderMobileActions?.(row, index);
                const card = cards[index];

                return (
                  <div
                    key={id}
                    data-state={selected ? "selected" : undefined}
                    className={cn(
                      "relative flex flex-col transition-colors",
                      selected && "bg-muted/50",
                    )}
                  >
                    <div className="flex items-stretch">
                      {selectable && (
                        <div className="flex w-9 shrink-0 items-start justify-center pt-3.5">
                          {checkbox(false)}
                        </div>
                      )}
                      {click ? (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={click}
                          className={cn(
                            "flex h-auto min-w-0 flex-1 flex-col items-stretch justify-start rounded-none border-0 py-3 pr-3 text-left font-normal whitespace-normal hover:bg-muted/30 active:bg-muted/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            selectable ? "pl-0" : "pl-3",
                          )}
                        >
                          {card}
                        </Button>
                      ) : (
                        <div
                          className={cn(
                            "min-w-0 flex-1 py-3 pr-3",
                            selectable ? "pl-0" : "pl-3",
                          )}
                        >
                          {card}
                        </div>
                      )}
                    </div>
                    {mobileActions}
                  </div>
                );
              })}
        </div>
      )}

      {/* Cursor pagination bar */}
      {renderPagination()}
    </div>
  );
}
