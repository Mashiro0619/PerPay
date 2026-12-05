import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  useLocation,
  useNavigationType,
  type Location,
  type NavigationType,
} from "react-router";
import { actualPageAddress } from "./navigation-selection";
import { useReducedMotion } from "./motion";
import { workspaceScope } from "./workspace-scope";
import { toast } from "@/components/ui/toast";

const SNAPSHOT_STORAGE_KEY = "perpay:list-return:v1";
const TRAIL_STORAGE_KEY = "perpay:history-trail:v1";
const MAX_MEMORY_SNAPSHOTS = 100;
const MAX_SESSION_SNAPSHOTS = 40;
const MAX_TRAIL_ENTRIES = 100;
const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const FLASH_DURATION_MS = 2200;
const FLASH_DURATION_REDUCED_MS = 900;
const MERGE_WINDOW_MS = 600;

export interface ListReturnSnapshot {
  id: string;
  locationKey: string;
  address: string;
  scrollY: number;
  innerScroll?: Record<string, number>;
  recordId?: string;
  altRecordIds?: string[];
  recordLabel?: string;
  uiState?: Record<string, unknown>;
  savedAt: number;
}

export type ReturnHighlightPhase = "flash" | "recent";

export interface ReturnHighlightState {
  recordId: string;
  phase: ReturnHighlightPhase;
}

interface HistoryTrailState {
  keys: string[];
  index: number;
}

const snapshotsByKey = new Map<string, ListReturnSnapshot>();
const snapshotsByAddress = new Map<string, ListReturnSnapshot>();
const notifiedSnapshotIds = new Set<string>();
let storageHydrated = false;
let pendingReturnAddress: { address: string; snapshotId?: string } | null = null;
let trailState: HistoryTrailState | null = null;
let seqCounter = 0;

function nextSnapshotId(): string {
  seqCounter += 1;
  return `${Date.now().toString(36)}-${seqCounter.toString(36)}`;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function hydrateSnapshotsOnce() {
  if (storageHydrated || typeof window === "undefined") return;
  storageHydrated = true;
  try {
    const raw = window.sessionStorage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const cutoff = Date.now() - SNAPSHOT_TTL_MS;
    for (const item of parsed) {
      if (!isValidSnapshot(item) || item.savedAt < cutoff) continue;
      snapshotsByKey.set(item.locationKey, item);
      const existing = snapshotsByAddress.get(item.address);
      if (!existing || existing.savedAt <= item.savedAt) {
        snapshotsByAddress.set(item.address, item);
      }
    }
  } catch {
    // Ignore storage quota or serialization errors.
  }
}

function persistSnapshots() {
  if (typeof window === "undefined") return;
  try {
    const cutoff = Date.now() - SNAPSHOT_TTL_MS;
    const fresh = [...snapshotsByKey.values()]
      .filter((item) => item.savedAt >= cutoff)
      .sort((a, b) => a.savedAt - b.savedAt)
      .slice(-MAX_SESSION_SNAPSHOTS);
    window.sessionStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(fresh));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

function isValidSnapshot(value: unknown): value is ListReturnSnapshot {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ListReturnSnapshot>;
  return (
    typeof item.id === "string" &&
    typeof item.locationKey === "string" &&
    typeof item.address === "string" &&
    typeof item.scrollY === "number" &&
    Number.isFinite(item.scrollY) &&
    item.scrollY >= 0 &&
    typeof item.savedAt === "number" &&
    Number.isFinite(item.savedAt)
  );
}

function loadTrail(): HistoryTrailState {
  if (trailState) return trailState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.sessionStorage.getItem(TRAIL_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<HistoryTrailState>;
        if (
          Array.isArray(parsed.keys) &&
          parsed.keys.every((k) => typeof k === "string") &&
          typeof parsed.index === "number" &&
          parsed.index >= -1 &&
          parsed.index < parsed.keys.length
        ) {
          trailState = { keys: parsed.keys, index: parsed.index };
          return trailState;
        }
      }
    } catch {
      // Ignore storage errors.
    }
  }
  trailState = { keys: [], index: -1 };
  return trailState;
}

function persistTrail(trail: HistoryTrailState) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(TRAIL_STORAGE_KEY, JSON.stringify(trail));
  } catch {
    // Ignore storage errors.
  }
}

