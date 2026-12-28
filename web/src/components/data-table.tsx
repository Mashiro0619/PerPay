import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
  const shiftHeldRef = useRef(false);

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
  const visibleColumns = useMemo(
    () =>
      hiddenColumnIds
        ? columns.filter((col) => !hiddenColumnIds.has(col.id))
        : columns,
    [columns, hiddenColumnIds],
  );

  const selectable = Boolean(selectedIds && onSelectionChange);
  const selectableRowIds = useMemo(() => {
    if (!selectable) return [];
    return rows
      .filter((row) => (isRowSelectable ? isRowSelectable(row) : true))
      .map(getRowId);
  }, [rows, selectable, isRowSelectable, getRowId]);

  const selectAllLabel = isRowSelectable
    ? `全选本页可处理的 ${selectableRowIds.length} 条`
    : `全选当前页（${selectableRowIds.length}）`;
  const allSelected =
    selectable &&
    selectableRowIds.length > 0 &&
    selectableRowIds.every((id) => selectedIds!.has(id));
  const someSelected =
    selectable &&
    !allSelected &&
    selectableRowIds.some((id) => selectedIds!.has(id));

  const toggleAll = () => {
    if (!onSelectionChange || !selectedIds) return;
    const next = new Set(selectedIds);
    if (allSelected) {
      for (const id of selectableRowIds) next.delete(id);
    } else {
      for (const id of selectableRowIds) next.add(id);
    }
    onSelectionChange(next);
  };

  const toggleOne = (id: string) => {
    if (!onSelectionChange || !selectedIds) return;
    const next = new Set(selectedIds);
    const willSelect = !next.has(id);
    const anchor = lastSelectedIdRef.current;
    if (shiftHeldRef.current && anchor && anchor !== id) {
      const start = selectableRowIds.indexOf(anchor);
      const end = selectableRowIds.indexOf(id);
      if (start !== -1 && end !== -1) {
        const [lo, hi] = start < end ? [start, end] : [end, start];
        for (let i = lo; i <= hi; i += 1) {
          const itemId = selectableRowIds[i]!;
          if (willSelect) next.add(itemId);
          else next.delete(itemId);
        }
        shiftHeldRef.current = false;
        lastSelectedIdRef.current = id;
        onSelectionChange(next);
        return;
      }
    }
    shiftHeldRef.current = false;
    lastSelectedIdRef.current = id;
    if (willSelect) next.add(id);
    else next.delete(id);
    onSelectionChange(next);
  };

  const renderSortIcon = (key: string) => {
    if (sortBy !== key) {
      return (
        <ArrowUpDownIcon
          data-icon="inline-end"
          className="size-3 text-muted-foreground/60"
          aria-hidden="true"
        />
      );
    }
    return sortOrder === "asc" ? (
      <ArrowUpIcon data-icon="inline-end" className="size-3 text-foreground" aria-hidden="true" />
    ) : (
      <ArrowDownIcon data-icon="inline-end" className="size-3 text-foreground" aria-hidden="true" />
    );
  };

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

  const isFetching = Boolean(fetching ?? pagination?.loading);

  if (!loading && rows.length === 0) {
    const pagedEmpty = Boolean(pagination?.hasPrev);
    return (
      <div className={cn("flex flex-col gap-3", className)}>
        <div className="relative overflow-hidden rounded-lg border bg-card">
          {isFetching && (
            <div
              aria-hidden="true"
              className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
            />
          )}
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
      <div
        ref={tableContainerRef}
        className={cn(
          "relative overflow-hidden rounded-lg border bg-card",
          renderMobileCard && "hidden lg:block",
        )}
      >
        {isFetching && !loading && (
          <div
            aria-hidden="true"
            className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
          />
        )}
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
              {visibleColumns.map((col, idx) => {
                const isFirst = idx === 0 && !selectable;
                const isLast = idx === visibleColumns.length - 1;
                const alignCls =
                  col.align === "right"
                    ? "text-right"
                    : col.align === "center"
                      ? "text-center"
                      : "text-left";
                const sorted =
                  col.sortKey && sortBy === col.sortKey
                    ? sortOrder === "asc"
                      ? "ascending"
                      : "descending"
                    : undefined;
                return (
                  <TableHead
                    key={col.id}
                    aria-sort={sorted}
                    className={cn(
                      "h-10 px-3 text-xs font-medium text-muted-foreground",
                      isFirst && "pl-4",
                      isLast && "pr-4",
                      alignCls,
                      col.className,
                      col.headerClassName,
                    )}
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
                        {renderSortIcon(col.sortKey)}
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
                    {visibleColumns.map((col, cIdx) => (
                      <TableCell
                        key={col.id}
                        className={cn(
                          "h-12 px-3 py-0",
                          cIdx === 0 && !selectable && "pl-4",
                          cIdx === visibleColumns.length - 1 && "pr-4",
                          col.className,
                        )}
                      >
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
              : rows.map((row, rowIdx) => {
                  const id = getRowId(row);
                  const isActive = activeRowId === id;
                  const isChecked = selectable && selectedIds!.has(id);
                  const rowCanSelect = !isRowSelectable || isRowSelectable(row);
                  const rowClickable = Boolean(onRowClick && (!isRowClickable || isRowClickable(row)));

                  return (
                    <TableRow
                      key={id}
                      data-row-id={id}
                      data-state={isActive || isChecked ? "selected" : undefined}
                      tabIndex={rowClickable ? 0 : undefined}
                      onClick={
                        rowClickable
                          ? (event) => {
                              const sel = window.getSelection();
                              if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
                              const target = event.target as HTMLElement;
                              if (
                                target.closest(
                                  "button, a, [role='checkbox'], [role='menuitem'], [data-row-ignore]",
                                )
                              ) {
                                return;
                              }
                              onRowClick!(row, rowIdx);
                            }
                          : undefined
                      }
                      onKeyDown={
                        rowClickable
                          ? (event) => {
                              if (event.target !== event.currentTarget) return;
                              if (event.metaKey || event.ctrlKey || event.altKey) return;
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                onRowClick!(row, rowIdx);
                              } else if (event.key === "ArrowDown" || event.key.toLowerCase() === "j") {
                                const next = event.currentTarget.nextElementSibling as HTMLElement | null;
                                if (next?.tabIndex === 0) {
                                  event.preventDefault();
                                  next.focus();
                                }
                              } else if (event.key === "ArrowUp" || event.key.toLowerCase() === "k") {
                                const prev = event.currentTarget.previousElementSibling as HTMLElement | null;
                                if (prev?.tabIndex === 0) {
                                  event.preventDefault();
                                  prev.focus();
                                }
                              }
                            }
                          : undefined
                      }
                      className={cn(
                        "h-12 transition-colors",
                        rowClickable &&
                          "cursor-pointer focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isActive && "bg-muted/60",
                        rowClassName,
                      )}
                    >
                      {selectable && (
                        <TableCell
                          className="w-10 py-0 pl-4 pr-2"
                          onPointerDownCapture={(e) => {
                            shiftHeldRef.current = e.shiftKey;
                          }}
                        >
                          {rowCanSelect && (
                            <Checkbox
                              checked={Boolean(isChecked)}
                              onCheckedChange={() => toggleOne(id)}
                              aria-label={rowSelectionLabel?.(row) ?? "选择此行"}
                            />
                          )}
                        </TableCell>
                      )}
                      {visibleColumns.map((col, cIdx) => {
                        const isFirst = cIdx === 0 && !selectable;
                        const isLast = cIdx === visibleColumns.length - 1;
                        return (
                          <TableCell
                            key={col.id}
                            className={cn(
                              "h-12 px-3 py-0 align-middle whitespace-nowrap",
                              isFirst && "pl-4",
                              isLast && "pr-4",
                              col.align === "right" && "text-right tabular-nums",
                              col.align === "center" && "text-center",
                              cellClassName,
                              col.className,
                            )}
                          >
                            {col.cell(row)}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
          </TableBody>
        </Table>
      </div>

      {renderMobileCard && (
        <div className="relative flex flex-col divide-y overflow-hidden rounded-lg border bg-card lg:hidden">
          {isFetching && !loading && (
            <div
              aria-hidden="true"
              className="admin-progress-line pointer-events-none absolute inset-x-0 top-0 z-10 h-[2px]"
            />
          )}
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
            : rows.map((row, idx) => {
                const id = getRowId(row);
                const isActive = activeRowId === id;
                const isChecked = selectable && selectedIds!.has(id);
                const rowCanSelect = !isRowSelectable || isRowSelectable(row);
                const rowClickable = Boolean(onRowClick && (!isRowClickable || isRowClickable(row)));
                const mobileActions = renderMobileActions?.(row, idx);

                return (
                  <div
                    key={id}
                    data-state={isActive || isChecked ? "selected" : undefined}
                    className={cn(
                      "relative flex flex-col transition-colors",
                      (isActive || isChecked) && "bg-muted/50",
                    )}
                  >
                    <div className="flex items-stretch">
                      {selectable && (
                        <div className="flex w-9 shrink-0 items-start justify-center pt-3.5">
                          {rowCanSelect && (
                            <Checkbox
                              checked={Boolean(isChecked)}
                              onCheckedChange={() => toggleOne(id)}
                              aria-label={rowSelectionLabel?.(row) ?? "选择此记录"}
                            />
                          )}
                        </div>
                      )}
                      {rowClickable ? (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            const sel = window.getSelection();
                            if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
                            onRowClick!(row, idx);
                          }}
                          className={cn(
                            "flex h-auto min-w-0 flex-1 flex-col items-stretch justify-start rounded-none border-0 py-3 pr-3 text-left font-normal whitespace-normal hover:bg-muted/30 active:bg-muted/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            selectable ? "pl-0" : "pl-3",
                          )}
                        >
                          {renderMobileCard(row, idx)}
                        </Button>
                      ) : (
                        <div
                          className={cn(
                            "min-w-0 flex-1 py-3 pr-3",
                            selectable ? "pl-0" : "pl-3",
                          )}
                        >
                          {renderMobileCard(row, idx)}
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
