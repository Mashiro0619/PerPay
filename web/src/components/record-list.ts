import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useListSearchParams } from "@/hooks/use-list-search-params";
import { usePagedList, type useCursorPagination } from "@/hooks/use-cursor-pagination";
import { serializeMultiSiteParam } from "@/lib/site-filter";
import { cursorPagination } from "./data-table";
import { useListDetailSheet } from "./detail-navigation";
import { normalizeDateRange, parseParam, toggleSortParams, useSiteFilter } from "./list-controls";

type Paging = ReturnType<typeof useCursorPagination>;
type Page<Row> = { data: readonly Row[]; page: { next_cursor?: string | null } };

// The URL owns the filter values. The request and the controls must use the same
// normalized range and sort, even when a bookmark supplies only one endpoint.
export function useRecordRoute<Sort extends string>(
  keys: readonly [Sort, ...Sort[]],
  defaults: Record<string, string>,
  orderParam: "dir" | "order" = "dir",
) {
  const url = useListSearchParams({ ...defaults, sort: keys[0], [orderParam]: "desc" });
  const { searchParams: params, searchRef, cancelPendingSearch } = url;
  const q = params.get("q") ?? "";
  const { from, to } = normalizeDateRange(params.get("from"), params.get("to"));
  const sortBy = parseParam(params.get("sort"), keys, keys[0]);
  const sortOrder = params.get(orderParam) === "asc" ? "asc" : "desc";

  function controls(paging: Paging, clearSelection?: () => void) {
    function patch(updates: Record<string, string | undefined>) {
      url.patchParams(updates);
      paging.reset();
      clearSelection?.();
    }
    function reset(...fields: string[]) {
      cancelPendingSearch();
      patch(Object.fromEntries(["q", ...fields].map((field) => [field, undefined])));
    }
    function onSortChange(key: string) {
      const changes = toggleSortParams(key, keys, sortBy, sortOrder, orderParam);
      if (changes) patch(changes);
    }
    return {
      patch,
      reset,
      search: { searchRef, value: q, onChange: (value: string) => patch({ q: value }) },
      date: { from, to, onChange: (from?: string, to?: string) => patch({ from, to }) },
      sort: { sortBy, sortOrder, onSortChange } as const,
    };
  }

  return {
    ...url,
    q,
    from,
    to,
    keyword: q.trim() ? { q: q.trim() } : {},
    sort: { sort_by: sortBy, sort_order: sortOrder } as const,
    controls,
  };
}

// Stale rows may remain visible to prevent a layout jump, but never own
// navigation, selection or the next cursor for a different request.
export function recordTable<Row>(
  query: UseQueryResult<Page<Row>>,
  paging: Paging,
  detail: {
    activeId: string | null;
    getRowId: (row: Row) => string;
    selectRow: (row: Row) => void;
  },
  cancelSearch: () => void,
  onNavigate?: () => void,
) {
  const { data, isPlaceholderData: stale } = query;
  return {
    rows: data?.data ?? [],
    getRowId: detail.getRowId,
    loading: query.isPending,
    error: query.error,
    onRetry: () => void query.refetch(),
    activeRowId: detail.activeId,
    isRowClickable: () => !stale,
    onRowClick(row: Row) {
      if (stale) return;
      cancelSearch();
      detail.selectRow(row);
    },
    pagination: cursorPagination(paging, stale ? null : data?.page.next_cursor, query.isFetching, onNavigate),
  };
}

export const variableHeightRows = {
  rowClassName: "h-auto",
  cellClassName: "h-auto py-2.5",
};

const pendingOrders: Page<never> = { data: [], page: {} };

export function useSitePage<const Filters extends object, Row>(
  name: "orders" | "notifications" | "work-items",
  siteId: string | null,
  filters: Filters,
  load: (site: string | null, query: Filters, signal: AbortSignal) => Promise<Page<Row>>,
) {
  const paging = usePagedList([name, siteId], filters);
  const query = useQuery({
    queryKey: paging.queryKey,
    queryFn: ({ signal }) => load(siteId, paging.params, signal),
    placeholderData: (previous, source) => {
      if (!previous || source?.queryKey[1] === siteId) return previous;
      // A workspace change must never relabel another site's rows. Keep order
      // exports disabled until the new scope has finished loading.
      return name === "orders" ? pendingOrders : undefined;
    },
  });
  return { query, paging };
}

export function useSiteRecords<Sort extends string, Where extends object, Row>(
  route: ReturnType<typeof useRecordRoute<Sort>>,
  siteId: string | null,
  options: {
    name: "orders" | "notifications";
    filters: (scope: { api_client_id?: string }) => Where;
    load: (site: string | null, query: Where & typeof route.sort, signal: AbortSignal) => Promise<Page<Row>>;
    getId: (row: Row) => string;
    clearSelection?: () => void;
  },
) {
  const sites = useSiteFilter(route.searchParams);
  const { q, keyword, from, to, sort } = route;
  const { paging, query } = useSitePage(options.name, siteId, {
    ...keyword,
    ...options.filters(!siteId && sites.queryParam ? { api_client_id: sites.queryParam } : {}),
    ...(from && to ? { created_from: from, created_to: to } : {}),
    ...sort,
    limit: 50,
  }, options.load);
  const detail = useListDetailSheet({
    rows: query.data?.data ?? [],
    getKey: options.getId,
    disabled: query.isPlaceholderData,
    resetOn: siteId,
  });
  const controls = route.controls(paging, options.clearSelection);
  return {
    ...controls,
    site: {
      values: sites.values,
      options: sites.options,
      onChange: (values: string[]) => controls.patch({ site: serializeMultiSiteParam(values) }),
    },
    filtered: Boolean(q || sites.values.length || from || to),
    owner: paging.owner,
    query,
    detail,
    table: {
      ...variableHeightRows,
      ...recordTable(query, paging, detail, route.cancelPendingSearch, options.clearSelection),
    },
  };
}
