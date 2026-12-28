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

export function checkoutCountdown({ order, now, visual }: CheckoutSnapshot) {
  const seconds = order ? Math.max(0, Math.ceil((Date.parse(order.checkout.expires_at) - now) / 1000)) : 0;
  return { seconds, urgent: visual === "UNPAID" && seconds > 0 && seconds < 60 };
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
export function initialSnapshot(initial: CheckoutInitial, initialized: boolean): CheckoutSnapshot {
  return {
    initialized,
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
}

export function checkoutOrderLocale(initial: CheckoutInitial, order: CheckoutViewOrder | null) {
  const configured = order?.display?.locale;
  if (isResolvedCheckoutLocale(configured)) return configured;
  if (configured !== "auto") return initial.resolvedLocale ?? "zh-CN";
  if (initial.checkout?.display?.locale === "auto" && initial.resolvedLocale) {
    return initial.resolvedLocale;
  }
  return resolveCheckoutLocale("auto", typeof navigator !== "undefined" ? navigator.languages : null);
}

interface PendingRead {
  controller: AbortController;
  checking: boolean;
  done?: Promise<void>;
  timeout?: ReturnType<typeof setTimeout>;
}

export function createCheckoutController(initial: CheckoutInitial) {
  const listeners = new Set<() => void>();
  let state = initialSnapshot(initial, false);
  const serverSnapshot = state;
  let view = state;
  let returnSeconds: number | null = null;
  let events: AbortController | undefined;
  let pending: PendingRead | undefined;
  let failures = 0;
  let manualDeadline = 0;
  let verificationId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let clock = { server: initial.serverTime, mono: 0, wall: 0 };
  let localeOverride: ResolvedCheckoutLocale | null = null;

  const unavailable = () => document.hidden || !navigator.onLine;
  const serverNow = () =>
    clock.server + Math.max(0, performance.now() - clock.mono, Date.now() - clock.wall);
  const syncClock = (server: number) => {
    clock = { server, mono: performance.now(), wall: Date.now() };
  };
  const copy = (order = state.order) => {
    const locale = localeOverride && order?.display?.show_locale_toggle === true
      ? localeOverride
      : checkoutOrderLocale(initial, order);
    return getCheckoutMessages(locale).controller;
  };
  const interval = () =>
    ["UNPAID", "UNAVAILABLE", "RATE_LIMITED"].includes(state.visual) ? 2500 : 30000;

  function notify() {
    for (const listener of listeners) listener();
  }

  // Publish time, availability and expiry together with the order they describe.
  function emit(patch?: Partial<CheckoutSnapshot>) {
    state = { ...state, ...patch, now: serverNow(), unavailable: unavailable() };
    state.suspended = state.visual === "UNPAID" &&
      (!state.order || Date.parse(state.order.checkout.expires_at) <= state.now);
    // Publish every read to payment checks. The page only needs content changes
    // and clock boundaries, even if a poll returned a fresh copy of the same order.
    if ((patch && changed(patch)) || state.retryAt || state.suspended !== view.suspended ||
        state.unavailable !== view.unavailable || checkoutCountdown(state).urgent !== checkoutCountdown(view).urgent) {
      view = state;
    }
    notify();
  }

  function changed(patch: Partial<CheckoutSnapshot>) {
    if (!patch.order) return true;
    const keys = Object.keys(patch) as (keyof CheckoutSnapshot)[];
    return keys.some(key => key !== "order" && state[key] !== view[key])
      || JSON.stringify(patch.order) !== JSON.stringify(view.order);
  }

  function tick() {
    if (state.busy && manualDeadline && performance.now() >= manualDeadline) {
      manualDeadline = 0;
      emit({ busy: false, feedback: copy().stillChecking });
    } else {
      emit();
    }
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (state.initialized && state.visual !== "NOT_FOUND" && !unavailable()) {
      timer = setTimeout(
        () => void refresh(),
        Math.max(250, delay, state.retryAt - Date.now()),
      );
    }
  }

  function cancelRead() {
    clearTimeout(timer);
    const previous = pending;
    pending = undefined;
    clearTimeout(previous?.timeout);
    previous?.controller.abort();
  }

  function pause(message = state.message) {
    cancelRead();
    emit({
      busy: false,
      feedback: "",
      message,
      qrAvailable: false,
      revalidatingAfterRestore: state.revalidatingAfterRestore || state.visual === "CONFIRMED",
    });
  }

  function visibility() {
    if (!state.initialized) return;
    clearInterval(tickTimer);
    if (document.hidden) {
      pause();
    } else {
      tick();
      tickTimer = setInterval(tick, 1000);
      void refresh();
    }
  }

  function online() {
    if (!state.initialized || !navigator.onLine) return;
    failures = 0;
    emit({
      message: document.hidden ? "" : copy().online,
      qrAvailable: false,
      revalidatingAfterRestore: state.revalidatingAfterRestore || state.visual === "CONFIRMED",
    });
    if (!document.hidden) void refresh();
  }

  function hide() {
    cancelRead();
    clearInterval(tickTimer);
    emit({ initialized: false, busy: false, feedback: "" });
  }

  function show(event: PageTransitionEvent) {
    if (!event.persisted) return;
    syncClock(serverNow());
    cancelRead();
    emit({
      initialized: true,
      revalidatingAfterRestore: true,
      busy: false,
      feedback: "",
      qrAvailable: false,
      message: !navigator.onLine ? copy().offline : Date.now() < state.retryAt ? state.message : "",
    });
    visibility();
  }

  function progress(order: CheckoutViewOrder, reviewing: boolean, checking: boolean) {
    if (!reviewing) {
      manualDeadline = 0;
      verificationId = undefined;
      return { busy: false, feedback: "" };
    }
    // A cached GET from a different check cannot describe this click.
    if (checking) verificationId = order.verification?.id;
    const step = order.verification?.id === verificationId ? order.verification : undefined;
    const text = copy(order);
    if (!step || step.state === "COMPLETED" || step.state === "FAILED") {
      manualDeadline = 0;
      return {
        busy: false,
        feedback: !step ? text.syncing
          : step.state === "COMPLETED" ? text.notFoundCompleted : text.verificationFailed,
      };
    }

    if (performance.now() >= manualDeadline) return { busy: false, feedback: text.stillChecking };
    const feedback = step.state === "SCANNING"
      ? text.scanning
      : step.state === "RECONCILING"
        ? text.reconciling
        : step.covered_until && Date.parse(step.covered_until) <= Date.parse(step.requested_at)
          ? text.waitingForCoverage
          : text.queueWaiting(step.retry_after_seconds);
    return { busy: true, feedback };
  }

  function failed(response?: Response, timedOut = false) {
    if (response?.status === 404) {
      events?.abort();
      clearInterval(tickTimer);
      emit({
        visual: "NOT_FOUND",
        order: null,
        message: "",
        feedback: "",
        busy: false,
        reviewing: false,
        qrAvailable: false,
        revalidatingAfterRestore: false,
      });
      return;
    }
    const text = copy();
    const limited = response?.status === 429;
    const retryAfter = response?.headers.get("retry-after") ?? null;
    const count = failures++;
    // A short Retry-After must not accelerate polling on a shared network.
    const delay = limited
      ? Math.max(
          interval(),
          retryDelay(retryAfter, 2500),
          Math.min(30000, 2500 * 2 ** Math.min(count, 4)) + Math.floor(Math.random() * 750),
        )
      : retryDelay(retryAfter, Math.min(30000, 1000 * 2 ** Math.min(failures, 5)));
    const serviceDown = response?.status === 503;
    const visual = serviceDown ? "UNAVAILABLE" : limited && !state.order ? "RATE_LIMITED" : state.visual;
    let feedback = state.feedback;
    if (state.reviewing || state.busy) {
      manualDeadline = 0;
      feedback = !state.order
        ? text.queryIncompleteMissing
        : response ? text.queryIncompleteOrder : text.queryFailedOrder;
    }
    emit({
      visual,
      feedback,
      busy: false,
      qrAvailable: false,
      message: limited
        ? text.rateLimited
        : serviceDown ? "" : timedOut ? text.refreshTimeout : text.refreshUnavailable,
      // Manual/visibility retries may bypass local backoff, never a server deadline.
      retryAt: limited || retryAfter !== null ? Date.now() + delay : 0,
    });
    schedule(delay);
  }

  function canCheckNow() {
    return (
      state.initialized &&
      !state.revalidatingAfterRestore &&
      state.visual === "UNPAID" &&
      state.qrAvailable &&
      state.order?.checkout.status === "OPEN" &&
      state.order.payment.status === "UNPAID" &&
      // A click can land between the actual expiry and the next countdown tick.
      Date.parse(state.order.checkout.expires_at) > serverNow()
    );
  }

  async function refresh(manual = false) {
    if (!state.initialized || unavailable() || state.visual === "NOT_FOUND") return;
    // An explicit check can replace a background GET, never an active check.
    if (manual ? state.busy || pending?.checking : pending) return;
    if (Date.now() < state.retryAt) {
      schedule(state.retryAt - Date.now());
      return;
    }
    const reviewing = manual && canCheckNow();
    const checking = reviewing && !initial.demoMode;
    const target = new URL(initial.apiUrl + (checking ? "/check" : ""), location.origin);
    if (!isSameOriginUrl(target, location.href)) return;
    cancelRead();
    const request: PendingRead = { controller: new AbortController(), checking };
    pending = request;
    if (manual) {
      if (reviewing) verificationId = undefined;
      manualDeadline = performance.now() + 30000;
      emit({
        busy: true,
        reviewing: reviewing || state.reviewing,
        feedback: reviewing ? copy().checking : "",
      });
    }
    request.done = requestStatus(request, target, manual);
    return request.done;
  }

  async function requestStatus(request: PendingRead, target: URL, manual: boolean) {
    const { controller, checking } = request;
    const start = performance.now();
    request.timeout = setTimeout(() => {
      controller.abort(new DOMException("刷新超时", "TimeoutError"));
    }, 10000);
    try {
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
      if (pending !== request) return;
      controller.signal.throwIfAborted();
      if (!response.ok) return failed(response);

      const payload = await response.json();
      if (pending !== request) return;
      controller.signal.throwIfAborted();
      const order = parseCheckoutPayload(payload, initial.internalReturnUrl);
      const date = Date.parse(response.headers.get("date") ?? "");
      if (Number.isFinite(date)) {
        // HTTP Date has whole-second precision. Cap the downlink estimate so
        // a slow uplink or server stall cannot prematurely close payment.
        const downlinkMargin = Math.min(1000, Math.round(Math.max(0, performance.now() - start) / 2));
        syncClock(date + 1000 + downlinkMargin);
      }
      failures = 0;
      const visual = checkoutState(order);
      const reviewing = visual === "UNPAID" && state.reviewing;
      emit({
        order,
        visual,
        message: "",
        retryAt: 0,
        qrAvailable: Boolean(initial.qrUrl) && !unavailable(),
        reviewing,
        ...progress(order, reviewing, checking),
        revalidatingAfterRestore: false,
      });
      schedule(interval());
    } catch (error) {
      if (pending !== request) return;
      const timedOut = controller.signal.aborted ||
        (typeof error === "object" && error !== null && "name" in error && error.name === "TimeoutError");
      failed(undefined, timedOut);
    } finally {
      clearTimeout(request.timeout);
      if (pending === request) pending = undefined;
    }
  }

  return {
    getSnapshot: () => state,
    getViewSnapshot: () => view,
    getServerSnapshot: () => serverSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    async ensureLatest() {
      await (pending?.done ?? refresh());
      return state;
    },
    currentPayment() {
      return !state.reviewing && !unavailable() && canCheckNow()
        ? state.order?.payment_instructions
        : null;
    },
    getReturnSeconds: () => returnSeconds,
    startAutoReturn(seconds: number, onElapsed: () => void) {
      returnSeconds = seconds;
      notify();
      const interval = window.setInterval(() => {
        if (unavailable()) return;
        // The final second can coincide with the scheduled 30s payment check.
        if (seconds === 1) {
          if (pending || !state.initialized || state.revalidatingAfterRestore ||
              state.visual !== "CONFIRMED" || state.message) return;
          window.clearInterval(interval);
          onElapsed();
          return;
        }
        returnSeconds = --seconds;
        notify();
      }, 1000);
      return () => {
        window.clearInterval(interval);
        returnSeconds = null;
      };
    },
    returnToPayment() {
      tick();
      if (!state.reviewing || state.unavailable || !state.qrAvailable || state.suspended) return;
      verificationId = undefined;
      manualDeadline = 0;
      emit({ busy: Boolean(pending?.checking), reviewing: false, feedback: "" });
    },
    setLocaleOverride(next: ResolvedCheckoutLocale | null) {
      localeOverride = next;
    },
    start() {
      if (state.visual === "NOT_FOUND" || !initial.apiUrl) return () => {};
      const owner = events ?? new AbortController();
      const stop = () => {
        if (events !== owner) return;
        events = undefined;
        owner.abort();
        hide();
      };
      if (events) return stop;
      events = owner;

      const navigation = performance.getEntriesByType?.("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      const elapsed = Math.max(0, performance.now() - (navigation?.responseStart ?? 0));
      syncClock(Math.max(clock.server, initial.serverTime + elapsed));
      const cooldown = Math.min(60, initial.initialError?.retryAfterSeconds ?? 0) * 1000;

      const options = { signal: owner.signal };
      document.addEventListener("visibilitychange", visibility, options);
      window.addEventListener("offline", () => {
        if (state.initialized) pause(copy().offline);
      }, options);
      window.addEventListener("online", online, options);
      window.addEventListener("pagehide", hide, options);
      window.addEventListener("pageshow", show, options);
      if (!document.hidden) tickTimer = setInterval(tick, 1000);
      emit({
        initialized: true,
        retryAt: cooldown ? Date.now() + cooldown : 0,
        qrAvailable: !unavailable() && state.qrAvailable,
        revalidatingAfterRestore: unavailable() && state.visual === "CONFIRMED",
        message: navigator.onLine ? "" : copy().offline,
      });
      schedule(
        initial.initialError
          ? Math.max(2500, cooldown)
          : state.visual === "UNPAID" ? 1500 : interval(),
      );
      return stop;
    },
  };
}
