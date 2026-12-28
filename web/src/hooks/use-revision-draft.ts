import { useRef, useState } from "react";

export function useRevisionDraft<S extends { revision: number }, D extends object>(
  data: S | undefined,
  read: (source: S) => D,
  isDirty: (draft: D, base: D) => boolean,
) {
  function snapshot(source: S) {
    const draft = read(source);
    // Edits replace the affected fields, so the saved value is shared until the first patch.
    return { draft, base: draft, revision: source.revision };
  }

  const [previous, setState] = useState(() => (data ? snapshot(data) : null));
  // An edit owns its base revision until saved or undone. A missing source clears local data.
  const dirty = !!data && !!previous && isDirty(previous.draft, previous.base);
  const state = !data ? null
    : !previous || (!dirty && data.revision > previous.revision) ? snapshot(data)
    : previous;
  if (state !== previous) setState(state);

  function patch(changes: Partial<D> | ((current: D) => D)) {
    setState((prev) => prev && {
      ...prev,
      draft: typeof changes === "function" ? changes(prev.draft) : { ...prev.draft, ...changes },
    });
  }

  function sync(source: S, merge?: (current: D, saved: D) => D) {
    const next = snapshot(source);
    setState((prev) => {
      if (!prev || prev.revision > next.revision) return prev;
      return merge ? { ...next, draft: merge(prev.draft, next.draft) } : next;
    });
  }

  function reset() {
    setState((prev) => prev && { ...prev, draft: prev.base });
  }

  // A metadata-only write can advance a dirty draft only from its own revision.
  function advanceRevision(from: number, to: number) {
    setState((prev) => prev && prev.revision === from && to > from && isDirty(prev.draft, prev.base)
      ? { ...prev, revision: to }
      : prev);
  }

  return { state, dirty, patch, sync, reset, advanceRevision };
}

/** One save per editor, including a form that updates more than one revision. */
export function useDraftSave() {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);

  async function save(write: () => Promise<void>, onError?: (error: unknown) => void | Promise<void>) {
    // The shortcut and the button can fire before React disables the save bar.
    if (pending.current) return false;
    pending.current = true;
    setSaving(true);
    try {
      await write();
      return true;
    } catch (error) {
      if (!onError) throw error;
      await onError(error);
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { saving, save };
}
