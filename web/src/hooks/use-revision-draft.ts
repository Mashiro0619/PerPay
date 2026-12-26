import { useEffect, useState } from "react";

export function useRevisionDraft<S extends { revision: number }, D>(
  data: S | undefined,
  read: (source: S) => D,
  isDirty: (draft: D, base: D) => boolean,
) {
  function snapshot(source: S) {
    const draft = read(source);
    return { draft, base: structuredClone(draft), revision: source.revision };
  }

  const [state, setState] = useState(() => (data ? snapshot(data) : null));
  // Seed on first render with data, before a switch or an error placeholder can flash.
  if (data && !state) setState(snapshot(data));
  const dirty = state !== null && isDirty(state.draft, state.base);

  // A new server revision may refresh a clean form. Never rebase unsaved changes.
  useEffect(() => {
    if (data && !dirty && state?.revision !== data.revision) setState(snapshot(data));
  }, [data?.revision]);

  function patch(changes: Partial<D>) {
    setState((prev) => prev && { ...prev, draft: { ...prev.draft, ...changes } });
  }

  function sync(source: S, merge?: (current: D, saved: D) => D) {
    const next = snapshot(source);
    setState((prev) => prev && merge ? { ...next, draft: merge(prev.draft, next.draft) } : next);
  }

  function setRevision(revision: number) {
    setState((prev) => prev && { ...prev, revision });
  }

  return { state, dirty, patch, sync, setRevision };
}
