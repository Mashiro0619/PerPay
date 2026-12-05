import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";

export function CursorPagination({
  page,
  hasNext,
  pending,
  onPrevious,
  onNext,
  count,
  previousLabel = "上一页",
}: {
  page: number;
  hasNext: boolean;
  pending?: boolean;
  onPrevious: () => void;
  onNext: () => void;
  count: number;
  previousLabel?: string;
}) {
  if (page === 1 && !hasNext) {
    if (count <= 0) return null;
    return (
      <div className="flex items-center justify-between py-0.5 text-xs text-muted-foreground tabular-nums">
        <p role="status" aria-atomic="true">
          {pending ? "正在刷新列表…" : `已显示全部 ${count} 条`}
        </p>
      </div>
    );
  }
  return (
    <Pagination
      className="w-full flex-wrap items-center justify-between gap-3 py-1"
      aria-label="列表分页"
    >
      <p
        role="status"
        aria-atomic="true"
        className="text-xs text-muted-foreground tabular-nums"
      >
        {pending
          ? `第 ${page} 页…`
          : (
            <>
              <span className="md:hidden">第 {page} 页 · {count} 条</span>
              <span className="hidden md:inline">第 {page} 页 · 本页 {count} 条</span>
            </>
          )}
      </p>
      <PaginationContent className="gap-1.5 md:gap-2">
        <PaginationItem>
          <Button
            size="sm"
            variant="outline"
            aria-label={previousLabel}
            disabled={page <= 1 || pending}
            onClick={onPrevious}
            className="max-md:h-9 max-md:px-2.5"
          >
            <ChevronLeft data-icon="inline-start" />
            <span className="md:hidden">上一页</span>
            <span className="hidden md:inline">{previousLabel}</span>
          </Button>
        </PaginationItem>
        <PaginationItem>
          <Button
            size="sm"
            variant="outline"
            aria-label="下一页"
            disabled={!hasNext || pending}
            onClick={onNext}
            className="max-md:h-9 max-md:px-2.5"
          >
            下一页
            <ChevronRight data-icon="inline-end" />
          </Button>
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}
