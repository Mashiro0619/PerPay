import { useCallback, useState } from "react";

interface CursorState {
  owner: string;
  stack: string[];
}

/**
 * Shared keyset cursor pagination stack scoped by an `ownerKey` (JSON/stringified
 * filter/tab tuple). Whenever `ownerKey` changes, `cursor` resets synchronously to
 * `undefined` on the very first render — eliminating stale-cursor 422 flashes across
 * tab or filter switches without needing a cleanup `useEffect`.
 */
export function useCursorPagination(ownerKey: string) {
  const [state, setState] = useState<CursorState>({ owner: ownerKey, stack: [] });

  const stack = state.owner === ownerKey ? state.stack : [];
  const cursor = stack.at(-1);
  const pageIndex = stack.length + 1;
  const hasPrev = stack.length > 0;

  const goNext = useCallback(
    (nextCursor: string | null | undefined) => {
      if (!nextCursor) return;
      setState((prev) => {
        const base = prev.owner === ownerKey ? prev.stack : [];
        return { owner: ownerKey, stack: [...base, nextCursor] };
      });
    },
    [ownerKey],
  );

  const goPrev = useCallback(() => {
    setState((prev) => {
      const base = prev.owner === ownerKey ? prev.stack : [];
      if (base.length === 0) return prev;
      return { owner: ownerKey, stack: base.slice(0, -1) };
    });
  }, [ownerKey]);

  const reset = useCallback(() => {
    setState({ owner: ownerKey, stack: [] });
  }, [ownerKey]);

  return { cursor, pageIndex, hasPrev, goNext, goPrev, reset };
}
