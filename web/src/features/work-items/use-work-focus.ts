import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { AdminWorkItem } from "@/api/client";
import { useDetailSelection, useRelatedDetails } from "@/components/detail-navigation";
import { shortcutBlocked, useWindowShortcut } from "@/hooks/use-window-shortcut";
import { workItemDetailPath } from "@/lib/scope";

function isEditableElement(target: EventTarget | null): boolean {
  if (shortcutBlocked("all")) return true;
  if (!(target instanceof Element)) return false;
  return (target instanceof HTMLElement && target.isContentEditable) ||
    Boolean(target.closest(
      "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='combobox'], [role='listbox'], [role='menu'], [data-slot='select-trigger']",
    ));
}

type Position = {
  page: string;
  splitKey: string | null;
  splitIndex: number;
  sheetIndex: number;
};

type Row = { key: string; row: AdminWorkItem; enabled: boolean };

// The router owns the sheet key, including while a related record is on top.
// Remember indexes only as fallbacks when a refresh removes the current row.
function resolveFocus<Row extends { key: string }>(
  queue: readonly Row[], position: Position, page: string, sheetKey: string | null, wide: boolean, ready: boolean,
) {
  const key = sheetKey ?? position.splitKey;
  const found = key ? queue.findIndex(entry => entry.key === key) : -1;
  const samePage = position.page === page;
  const fallback = samePage && key ? (sheetKey ? position.sheetIndex : position.splitIndex) : 0;
  const index = found >= 0 ? found : Math.min(fallback, queue.length - 1);
  const active = queue[index];
  const resolvedKey = active?.key ?? null;

  let next = samePage ? position : { ...position, page, splitIndex: 0, sheetIndex: 0 };
  let redirect: string | null | undefined;
  if (ready) {
    if (!resolvedKey || wide) {
      if (sheetKey) redirect = null;
      const splitIndex = active ? index : 0;
      if (next.splitKey !== resolvedKey || next.splitIndex !== splitIndex) {
        next = { ...next, splitKey: resolvedKey, splitIndex };
      }
    } else if (sheetKey) {
      if (sheetKey !== resolvedKey) redirect = resolvedKey;
      if (next.sheetIndex !== index) next = { ...next, sheetIndex: index };
    }
  }
  return { active, index, next, redirect };
}

