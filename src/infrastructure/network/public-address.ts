import { BlockList, isIP } from "node:net";

const blockedIpv4Addresses = createBlockedIpv4AddressList();
const globallyRoutedIpv6Addresses = new BlockList();
globallyRoutedIpv6Addresses.addSubnet("2000::", 3, "ipv6");

export function runWithDeadline<T>(
  operation: Promise<T>,
  deadline: number,
  signal: AbortSignal | undefined,
  clock: {
    readonly now: () => number;
    readonly scheduleTimeout: (callback: () => void, delayMilliseconds: number) => NodeJS.Timeout;
    readonly cancelTimeout: (timer: NodeJS.Timeout) => void;
  },
  errors: {
    readonly onTimeout: () => Error;
    readonly onAbort: () => Error;
    readonly cancelOperation?: (() => void) | undefined;
  },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clock.cancelTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      callback();
    };
    const stop = (error: Error) =>
      finish(() => {
        try {
          errors.cancelOperation?.();
        } catch {
          // Best-effort cancellation must never escape async timer/abort callbacks.
        } finally {
          reject(error);
        }
      });
    const onAbort = () => stop(errors.onAbort());
    // Always attach handlers to `operation` before any early return so cancelling
    // an underlying operation at a tight deadline never leaves an unhandled rejection.
    operation.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    const remainingMilliseconds = Math.floor(deadline - clock.now());
    if (!Number.isFinite(remainingMilliseconds) || remainingMilliseconds < 1) {
      stop(errors.onTimeout());
      return;
    }
    timer = clock.scheduleTimeout(() => stop(errors.onTimeout()), remainingMilliseconds);
    timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const dnsLabelPattern = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/i;

export function isValidWebhookDnsHostname(hostname: string): boolean {
  if (
    hostname.length === 0 ||
    hostname.endsWith(".") ||
    Buffer.byteLength(hostname, "utf8") > 253 ||
    isIP(hostname) !== 0
  ) {
    return false;
  }
  const labels = hostname.split(".");
  if (labels.length < 2) {
    return false;
  }
  return labels.every((label) =>
    Buffer.byteLength(label, "utf8") <= 63 && dnsLabelPattern.test(label)
  );
}

/**
 * Conservative public-address policy for user-configurable outbound targets.
 *
 * Unlike a fixed provider gateway, a webhook hostname is user-controlled. A
 * resolution is therefore accepted only when every address is globally
 * routable. The policy intentionally rejects the complete IANA 2001::/23
 * special-purpose block instead of maintaining narrow anycast exceptions.
 */
export const isPublicWebhookAddress = publicAddressPolicy([["2001::", 23]]);

export const isPublicProviderAddress = publicAddressPolicy([
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:20::", 28],
]);

function publicAddressPolicy(specialRanges: readonly [string, number][]) {
  const blocked = new BlockList();
  blocked.addSubnet("2001:db8::", 32, "ipv6");
  blocked.addSubnet("2002::", 16, "ipv6");
  blocked.addSubnet("3fff::", 20, "ipv6");
  for (const [network, prefix] of specialRanges) blocked.addSubnet(network, prefix, "ipv6");

  return (address: string, family: number): boolean => {
    if (isIP(address) !== family) return false;
    if (family === 4) return !blockedIpv4Addresses.check(address, "ipv4");
    return family === 6 &&
      globallyRoutedIpv6Addresses.check(address, "ipv6") && !blocked.check(address, "ipv6");
  };
}

function createBlockedIpv4AddressList(): BlockList {
  const blocked = new BlockList();
  for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
  ] as const) {
    blocked.addSubnet(network, prefix, "ipv4");
  }
  return blocked;
}
