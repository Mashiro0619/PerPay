import { isSameOriginUrl } from "@/lib/origin";
import {
  getCheckoutMessages,
  isResolvedCheckoutLocale,
  resolveCheckoutLocale,
  type ResolvedCheckoutLocale,
} from "../../../src/shared/checkout-i18n";
import {
  checkoutState,
  initialCheckoutState,
  parseCheckoutPayload,
  type CheckoutInitial,
  type CheckoutViewOrder,
  type CheckoutViewState,
} from "../../../src/shared/checkout-view";
export interface CheckoutSnapshot {
  initialized: boolean;
  revalidatingAfterRestore: boolean;
  order: CheckoutViewOrder | null;
  visual: CheckoutViewState;
  now: number;
  busy: boolean;
  reviewing: boolean;
  unavailable: boolean;
  suspended: boolean;
  message: string;
  feedback: string;
  retryAt: number;
  qrAvailable: boolean;
}
export function retryDelay(
  value: string | null,
  fallback: number,
  now = Date.now(),
) {
  if (value === null) return fallback;
  const seconds = Number(value),
    date = Date.parse(value);
  const delay =
    Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000
      : Number.isFinite(date)
        ? date - now
        : fallback;
  return Math.min(60000, Math.max(250, delay));
}
export function createCheckoutController(initial: CheckoutInitial) {
  const listeners = new Set<() => void>();
  let state: CheckoutSnapshot = {
    initialized: false,
    revalidatingAfterRestore: false,
    order: initial.checkout,
    visual: initialCheckoutState(initial),
    now: initial.serverTime,
    busy: false,
    reviewing: false,
    unavailable: false,
    suspended: false,
    message: "",
    feedback: "",
    retryAt: 0,
    qrAvailable: initial.qrAvailable,
  };
  const serverSnapshot = state;
  let alive = false,
    listening = false,
    generation = 0,
    failures = 0,
    active: AbortController | undefined,
    inflight: Promise<void> | undefined;
  let manualDeadline = 0;
  let verificationId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined,
    tickTimer: ReturnType<typeof setInterval> | undefined;
  let anchor = 0,
    wallAnchor = 0,
    serverTime = initial.serverTime;
  let localeOverride: ResolvedCheckoutLocale | null = null;
  const mono = () => performance.now();
  const emit = (patch: Partial<CheckoutSnapshot>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const initialLocaleWasAuto = initial.checkout?.display?.locale === "auto";
  const copy = () => {
    if (localeOverride && state.order?.display?.show_locale_toggle === true) {
      return getCheckoutMessages(localeOverride).controller;
    }
    const configured = state.order?.display?.locale;
    const resolved = isResolvedCheckoutLocale(configured)
      ? configured
      : configured === "auto"
        ? (initialLocaleWasAuto && initial.resolvedLocale
            ? initial.resolvedLocale
            : resolveCheckoutLocale(
                "auto",
                typeof navigator !== "undefined" ? navigator.languages : null,
              ))
        : (initial.resolvedLocale ?? "zh-CN");
    return getCheckoutMessages(resolved).controller;
  };
  const stopTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const interval = () =>
    state.visual === "UNPAID"
      ? 2500
      : ["CONFIRMED", "DISPUTED", "EXPIRED", "CLOSED"].includes(state.visual)
        ? 30000
        : ["UNAVAILABLE", "RATE_LIMITED"].includes(state.visual)
          ? 2500
          : null;
  const schedule = (delay: number | null) => {
    stopTimer();
    if (
      alive &&
      state.visual !== "NOT_FOUND" &&
      delay !== null &&
      !document.hidden &&
      navigator.onLine
    )
      timer = setTimeout(
        () => void refresh(),
        Math.max(250, delay, state.retryAt - Date.now()),
      );
  };
  const currentServerTime = () =>
    serverTime + Math.max(0, mono() - anchor, Date.now() - wallAnchor);
  function updateClock() {
    if (state.busy && manualDeadline > 0 && mono() >= manualDeadline) {
      manualDeadline = 0;
      emit({
        busy: false,
        feedback: copy().stillChecking,
      });
    }
    const now = currentServerTime();
    const suspended =
      state.visual === "UNPAID" &&
      (!state.order || Date.parse(state.order.checkout.expires_at) <= now);
    emit({ now, suspended, unavailable: document.hidden || !navigator.onLine });
  }
  function abort() {
    generation++;
    active?.abort();
    active = undefined;
    inflight = undefined;
    manualDeadline = 0;
    emit({ busy: false, feedback: "" });
    stopTimer();
  }
  function visibility() {
    if (!alive) return;
    if (document.hidden) {
      abort();
      clearInterval(tickTimer);
      emit({ unavailable: true, qrAvailable: false });
    } else {
      updateClock();
      clearInterval(tickTimer);
      tickTimer = setInterval(updateClock, 1000);
      if (interval() !== null) void refresh();
    }
  }
  function offline() {
    if (!alive) return;
    abort();
    emit({
      unavailable: true,
      qrAvailable: false,
      message: copy().offline,
    });
  }
  function online() {
    if (!alive) return;
    failures = 0;
    emit({ unavailable: false, qrAvailable: false, message: copy().online });
    if (interval() !== null) void refresh();
  }
  function hide() {
    emit({ initialized: false });
    alive = false;
    abort();
    clearInterval(tickTimer);
  }
  function show(event: PageTransitionEvent) {
    if (event.persisted && state.visual !== "NOT_FOUND") {
      alive = true;
      updateClock();
      serverTime = state.now;
      anchor = mono();
      wallAnchor = Date.now();
      emit({
        revalidatingAfterRestore: Boolean(initial.apiUrl),
        ...(!navigator.onLine ? { message: copy().offline } : {}),
      });
      visibility();
      emit({ initialized: true });
    }
  }
  function detach() {
    if (!listening) return;
    listening = false;
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", online);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
  }
  async function refresh(manual = false) {
    // An explicit click may replace a background read, but never duplicate a submitted check.
    if (manual && active && !state.busy) abort();
    if (
      !alive ||
      active ||
      document.hidden ||
      !navigator.onLine ||
      !initial.apiUrl ||
      state.visual === "NOT_FOUND"
    )
      return;
    if (Date.now() < state.retryAt) {
      schedule(state.retryAt - Date.now());
      return;
    }
    const reviewing =
      manual &&
      !state.revalidatingAfterRestore &&
      state.visual === "UNPAID" &&
      state.qrAvailable &&
      state.order?.checkout.status === "OPEN" &&
      state.order.payment.status === "UNPAID" &&
      // The rendered countdown can be one tick behind the actual send time.
      Date.parse(state.order.checkout.expires_at) > currentServerTime();
    const checking = reviewing && !initial.demoMode;
    const target = new URL(
      initial.apiUrl + (checking ? "/check" : ""),
      location.origin,
    );
    if (!isSameOriginUrl(target, location.href)) return;
    stopTimer();
    const controller = new AbortController();
    active = controller;
    const request = ++generation;
    const start = mono();
    let timedOut = false;
    const isTimeoutError = (reason: unknown): boolean =>
      typeof reason === "object" &&
      reason !== null &&
      "name" in reason &&
      (reason as { name?: unknown }).name === "TimeoutError";
    const current = () =>
      alive && generation === request && !controller.signal.aborted;
    if (manual) {
      if (reviewing) verificationId = undefined;
      manualDeadline = mono() + 30000;
      emit({ busy: true, reviewing: reviewing || state.reviewing, feedback: reviewing ? copy().checking : "" });
    }
    const task = (async () => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort(new DOMException("刷新超时", "TimeoutError"));
      }, 10000);
      const requestInit: RequestInit & { priority?: "high" | "low" | "auto" } = {
        method: checking ? "POST" : "GET",
        headers: {
          accept: "application/json",
          ...(checking ? { "content-type": "application/json" } : {}),
        },
        ...(checking ? { body: "{}" } : {}),
        ...(manual ? {} : { priority: "low" }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        signal: controller.signal,
      };
      const response = await fetch(target, requestInit);
      if (timedOut) throw controller.signal.reason ?? new DOMException("刷新超时", "TimeoutError");
      if (!current()) return;
      if (!response.ok) {
        if (state.busy || state.reviewing) {
          const hasOrder = !!state.order;
          manualDeadline = 0;
          emit({
            busy: false,
            feedback: hasOrder
              ? copy().queryIncompleteOrder
              : copy().queryIncompleteMissing,
          });
        }
        if (response.status === 404) {
          emit({
            visual: "NOT_FOUND",
            order: null,
            message: "",
            feedback: "",
            reviewing: false,
            qrAvailable: false,
            suspended: false,
            revalidatingAfterRestore: false,
          });
          alive = false;
          abort();
          clearInterval(tickTimer);
          detach();
          return;
        }
        if (response.status === 429) {
          // A short Retry-After must not accelerate polling on a shared network.
          // Spread local retries while always respecting a longer server deadline.
          const backoff = Math.min(30000, 2500 * 2 ** Math.min(failures++, 4));
          const delay = Math.max(
            interval() ?? 2500,
            retryDelay(response.headers.get("retry-after"), 2500),
            backoff + Math.floor(Math.random() * 750),
          );
          emit({
            qrAvailable: false,
            retryAt: Date.now() + delay,
            message: copy().rateLimited,
            ...(!state.order ? { visual: "RATE_LIMITED" as const } : {}),
          });
          schedule(delay);
          return;
        }
        failures++;
        const retryAfter = response.headers.get("retry-after");
        const delay = retryDelay(
          retryAfter,
          Math.min(30000, 1000 * 2 ** Math.min(failures, 5)),
        );
        emit({
          qrAvailable: false,
          // Manual/visibility retries may bypass local backoff, not a server deadline.
          retryAt: retryAfter === null ? 0 : Date.now() + delay,
          ...(response.status === 503
            ? {
                visual: "UNAVAILABLE" as const,
                message: "",
              }
            : {
                message: copy().refreshUnavailable,
              }),
        });
        schedule(delay);
        return;
      }
      const payload = await response.json();
      if (timedOut) throw controller.signal.reason ?? new DOMException("刷新超时", "TimeoutError");
      if (!current()) return;
      const order = parseCheckoutPayload(payload, initial.internalReturnUrl);
      const date = Date.parse(response.headers.get("date") ?? "");
      if (Number.isFinite(date)) {
        // HTTP Date is stamped at response generation (whole-second precision).
        // Bound the downlink latency adjustment so a slow uplink/server stall
        // cannot push the client clock ~10s ahead and hide a valid QR early.
        const downlinkMargin = Math.min(1000, Math.round(Math.max(0, mono() - start) / 2));
        serverTime = date + 1000 + downlinkMargin;
        anchor = mono();
        wallAnchor = Date.now();
      }
      failures = 0;
      const visual = checkoutState(order);
      emit({
        order,
        visual,
        message: "",
        retryAt: 0,
        qrAvailable: !!initial.qrUrl,
        reviewing: visual === "UNPAID" && state.reviewing,
        feedback: visual === "UNPAID" && state.reviewing ? state.feedback : "",
        revalidatingAfterRestore: false,
      });
      if (state.busy || state.reviewing) {
        // A cached GET from a different check cannot describe this click.
        if (checking && state.reviewing) verificationId = order.verification?.id;
        const progress = order.verification?.id === verificationId ? order.verification : undefined;
        if (!state.reviewing) {
          manualDeadline = 0;
          emit({ busy: false, feedback: "" });
        } else if (
          progress &&
          ["WAITING", "SCANNING", "RECONCILING"].includes(progress.state)
        ) {
          const covered = progress.covered_until;
          const feedback = progress.state === "WAITING"
            ? covered && Date.parse(covered) <= Date.parse(progress.requested_at)
              ? copy().waitingForCoverage
              : copy().queueWaiting(progress.retry_after_seconds)
            : progress.state === "SCANNING"
              ? copy().scanning
              : copy().reconciling;
          emit({ feedback: state.busy ? feedback : copy().stillChecking });
        } else {
          manualDeadline = 0;
          emit({
            busy: false,
            feedback: progress?.state === "COMPLETED"
              ? copy().notFoundCompleted
              : progress?.state === "FAILED"
                ? copy().verificationFailed
                : copy().syncing,
          });
        }
      }
      updateClock();
      schedule(interval());
    } catch (error) {
      const wasTimedOut =
        timedOut ||
        (controller.signal.aborted && isTimeoutError(controller.signal.reason)) ||
        isTimeoutError(error);
      if (
        !alive ||
        request !== generation ||
        (controller.signal.aborted && !wasTimedOut)
      )
        return;
      failures++;
      if (state.busy || state.reviewing) {
        const hasOrder = !!state.order;
        manualDeadline = 0;
        emit({
          busy: false,
          feedback: hasOrder
            ? copy().queryFailedOrder
            : copy().queryIncompleteMissing,
        });
      }
      emit({
        qrAvailable: false,
        message: wasTimedOut
          ? copy().refreshTimeout
          : copy().refreshUnavailable,
      });
      schedule(Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      if (active === controller) {
        active = undefined;
        inflight = undefined;
        if (manual && !checking && !state.order?.verification) {
          manualDeadline = 0;
          emit({ busy: false });
        }
      }
    }
    })();
    inflight = task;
    return task;
  }
  async function ensureLatest(): Promise<CheckoutSnapshot> {
    if (inflight) {
      await inflight;
      return state;
    }
    await refresh(false);
    return state;
  }
  return {
    getSnapshot: () => state,
    getServerSnapshot: () => serverSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    ensureLatest,
    returnToPayment() {
      updateClock();
      if (!state.reviewing || state.unavailable || !state.qrAvailable || state.suspended) return;
      verificationId = undefined;
      manualDeadline = 0;
      emit({ busy: Boolean(active), reviewing: false, feedback: "" });
    },
    setLocaleOverride(next: ResolvedCheckoutLocale | null) {
      localeOverride = next;
    },
    start() {
      if (state.visual === "NOT_FOUND" || !initial.apiUrl) return () => {};
      alive = true;
      const navigation = performance.getEntriesByType?.("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const loadingElapsed = Math.max(
        0,
        mono() - (navigation?.responseStart ?? 0),
      );
      serverTime = Math.max(serverTime, initial.serverTime + loadingElapsed);
      anchor = mono();
      wallAnchor = Date.now();
      const cooldown =
        Math.min(60, initial.initialError?.retryAfterSeconds ?? 0) * 1000;
      emit({ retryAt: cooldown ? Date.now() + cooldown : 0 });
      updateClock();
      if (!navigator.onLine) emit({ qrAvailable: false, message: copy().offline });
      tickTimer = setInterval(updateClock, 1000);
      listening = true;
      document.addEventListener("visibilitychange", visibility);
      window.addEventListener("offline", offline);
      window.addEventListener("online", online);
      window.addEventListener("pagehide", hide);
      window.addEventListener("pageshow", show);
      schedule(
        initial.initialError
          ? Math.max(2500, cooldown)
          : state.visual === "UNPAID"
            ? 1500
            : interval(),
      );
      // Publish readiness only after the clock and lifecycle guards are running.
      emit({ initialized: true });
      return () => {
        emit({ initialized: false });
        alive = false;
        abort();
        clearInterval(tickTimer);
        detach();
      };
    },
  };
}
