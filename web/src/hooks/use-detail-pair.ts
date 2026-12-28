import { useQuery, useQueryClient } from "@tanstack/react-query";

type Read<T> = readonly [key: string, load: (signal: AbortSignal) => Promise<{ data: T }>];

export function useDetailPair<D, R>(
  scope: readonly [site: string | null, id: string, orderId?: string | null],
  [detailKey, readDetail]: Read<D>,
  [rowsKey, readRows]: Read<R[]>,
  keepPrevious: boolean,
) {
  const client = useQueryClient();
  const detail = useQuery<{ data: D; previousRows?: { data: R[] } }>({
    queryKey: [detailKey, ...scope],
    queryFn: ({ signal }) => readDetail(signal),
    placeholderData: (previous, query) => {
      if (!keepPrevious || !previous || !query || query.queryKey[1] !== scope[0]) return;
      // 连续切换时，两次读取最后成功的记录可能不同。占位列表只跟随屏幕上的详情。
      const previousRows = client.getQueryData<{ data: R[] }>([rowsKey, ...query.queryKey.slice(1)]);
      return { data: previous.data, previousRows };
    },
  });
  const rows = useQuery({
    queryKey: [rowsKey, ...scope],
    queryFn: ({ signal }) => readRows(signal),
  });

  if (!detail.isPlaceholderData) return [detail, rows] as const;
  const data = detail.data?.previousRows;
  return [detail, { data, isPending: !data, error: null, refetch: rows.refetch }] as const;
}
