import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SiteCheckoutDisplay } from "../../../../src/shared/checkout-display";
import { isResolvedCheckoutLocale, type ResolvedCheckoutLocale } from "../../../../src/shared/checkout-i18n";
import type { CheckoutStudioTarget } from "../../checkout/studio-preview-protocol";
import { normalizeSiteDisplay } from "./normalize-display";
import type { StudioDraftField } from "./studio-targets";

const MAX_HISTORY = 40;
const HISTORY_COALESCE_MS = 600;
type Display = SiteCheckoutDisplay;
export type StudioInput = Parameters<typeof normalizeSiteDisplay>[0];

interface LocalEdits {
  drafts: Partial<Record<StudioDraftField, string>>;
  logoFile: File | null;
  lastPreset: string | null;
  discardOpen: boolean;
  activeTarget: CheckoutStudioTarget | null;
  previewTheme: { value: Display["checkout_theme_mode"] };
  previewLocale: { value: ResolvedCheckoutLocale };
}

interface Session extends LocalEdits, History {
  owner: string;
  source: StudioInput;
  display: Display;
}

interface History {
  past: Display[];
  future: Display[];
  typing?: { at: number; keys: string };
}

const RESET_EDITS = {
  past: [], future: [], typing: undefined, drafts: {},
  logoFile: null, lastPreset: null, discardOpen: false,
};

// A parent can replace the settings without unmounting the editor. Only a
// change to the corresponding saved value should displace an unfinished input.
function receive(owner: string, source: StudioInput, previous?: Session): Session {
  const display = normalizeSiteDisplay(source);
  const { checkout_locale: locale, checkout_theme_mode: theme } = display;
  const previewLocale = isResolvedCheckoutLocale(locale) && locale !== previous?.display.checkout_locale
    ? { value: locale } : previous?.previewLocale ?? { value: "zh-CN" as const };
  const previewTheme = owner === previous?.owner && theme === previous.display.checkout_theme_mode
    ? previous.previewTheme : { value: theme };
  if (!previous || previous.owner !== owner) {
    return { ...RESET_EDITS, owner, source, display, activeTarget: null, previewTheme, previewLocale };
  }
  const drafts = { ...previous.drafts };
  for (const key of Object.keys(drafts) as StudioDraftField[]) {
    if (display[key] !== previous.display[key]) delete drafts[key];
  }
  return { ...previous, source, display, drafts, previewTheme, previewLocale };
}

function changedKeys(display: Display, updates: Partial<Display>) {
  const changed = [];
  for (const key of Object.keys(updates) as (keyof Display)[]) {
    const previous = display[key];
    const next = updates[key];
    if (previous === next) continue;
    if (typeof previous === "object" && JSON.stringify(previous) === JSON.stringify(next)) continue;
    changed.push(key);
  }
  return changed.sort().join(",");
}

export function useStudioSession(owner: string, value: StudioInput, onChange: (next: Display) => void) {
  const [previous, setSession] = useState(() => receive(owner, value));
  const session = owner === previous.owner && value === previous.source
    ? previous : receive(owner, value, previous);
  if (session !== previous) setSession(session);

  // Two shortcuts can arrive before React renders. Each command must start
  // from the result of the previous one, including any uncommitted draft.
  const cursor = useRef(session);
  useLayoutEffect(() => { cursor.current = session; }, [session]);
  const replace = useCallback((next: Session) => {
    cursor.current = next;
    setSession(next);
  }, []);
  const edit = useCallback((changes: Partial<LocalEdits>) => {
    const current = cursor.current;
    const keys = Object.keys(changes) as (keyof LocalEdits)[];
    if (keys.some((key) => current[key] !== changes[key])) replace({ ...current, ...changes });
  }, [replace]);

  // Choosing the same mode or preset again also clears a manual preview override.
  function resetPreviewTheme(changes: Partial<LocalEdits> = {}) {
    edit({ ...changes, previewTheme: { value: cursor.current.display.checkout_theme_mode } });
  }

  function stage(field: StudioDraftField, text: string, normalized?: string | null) {
    const { display, drafts } = cursor.current;
    // Publishing a changed value already retires the draft in receive().
    if (normalized !== undefined && normalized !== display[field]) {
      patch({ [field]: normalized });
    } else if (text !== (drafts[field] ?? display[field] ?? "")) {
      edit({ drafts: { ...drafts, [field]: text } });
    }
  }

  function publish(next: Display, history: History & { drafts?: LocalEdits["drafts"] }) {
    replace({ ...receive(owner, next, cursor.current), ...history });
    onChange(next);
  }

  function commit(next: Display, coalesce: boolean, updates: Partial<Display> = next) {
    const { display, past, typing } = cursor.current;
    const keys = changedKeys(display, updates);
    if (!keys) return;
    const at = Date.now();
    const group = coalesce && typing?.keys === keys && at - typing.at < HISTORY_COALESCE_MS;
    publish(next, {
      past: group ? past : [...past.slice(1 - MAX_HISTORY), display],
      future: [],
      typing: coalesce ? { at, keys } : undefined,
    });
  }

  function patch(updates: Partial<Display>, { coalesce = true } = {}) {
    commit({ ...cursor.current.display, ...updates }, coalesce, updates);
  }

  function applySnapshot(next: Display) {
    commit(next, false);
    edit({ drafts: {} });
  }

  function step(action: "undo" | "redo") {
    const { past, future, display } = cursor.current;
    const undo = action === "undo";
    const next = (undo ? past : future).at(-1);
    if (!next) return false;
    publish(next, {
      past: undo ? past.slice(0, -1) : [...past, display],
      future: undo ? [...future, display] : future.slice(0, -1),
      typing: undefined,
      drafts: {},
    });
    return true;
  }

  function discard() {
    replace({ ...cursor.current, ...RESET_EDITS });
  }

  return { session, edit, resetPreviewTheme, stage, patch, applySnapshot, step, discard };
}
