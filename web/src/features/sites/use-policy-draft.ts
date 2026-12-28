import type { SitePolicy } from "@/api/client";
import { normalizeSiteDisplay } from "@/features/checkout-studio/normalize-display";
import { useRevisionDraft } from "@/hooks/use-revision-draft";

type PolicyDocument = { policy: SitePolicy };
type Display = SitePolicy["display"];

function changed(a: unknown, b: unknown) {
  return a !== b && JSON.stringify(a) !== JSON.stringify(b);
}

function edited(draft: PolicyDocument, base: PolicyDocument) {
  if (draft === base) return false;
  // Editing the other fields shouldn't repeatedly serialize an unchanged inline logo.
  return changed(draft.policy.display, base.policy.display) || changed(withoutDisplay(draft), withoutDisplay(base));
}

function withDisplay<D extends PolicyDocument>(document: D, display: Display) {
  return { ...document, policy: { ...document.policy, display } };
}

function withoutDisplay({ policy: { display: _, ...policy }, ...fields }: PolicyDocument) {
  return { ...fields, policy };
}

/** Site and default settings each have one revision for the policy and its appearance. */
export function usePolicyDraft<S extends { revision: number }, D extends PolicyDocument>(
  source: S | undefined,
  select: (source: S) => D,
  studio: boolean,
) {
  const { state, sync, ...editor } = useRevisionDraft<S, D>(source, value => {
    const document = select(value);
    return withDisplay(document, normalizeSiteDisplay(document.policy.display));
  }, edited);
  if (!state) return null;
  const { draft, base } = state;
  const { display } = draft.policy;

  // A studio save writes the saved settings with only the edited display substituted.
  // Acknowledge only the submitted version. Later edits still belong to the user.
  function accept(saved: S) {
    sync(saved, (current, next) => {
      if (!studio) return current === draft ? next : current;
      return current.policy.display === display ? withDisplay(current, next.policy.display) : current;
    });
  }

  const setDisplay = (next: Display) => editor.patch(current => withDisplay(current, next));
  function studioProps(extraDirty = false) {
    const other = editor.dirty && changed(withoutDisplay(draft), withoutDisplay(base));
    return {
      orderPolicy: draft.policy.orders,
      value: display,
      dirty: editor.dirty && (!other || changed(display, base.policy.display)),
      otherDirty: extraDirty || other,
      onChange: setDisplay,
      onReset: () => setDisplay(base.policy.display),
    };
  }

  return {
    ...editor,
    ...state,
    accept,
    setDisplay,
    studioProps,
    payload: studio ? withDisplay(base, display) : draft,
  };
}