/** Keeps an in-session trail of visited React Router location keys so in-page Back never exits /admin on deep links. */
export function recordHistoryEntry(locationKey: string, navType: NavigationType) {
  const trail = loadTrail();
  if (trail.keys.length === 0) {
    trail.keys = [locationKey];
    trail.index = 0;
    persistTrail(trail);
    return;
  }
  if (trail.keys[trail.index] === locationKey) return;

  if (navType === "POP") {
    const found = trail.keys.lastIndexOf(locationKey);
    if (found !== -1) {
      trail.index = found;
    } else {
      trail.keys = [locationKey];
      trail.index = 0;
    }
  } else if (navType === "REPLACE") {
    if (trail.index >= 0) {
      trail.keys[trail.index] = locationKey;
    } else {
      trail.keys = [locationKey];
      trail.index = 0;
    }
  } else {
    // PUSH drops stale forward branch.
    trail.keys = trail.keys.slice(0, trail.index + 1);
    trail.keys.push(locationKey);
    if (trail.keys.length > MAX_TRAIL_ENTRIES) {
      const overflow = trail.keys.length - MAX_TRAIL_ENTRIES;
      trail.keys = trail.keys.slice(overflow);
    }
    trail.index = trail.keys.length - 1;
  }
  persistTrail(trail);
}

/** Returns true when calling navigate(-1) stays inside the admin app (and optionally matches expectedPrevKey). */
export function canNavigateBackInApp(currentKey: string, expectedPrevKey?: string): boolean {
  const trail = loadTrail();
  const idx =
    trail.keys[trail.index] === currentKey
      ? trail.index
      : trail.keys.lastIndexOf(currentKey);
  if (idx === -1) {
    // During the very first render of a PUSH destination, RouteScrollManager's useLayoutEffect
    // has not recorded currentKey yet; the active tail entry IS the page we just came from.
    return Boolean(expectedPrevKey && trail.index >= 0 && trail.keys[trail.index] === expectedPrevKey);
  }
  if (idx <= 0) return false;
  if (expectedPrevKey) {
    return trail.keys[idx - 1] === expectedPrevKey;
  }
  return true;
}

/** Enable manual browser scroll restoration so programmatic list restoration never fights browser auto-scroll. */
export function enableManualScrollRestoration() {
  if (typeof window === "undefined") return;
  try {
    if ("scrollRestoration" in window.history && window.history.scrollRestoration !== "manual") {
      window.history.scrollRestoration = "manual";
    }
  } catch {
    // Ignore readonly history objects in sandboxed tests.
  }
}

/** Infers primary + alternate data-record-id values from a detail destination pathname. */
export function inferRecordIdsFromPath(
  sourcePathname: string,
  destinationPathname: string,
): { recordId?: string; altRecordIds?: string[] } {
  const destScope = workspaceScope(destinationPathname);
  const destLocal = destScope.clientId
    ? destinationPathname.slice(destScope.base.length) || "/"
    : destinationPathname;
  const parts = destLocal.split("/").filter(Boolean);

  if (parts[0] === "orders" && parts[1]) {
    return { recordId: safeDecode(parts[1]) };
  }
  if (parts[0] === "notifications" && parts[1]) {
    const id = safeDecode(parts[1]);
    return {
      recordId: id,
      altRecordIds: [`NOTIFICATION_FAILURE:${id}`, `WEBHOOK_FAILURE:${id}`],
    };
  }
  if (parts[0] === "reconciliation") {
    if ((parts[1] === "transactions" || parts[1] === "ledger") && parts[2]) {
      return { recordId: safeDecode(parts[2]) };
    }
    if (parts[1] === "exceptions" && parts[2]) {
      const id = safeDecode(parts[2]);
      return { recordId: `FINANCIAL_EXCEPTION:${id}`, altRecordIds: [id] };
    }
    if (parts[1] === "conflicts" && parts[2]) {
      const id = safeDecode(parts[2]);
      return { recordId: `LEDGER_CONFLICT:${id}`, altRecordIds: [id] };
    }
    if (parts[1] === "matches" && parts[2]) {
      return { recordId: safeDecode(parts[2]) };
    }
  }
  if (parts[0] === "ledger" && parts[1]) {
    return { recordId: safeDecode(parts[1]) };
  }
  if (parts[0] === "audit" && parts[1] && parts[1] !== "status" && parts[2]) {
    return { recordId: `${safeDecode(parts[1])}:${safeDecode(parts[2])}` };
  }
  if (parts[0] === "settings") {
    if (parts[1] === "accounts" && parts[2] && parts[2] !== "new") {
      return { recordId: safeDecode(parts[2]) };
    }
    if (parts[1] === "archives" && parts[2]) {
      if (parts[3] === "orders" && parts[4]) {
        return { recordId: safeDecode(parts[4]) };
      }
      if (sourcePathname === "/settings/archives") {
        return { recordId: safeDecode(parts[2]) };
      }
    }
    if (parts[1] === "security" && parts[2] === "sessions" && parts[3]) {
      return { recordId: safeDecode(parts[3]) };
    }
  }
  if (destScope.clientId && (sourcePathname === "/sites" || sourcePathname === "/")) {
    return { recordId: destScope.clientId };
  }
  return {};
}

