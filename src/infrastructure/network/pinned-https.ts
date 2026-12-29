import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { performance } from "node:perf_hooks";

import { startHostnameResolution, type StartHostnameResolution } from "./cancellable-dns.ts";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

interface PinnedRequestOptions extends RequestOptions {
  readonly autoSelectFamily: true;
  readonly agent: false;
}

export interface TransportDependencies {
  readonly startHostnameResolution: StartHostnameResolution;
  readonly request: (
    options: PinnedRequestOptions,
    onResponse: (response: IncomingMessage) => void,
  ) => ClientRequest;
  readonly now: () => number;
  readonly scheduleTimeout: (callback: () => void, delay: number) => NodeJS.Timeout;
  readonly cancelTimeout: (timer: NodeJS.Timeout) => void;
}

export function transportDependencies(test: Partial<TransportDependencies>): TransportDependencies {
  return Object.freeze({
    startHostnameResolution: test.startHostnameResolution ?? startHostnameResolution,
    request: test.request ?? httpsRequest,
    now: test.now ?? (() => performance.now()),
    scheduleTimeout: test.scheduleTimeout ?? setTimeout,
    cancelTimeout: test.cancelTimeout ?? clearTimeout,
  });
}

/** Keep SNI and Host on the original endpoint. Never resolve again or reuse a pooled connection. */
export function pinnedHttpsOptions(
  endpoint: URL,
  addresses: readonly ResolvedAddress[],
): PinnedRequestOptions {
  const { hostname } = endpoint;
  return {
    protocol: "https:",
    hostname,
    port: endpoint.port || 443,
    servername: hostname,
    maxHeaderSize: 16 * 1024,
    autoSelectFamily: true,
    agent: false,
    lookup: (host, options, callback) => {
      const first = addresses[0];
      if (host !== hostname || !first) {
        callback(new Error("No approved addresses for HTTPS request host"), "", 4);
      } else if (options.all) {
        callback(null, addresses.map(({ address, family }) => ({ address, family })));
      } else {
        callback(null, first.address, first.family);
      }
    },
  };
}

interface Exchange<T> {
  readonly settled: boolean;
  complete(value: T): void;
  reject(reason: unknown): void;
  stop(error: Error): void;
}

interface PinnedExchange<T> {
  dependencies: TransportDependencies;
  deadline: number;
  signal: AbortSignal | undefined;
  options(): PinnedRequestOptions;
  body: Buffer | undefined;
  destroyUnsent(request: ClientRequest, reason: Error | undefined): void;
  cancelled(beforeSend: boolean): Error;
  timedOut(): Error;
  setupError(cause: unknown): Error;
  connectionError(cause: NodeJS.ErrnoException, exchange: Exchange<T>): void;
  upgradeError?(): Error;
  receive(incoming: IncomingMessage, exchange: Exchange<T>): void;
}

/** Own the clock, abort listener and sockets for exactly one pinned connection.
 * Protocol handlers decide what a complete response or partial failure means. */
export function requestPinned<T>(plan: PinnedExchange<T>): Promise<T> {
  const { dependencies, deadline, signal } = plan;
  return new Promise<T>((resolve, reject) => {
    let request: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let timer: NodeJS.Timeout | undefined;
    let dispatched = false;
    let stopped: Error | undefined;

    function finish() {
      if (exchange.settled) return false;
      exchange.settled = true;
      if (timer) dependencies.cancelTimeout(timer);
      signal?.removeEventListener("abort", abort);
      return true;
    }

    const exchange = {
      settled: false,
      complete(value: T) {
        if (finish()) resolve(value);
      },
      reject(reason: unknown) {
        if (finish()) reject(reason);
      },
      stop(error: Error) {
        if (!finish()) return;
        stopped = error;
        reject(error);
        response?.destroy();
        request?.destroy(error);
      },
    };
    function abort() {
      if (!exchange.settled) exchange.stop(plan.cancelled(!dispatched));
    }
    function timeout() {
      if (!exchange.settled) exchange.stop(plan.timedOut());
    }

    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    const remaining = Math.floor(deadline - dependencies.now());
    if (remaining < 1) return timeout();
    timer = dependencies.scheduleTimeout(timeout, remaining);
    if (exchange.settled) return dependencies.cancelTimeout(timer);
    timer.unref();

    try {
      const options = plan.options();
      if (exchange.settled) return;
      request = dependencies.request(options, incoming => {
        if (exchange.settled) {
          incoming.destroy();
          return;
        }
        response = incoming;
        plan.receive(incoming, exchange);
      });
      request.once("error", (cause: NodeJS.ErrnoException) => {
        if (!exchange.settled) plan.connectionError(cause, exchange);
      });
      const upgradeError = plan.upgradeError;
      if (upgradeError) {
        request.once("upgrade", (_response, socket) => {
          socket.destroy();
          if (!exchange.settled) exchange.stop(upgradeError());
        });
      }
      // A synchronous callback can cancel the operation before request() returns.
      if (exchange.settled) {
        plan.destroyUnsent(request, stopped);
        return;
      }
      dispatched = true;
      if (plan.body) request.write(plan.body);
      if (!exchange.settled) request.end();
    } catch (cause) {
      if (!exchange.settled) exchange.stop(plan.setupError(cause));
    }
  });
}
