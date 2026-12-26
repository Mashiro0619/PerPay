import { isIP } from "node:net";

import { ipv6Groups } from "./ip-policy.ts";

/** Shared /64 budgets prevent cheap IPv6 interface-address rotation. */
export function aggregateRateLimitSource(sourceAddress: string): string {
  if (isIP(sourceAddress) !== 6 || sourceAddress.includes("%")) return sourceAddress;
  const groups = ipv6Groups(sourceAddress);
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xffff
  ) {
    return [
      groups[6]! >> 8,
      groups[6]! & 0xff,
      groups[7]! >> 8,
      groups[7]! & 0xff,
    ].join(".");
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(":")}::/64`;
}