export function saveListReturnSnapshot(
  location: Pick<Location, "pathname" | "search" | "key">,
  patch: {
    recordId?: string;
    altRecordIds?: string[];
    recordLabel?: string;
    scrollY?: number;
    innerScroll?: Record<string, number>;
    uiState?: Record<string, unknown>;
  } = {},
): ListReturnSnapshot {
  hydrateSnapshotsOnce();
  const address = actualPageAddress(location);
  const now = Date.now();
  const existing = snapshotsByKey.get(location.key);
  const sameRecord =
    !patch.recordId || !existing?.recordId || patch.recordId === existing.recordId;
  const mergeSource =
    existing &&
    existing.address === address &&
    sameRecord &&
    now - existing.savedAt <= MERGE_WINDOW_MS
      ? existing
      : null;

  const measuredScrollY =
    typeof patch.scrollY === "number"
      ? Math.max(0, patch.scrollY)
      : typeof window !== "undefined"
        ? Math.max(0, window.scrollY)
        : 0;

  const altIds = [
    ...(patch.altRecordIds ?? []),
    ...(mergeSource?.altRecordIds ?? []),
  ];
  const uniqueAltIds = altIds.length > 0 ? [...new Set(altIds)] : undefined;

  const snapshot: ListReturnSnapshot = {
    id: mergeSource ? mergeSource.id : nextSnapshotId(),
    locationKey: location.key,
    address,
    scrollY:
      mergeSource && patch.scrollY === undefined && mergeSource.scrollY > 0 && measuredScrollY === 0
        ? mergeSource.scrollY
        : measuredScrollY,
    innerScroll:
      patch.innerScroll || mergeSource?.innerScroll
        ? {
            ...mergeSource?.innerScroll,
            ...patch.innerScroll,
          }
        : undefined,
    recordId: patch.recordId ?? mergeSource?.recordId,
    altRecordIds: uniqueAltIds,
    recordLabel: patch.recordLabel ?? mergeSource?.recordLabel,
    uiState:
      patch.uiState || mergeSource?.uiState
        ? {
            ...mergeSource?.uiState,
            ...patch.uiState,
          }
        : undefined,
    savedAt: now,
  };

  snapshotsByKey.delete(location.key);
  snapshotsByKey.set(location.key, snapshot);
  snapshotsByAddress.set(address, snapshot);
  if (snapshotsByKey.size > MAX_MEMORY_SNAPSHOTS) {
    const oldestKey = snapshotsByKey.keys().next().value;
    if (oldestKey !== undefined) {
      snapshotsByKey.delete(oldestKey);
    }
  }
  persistSnapshots();
  return snapshot;
}

export function markReturningToAddress(address: string, snapshotId?: string) {
  pendingReturnAddress = { address, snapshotId };
}

export function clearListReturnForAddress(address: string) {
  hydrateSnapshotsOnce();
  snapshotsByAddress.delete(address);
  for (const [key, item] of snapshotsByKey) {
    if (item.address === address) {
      snapshotsByKey.delete(key);
    }
  }
  persistSnapshots();
}

export function readListReturnSnapshot(
  location: Pick<Location, "pathname" | "search" | "key" | "state">,
  navType: NavigationType,
): ListReturnSnapshot | null {
  hydrateSnapshotsOnce();
  const address = actualPageAddress(location);
  const cutoff = Date.now() - SNAPSHOT_TTL_MS;
  const stateObj =
    location.state && typeof location.state === "object"
      ? (location.state as { listReturnRestore?: boolean; listReturnSnapshot?: unknown })
      : null;

  const isExplicitReturn =
    Boolean(stateObj?.listReturnRestore) ||
    (pendingReturnAddress !== null && pendingReturnAddress.address === address);

  if (navType !== "POP" && !isExplicitReturn) {
    return null;
  }

  if (stateObj?.listReturnSnapshot && isValidSnapshot(stateObj.listReturnSnapshot)) {
    const s = stateObj.listReturnSnapshot;
    if (s.address === address && s.savedAt >= cutoff) {
      return s;
    }
  }

  const byKey = snapshotsByKey.get(location.key);
  if (byKey && byKey.address === address && byKey.savedAt >= cutoff) {
    return byKey;
  }

  const byAddr = snapshotsByAddress.get(address);
  if (byAddr && byAddr.savedAt >= cutoff) {
    return byAddr;
  }

  return null;
}

