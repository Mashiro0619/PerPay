import { useState } from "react";

interface CursorPage {
  owner: string;
  cursor: string;
  index: number;
  previous?: CursorPage;
}

export function useCursorPagination(owner: string) {
  const [page, setPage] = useState<CursorPage>();
  // Forget the old history before querying, even if the user later restores the same filters.
  const current = page?.owner === owner ? page : undefined;
  if (page && !current) setPage(undefined);

  function move(next: (active?: CursorPage) => CursorPage | undefined) {
    setPage((active) => active && active.owner !== owner ? active : next(active));
  }

  return {
    cursor: current?.cursor,
    pageIndex: current?.index ?? 1,
    hasPrev: Boolean(current),
    goNext(cursor: string | null | undefined) {
      if (!cursor) return;
      move((previous) => ({
        owner: previous?.owner ?? owner,
        cursor,
        index: (previous?.index ?? 1) + 1,
        previous,
      }));
    },
    goPrev: () => move((active) => active?.previous),
    reset: () => move(() => undefined),
  };
}

// The cache and the pagination history must follow the same site and request filters.
export function usePagedList<const T extends object>(scope: readonly unknown[], filters: T) {
  const key = [...scope, filters];
  const owner = JSON.stringify(key);
  const paging = useCursorPagination(owner);
  return {
    ...paging,
    owner,
    queryKey: [...key, paging.cursor ?? null],
    params: paging.cursor ? { ...filters, cursor: paging.cursor } : filters,
  };
}