export function useWorkFocus<Entry extends Row>({
  queue, page, siteId, isDesktopSplit, isPlaceholder, pending, demoReadOnly, cancelPendingSearch, toggleOne, toggleReminder,
}: {
  queue: readonly Entry[];
  page: string;
  siteId: string | null;
  isDesktopSplit: boolean;
  isPlaceholder: boolean;
  pending: boolean;
  demoReadOnly: boolean;
  cancelPendingSearch: () => void;
  toggleOne: (key: string) => void;
  toggleReminder: (row: AdminWorkItem) => void;
}) {
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const [mobileSheetKey, setMobileSheetKey] = useDetailSelection();
  const relatedOpen = useRelatedDetails().length > 0;
  const [position, setPosition] = useState<Position>({ page, splitKey: null, splitIndex: 0, sheetIndex: 0 });
  const { active: current, index, next, redirect } = resolveFocus(
    queue, position, page, mobileSheetKey, isDesktopSplit, !isPlaceholder && !pending && !relatedOpen,
  );

  // A linked drawer must return to the record that opened it. Keep that
  // parent for this page only, then advance after the last child closes.
  const last = useRef<{ page: string; entry: Entry } | null>(null);
  useLayoutEffect(() => {
    if (!relatedOpen && !isPlaceholder && !pending) {
      last.current = current ? { page, entry: current } : null;
    } else if (last.current?.page !== page) {
      last.current = null;
    }
  }, [relatedOpen, isPlaceholder, pending, page, current]);
  const parent = relatedOpen && last.current?.page === page ? last.current.entry : null;
  const pinned = parent && parent.key === (mobileSheetKey ?? position.splitKey) && parent.key !== current?.key;
  const active = pinned ? parent : current;
  const activeIndex = pinned ? -1 : index;
  const resolvedKey = active?.key ?? null;
  const mobile = mobileSheetKey ? active ?? null : null;
  const split = isDesktopSplit && !mobileSheetKey ? active : null;

  // Preserve the rail across layout changes, but never across an empty result.
  const railScroll = useRef(0);
  const restoreRail = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.scrollTop = railScroll.current;
    return () => { railScroll.current = node.scrollTop; };
  }, []);
  const queueRailRef = useRef<HTMLDivElement | null>(null);
  const inspectorBodyRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollActiveRef = useRef(false);

  const closing = useRef<string | null>(null);
  function closeSheet() {
    if (!mobileSheetKey || closing.current === locationKey) return;
    closing.current = locationKey;
    setMobileSheetKey(null);
  }
  const reconcileHistory = useEffectEvent((target: string | null) => {
    if (target === null) closeSheet();
    else if (closing.current !== locationKey) setMobileSheetKey(target);
  });
  useEffect(() => {
    if (!resolvedKey) railScroll.current = 0;
    if (next.splitKey && (redirect === null || (position.splitKey && position.splitKey !== next.splitKey))) {
      shouldScrollActiveRef.current = true;
    }
    if (position !== next) setPosition(next);
    // A back navigation can outlive multiple layout changes.
    if (closing.current !== locationKey) closing.current = null;
    if (redirect !== undefined) reconcileHistory(redirect);
  }, [position, next, resolvedKey, redirect, locationKey]);

  function selectAt(index: number, source: "row" | "step" = "step") {
    const entry = queue[index];
    if (isPlaceholder || !entry) return;
    if (source === "row") cancelPendingSearch();
    if (isDesktopSplit && (!mobileSheetKey || source === "row")) {
      if (source === "step") shouldScrollActiveRef.current = true;
      setPosition({ ...position, page, splitKey: entry.key, splitIndex: index });
    } else {
      setMobileSheetKey(entry.key);
    }
  }

  // Reset right inspector scroll & scroll active row into view on keyboard step or auto-advance.
  useEffect(() => {
    if (!isDesktopSplit || mobileSheetKey) return;
    if (inspectorBodyRef.current) inspectorBodyRef.current.scrollTop = 0;
    if (!resolvedKey || !shouldScrollActiveRef.current) return;
    shouldScrollActiveRef.current = false;
    const btn = queueRailRef.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]');
    if (!btn) return;
    const scroller = btn.closest<HTMLElement>(".overflow-y-auto");
    if (scroller) {
      const br = btn.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      if (br.top < sr.top) {
        scroller.scrollTop += br.top - sr.top;
      } else if (br.bottom > sr.bottom) {
        scroller.scrollTop += br.bottom - sr.bottom;
      }
    }
    if (queueRailRef.current && queueRailRef.current.contains(document.activeElement)) {
      btn.focus({ preventScroll: true });
    }
  }, [resolvedKey, isDesktopSplit, mobileSheetKey]);

  useWindowShortcut(!isPlaceholder && !relatedOpen, (event) => {
    if (!split || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (!["j", "k", "i", "o", "x", "arrowdown", "arrowup"].includes(key) || isEditableElement(event.target)) return;
    const inInspector = event.target instanceof Node && inspectorBodyRef.current?.contains(event.target);
    if (key === "j" || (event.key === "ArrowDown" && !inInspector)) {
      if (activeIndex >= queue.length - 1) return;
      event.preventDefault();
      selectAt(activeIndex + 1);
    } else if (key === "k" || (event.key === "ArrowUp" && !inInspector)) {
      if (activeIndex <= 0) return;
      event.preventDefault();
      selectAt(activeIndex - 1);
    } else if (key === "x" && split.enabled) {
      event.preventDefault();
      toggleOne(split.key);
    } else if (key === "i" && !demoReadOnly && !split.row.ended) {
      event.preventDefault();
      void toggleReminder(split.row);
    } else if (key === "o") {
      event.preventDefault();
      void navigate(workItemDetailPath(split.row, siteId), { state: { from: "work-items" } });
    }
  });

  return {
    active, activeIndex, split, mobile, mobileSheetKey, resolvedKey,
    queueRailRef, inspectorBodyRef, restoreRail, selectAt,
    closeSheet,
    resetPosition: () => setPosition({ page, splitKey: null, splitIndex: 0, sheetIndex: 0 }),
  };
}