/** Read a saved snapshot synchronously during render/init if we are returning to this location. */
export function peekReturningUiState<T extends Record<string, unknown>>(
  location: Pick<Location, "pathname" | "search" | "key" | "state">,
  navType: NavigationType,
): T | null {
  const snapshot = readListReturnSnapshot(location, navType);
  return (snapshot?.uiState as T | undefined) ?? null;
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function findVisibleRecordElement(
  candidates: string[],
  root: ParentNode = document,
): { element: HTMLElement; matchedId: string } | null {
  for (const id of candidates) {
    if (!id) continue;
    const selector = `[data-record-id="${escapeAttrValue(id)}"]`;
    const nodes = root.querySelectorAll<HTMLElement>(selector);
    for (const node of nodes) {
      if (isElementVisible(node)) {
        return { element: node, matchedId: id };
      }
    }
  }
  return null;
}

function readCssPx(varName: string, fallback: number): number {
  if (typeof window === "undefined") return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  if (!raw) return fallback;
  if (raw.endsWith("rem")) {
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed * 16 : fallback;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isElementComfortablyVisible(el: HTMLElement, container?: HTMLElement | null): boolean {
  const rect = el.getBoundingClientRect();
  if (container) {
    const cRect = container.getBoundingClientRect();
    return rect.top >= cRect.top + 8 && rect.bottom <= cRect.bottom - 8;
  }
  const header = document.querySelector<HTMLElement>('header[data-slot="site-header"]');
  const topInset = (header ? header.getBoundingClientRect().height : 48) + 12;
  const bottomInset =
    readCssPx("--admin-mobile-nav-height", 0) +
    readCssPx("--admin-bottom-bar-height", 0) +
    readCssPx("--admin-dirty-bar-offset", 0) +
    12;
  const viewH = window.innerHeight || 0;
  return rect.top >= topInset && rect.bottom <= Math.max(topInset + 40, viewH - bottomInset);
}

/**
 * Awaits programmatic scrollIntoView completion using native scroll method Promises when
 * supported, falling back to `scrollend` + idle timer for Safari/Firefox.
 */
export function scrollIntoViewAsync(
  element: HTMLElement,
  options: ScrollIntoViewOptions,
  scroller: Window | HTMLElement = window,
): Promise<void> {
  if (typeof element.scrollIntoView !== "function") {
    return Promise.resolve();
  }
  const maybePromise = element.scrollIntoView(options) as unknown;
  if (maybePromise instanceof Promise) {
    return maybePromise.then(() => undefined);
  }
  if (options.behavior === "instant") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      scroller.removeEventListener("scrollend", finish);
      scroller.removeEventListener("scroll", onScroll);
      resolve();
    };
    const onScroll = () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      timeoutId = setTimeout(finish, 100);
    };
    scroller.addEventListener("scrollend", finish, { once: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    timeoutId = setTimeout(finish, 110);
  });
}

function focusRecordSilently(element: HTMLElement) {
  const interactive = element.matches("a[href], button")
    ? element
    : element.querySelector<HTMLElement>("a[href], button");
  if (!interactive) return;
  try {
    interactive.focus({ preventScroll: true });
  } catch {
    // Ignore focus errors in detached environments.
  }
}

let lastModalityWasKeyboard = false;
let modalityListenersAttached = false;

export function attachInputModalityTracker() {
  if (modalityListenersAttached || typeof window === "undefined") return;
  modalityListenersAttached = true;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Tab" || e.key === "Enter" || e.key === " " || e.key.startsWith("Arrow")) {
        lastModalityWasKeyboard = true;
      }
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    "pointerdown",
    () => {
      lastModalityWasKeyboard = false;
    },
    { capture: true, passive: true },
  );
}

