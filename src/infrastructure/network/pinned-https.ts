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
