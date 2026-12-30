// SPDX-License-Identifier: MIT
export const TRIGGER_REASON = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function checkedInteger(value: number, min: number, max: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${label} is invalid`);
  return value;
}

export function schedulerClock(clock: (() => number) | undefined, label: string) {
  const read = clock ?? (() => Date.now());
  return () => checkedInteger(read(), 0, Number.MAX_SAFE_INTEGER, label);
}

export function startInterval(milliseconds: number, trigger: () => Promise<unknown>): NodeJS.Timeout {
  const timer = setInterval(() => { void trigger().catch(() => undefined); }, milliseconds);
  timer.unref();
  return timer;
}

export function notifyObserver<T extends readonly unknown[]>(observer: ((...args: T) => void) | undefined, ...args: T): void {
  try {
    observer?.(...args);
  } catch {
    // Operational observers cannot change task results or reject scheduler promises.
  }
}

/** Each scheduler decides which work renews freshness and which failures count. */
export class SchedulerProgress<ExtraState extends string = never> {
  state: "idle" | "running" | "healthy" | "degraded" | "stopped" | ExtraState = "idle";
  lastAttemptAt: number | null = null;
  lastSuccessAt: number | null = null;
  lastErrorCode: string | null = null;
  consecutiveFailures = 0;

  fail(code: string | null): void {
    this.state = "degraded";
    this.lastErrorCode = code;
    this.consecutiveFailures++;
  }

  resetFailures(continuation: string | null = null): void {
    this.lastErrorCode = continuation;
    this.consecutiveFailures = 0;
  }

  snapshot(inFlight: boolean) {
    return {
      state: this.state,
      inFlight,
      lastAttemptAt: this.lastAttemptAt,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorCode: this.lastErrorCode,
      consecutiveFailures: this.consecutiveFailures,
    } as const;
  }
}

export type SchedulerHealth = ReturnType<SchedulerProgress["snapshot"]>;

/** Publish accepted work before calling a provider, observer or transport.
 * Closing stops admission immediately. Every caller joins the same drain,
 * while a failed final persistence step remains retryable.
 */
export class SchedulerRuns<T> {
  readonly #active = new Set<Promise<T>>();
  #stopped = false;
  #closing: Promise<void> | undefined;

  get stopped() { return this.#stopped; }
  get size() { return this.#active.size; }
  get current() { return this.#active.values().next().value; }

  run<R extends T>(start: () => Promise<R>, released?: () => void): Promise<R> {
    if (this.#stopped) return Promise.reject(new Error("scheduler is stopped"));
    const task = Promise.withResolvers<R>();
    const result = task.promise.finally(() => {
      this.#active.delete(result);
      released?.();
    });
    this.#active.add(result);
    try { task.resolve(start()); }
    catch (error) { task.reject(error); }
    return result;
  }

  stop(cancel: () => void | Promise<void>, finish?: () => void | Promise<void>): Promise<void> {
    if (this.#closing) return this.#closing;
    const drain = Promise.withResolvers<void>();
    this.#stopped = true;
    this.#closing = drain.promise;
    this.#drain(cancel, finish).then(drain.resolve, error => {
      this.#closing = undefined;
      drain.reject(error);
    });
    return drain.promise;
  }

  async #drain(cancel: () => void | Promise<void>, finish?: () => void | Promise<void>) {
    try { await cancel(); } finally { await Promise.allSettled(this.#active); }
    await finish?.();
  }
}