/** Resets in-memory & sessionStorage caches (for unit tests). */
export function resetListReturnStoreForTests() {
  snapshotsByKey.clear();
  snapshotsByAddress.clear();
  notifiedSnapshotIds.clear();
  pendingReturnAddress = null;
  trailState = null;
  storageHydrated = false;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(SNAPSHOT_STORAGE_KEY);
      window.sessionStorage.removeItem(TRAIL_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export interface UseListReturnOptions<TUi extends Record<string, unknown>> {
  /** Pass Boolean(query.data) && !query.isPlaceholderData (do NOT wait on !query.isFetching). */
  ready: boolean;
  /** Optional named scrollable child elements (e.g. WorkItems ScrollArea viewports). */
  scrollContainers?: Record<string, RefObject<HTMLElement | null>>;
  /** Container name hosting [data-record-id] items when scrolled inside a sub-pane instead of window. */
  recordContainerKey?: string;
  /** Called once when returning to a saved snapshot that captured lightweight page UI state. */
  onRestoreUiState?: (state: TUi) => void;
  /** Emit a non-blocking info toast if the previously viewed item is no longer on the current page. */
  notifyWhenMissing?: boolean;
  /** Custom key identifying active query params/filters; changing it clears the persistent left marker. */
  filterSignature?: string;
}

export function useListReturnRestoration<
  TUi extends Record<string, unknown> = Record<string, unknown>,
>({
  ready,
  scrollContainers,
  recordContainerKey,
  onRestoreUiState,
  notifyWhenMissing = true,
  filterSignature,
}: UseListReturnOptions<TUi>) {
  const location = useLocation();
  const navType = useNavigationType();
  const reducedMotion = useReducedMotion();
  const [returnState, setReturnState] = useState<ReturnHighlightState | null>(null);

  const restoredKeyRef = useRef<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTokenRef = useRef(0);
  const onRestoreUiRef = useRef(onRestoreUiState);
  onRestoreUiRef.current = onRestoreUiState;
  const scrollContainersRef = useRef(scrollContainers);
  scrollContainersRef.current = scrollContainers;

  const address = actualPageAddress(location);
  const effectiveSignature = filterSignature ?? address;
  const prevSignatureRef = useRef(effectiveSignature);

  const clearFlashTimer = useCallback(() => {
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }, []);

  const clearRecent = useCallback(() => {
    clearFlashTimer();
    setReturnState(null);
  }, [clearFlashTimer]);

  useEffect(() => {
    if (prevSignatureRef.current !== effectiveSignature) {
      prevSignatureRef.current = effectiveSignature;
      // Clear stale resting marker when filters/page/tab change forward.
      if (navType !== "POP") {
        clearRecent();
      }
    }
  }, [effectiveSignature, navType, clearRecent]);

  useEffect(() => () => clearFlashTimer(), [clearFlashTimer]);

  const rememberBeforeLeave = useCallback(
    (recordId?: string, uiState?: TUi, recordLabel?: string) => {
      const innerScroll: Record<string, number> = {};
      const containers = scrollContainersRef.current;
      if (containers) {
        for (const [name, ref] of Object.entries(containers)) {
          if (ref.current) {
            innerScroll[name] = Math.max(0, ref.current.scrollTop);
          }
        }
      }
      saveListReturnSnapshot(location, {
        recordId,
        recordLabel,
        uiState,
        innerScroll: Object.keys(innerScroll).length > 0 ? innerScroll : undefined,
      });
      // Immediately clear previous highlight if user clicks another item.
      if (recordId) {
        clearFlashTimer();
        setReturnState(null);
      }
    },
    [location, clearFlashTimer],
  );

  useLayoutEffect(() => {
    if (!ready) return;
    const snapshot = readListReturnSnapshot(location, navType);
    if (!snapshot) return;

    const dedupeKey = `${location.key}:${snapshot.id}`;
    if (restoredKeyRef.current === dedupeKey) return;
    restoredKeyRef.current = dedupeKey;

    if (pendingReturnAddress?.address === snapshot.address) {
      pendingReturnAddress = null;
    }

    if (snapshot.uiState && onRestoreUiRef.current) {
      onRestoreUiRef.current(snapshot.uiState as TUi);
    }

    const applyScrolls = () => {
      window.scrollTo({ top: snapshot.scrollY, left: 0, behavior: "instant" });
      const containers = scrollContainersRef.current;
      if (snapshot.innerScroll && containers) {
        for (const [name, top] of Object.entries(snapshot.innerScroll)) {
          const el = containers[name]?.current;
          if (el && typeof top === "number" && Number.isFinite(top)) {
            el.scrollTop = top;
          }
        }
      }
    };

    applyScrolls();

    const token = ++scrollTokenRef.current;
    const frame = requestAnimationFrame(() => {
      if (scrollTokenRef.current !== token) return;
      applyScrolls();

      const candidates = [
        ...(snapshot.recordId ? [snapshot.recordId] : []),
        ...(snapshot.altRecordIds ?? []),
      ];
      if (candidates.length === 0) return;

      const finishHighlight = (matchedId: string, element: HTMLElement) => {
        if (scrollTokenRef.current !== token) return;
        clearFlashTimer();
        setReturnState({ recordId: matchedId, phase: "flash" });
        if (lastModalityWasKeyboard) {
          focusRecordSilently(element);
        }
        const duration = reducedMotion ? FLASH_DURATION_REDUCED_MS : FLASH_DURATION_MS;
        flashTimerRef.current = setTimeout(() => {
          setReturnState((curr) =>
            curr && curr.recordId === matchedId ? { recordId: matchedId, phase: "recent" } : curr,
          );
          flashTimerRef.current = null;
        }, duration);
      };

      const activeContainer =
        recordContainerKey ? scrollContainersRef.current?.[recordContainerKey]?.current : null;
      const visibleContainer =
        activeContainer && isElementVisible(activeContainer) ? activeContainer : null;

      const found = findVisibleRecordElement(candidates);
      if (found) {
        if (isElementComfortablyVisible(found.element, visibleContainer)) {
          finishHighlight(found.matchedId, found.element);
        } else {
          void scrollIntoViewAsync(
            found.element,
            {
              block: "center",
              inline: "nearest",
              behavior: reducedMotion ? "instant" : "smooth",
            },
            visibleContainer ?? window,
          ).then(() => {
            if (scrollTokenRef.current !== token) return;
            finishHighlight(found.matchedId, found.element);
          });
        }
      } else if (notifyWhenMissing && !notifiedSnapshotIds.has(snapshot.id)) {
        notifiedSnapshotIds.add(snapshot.id);
        toast.add({
          type: "info",
          title: "刚刚查看的记录已不在当前列表",
          description: snapshot.recordLabel
            ? `${snapshot.recordLabel} 的状态或排序可能已更新。`
            : "状态或排序可能已更新，已保留当前浏览位置。",
          timeout: 4200,
        });
      }
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [
    ready,
    location,
    navType,
    reducedMotion,
    recordContainerKey,
    notifyWhenMissing,
    clearFlashTimer,
  ]);

  const recordAttrs = useCallback(
    (recordId: string) => ({
      "data-record-id": recordId,
      ...(returnState?.recordId === recordId
        ? { "data-return-state": returnState.phase }
        : null),
    }),
    [returnState],
  );

  return {
    returnState,
    rememberBeforeLeave,
    clearRecent,
    recordAttrs,
  };
}

/** Mount once inside the root admin layout to manage history trail & forward scroll-to-top. */
export function RouteScrollManager() {
  const location = useLocation();
  const navType = useNavigationType();
  const prevPathnameRef = useRef(location.pathname);
  const prevAddressRef = useRef(actualPageAddress(location));

  useEffect(() => {
    enableManualScrollRestoration();
    attachInputModalityTracker();
  }, []);

  useLayoutEffect(() => {
    recordHistoryEntry(location.key, navType);

    const prevPathname = prevPathnameRef.current;
    const prevAddress = prevAddressRef.current;
    const nextAddress = actualPageAddress(location);
    prevPathnameRef.current = location.pathname;
    prevAddressRef.current = nextAddress;

    if (navType !== "PUSH") return;
    if (location.hash) return;
    const stateObj =
      location.state && typeof location.state === "object"
        ? (location.state as { listReturnRestore?: boolean })
        : null;
    if (stateObj?.listReturnRestore) return;
    if (pendingReturnAddress?.address === nextAddress) return;

    // Forward route navigation (including WorkItems mobile inline ?selected= drill-down): start at top.
    const enteredMobileWorkItem =
      location.pathname === prevPathname &&
      prevPathname.endsWith("/work-items") &&
      !new URLSearchParams(prevAddress.split("?")[1] ?? "").has("selected") &&
      new URLSearchParams(location.search).has("selected") &&
      typeof window !== "undefined" &&
      window.innerWidth < 768;

    if (location.pathname !== prevPathname || enteredMobileWorkItem) {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    }
  }, [location, navType]);

  return null;
}
