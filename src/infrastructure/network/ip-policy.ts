import { BlockList, isIP, SocketAddress } from "node:net";
import type { TrustedProxyPolicy } from "./trusted-proxy.ts";

const canonicalPrefixPattern = /^(?:0|[1-9][0-9]*)$/;
const ipv4MappedPattern = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_START = 0xffff_0000_0000n;
const IPV4_MAPPED_END = 0xffff_ffff_ffffn;
const IPV6_GLOBAL_UNICAST_START = 0x2000_0000_0000_0000_0000_0000_0000_0000n;
const IPV6_GLOBAL_UNICAST_END = 0x3fff_ffff_ffff_ffff_ffff_ffff_ffff_ffffn;

/** Expand a validated unscoped IPv6 literal, including a dotted IPv4 tail. */
export function ipv6Groups(address: string): readonly number[] {
  const [head = "", tail] = address.split("::");
  const groups = parseHalf(head);
  if (tail === undefined) return groups;
  const suffix = parseHalf(tail);
  while (groups.length + suffix.length < 8) groups.push(0);
  return groups.concat(suffix);
}

function parseHalf(text: string): number[] {
  if (!text) return [];
  const groups: number[] = [];
  for (const part of text.split(":")) {
    if (part.includes(".")) {
      const octets = part.split(".").map(Number);
      groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
    } else {
      groups.push(Number.parseInt(part, 16));
    }
  }
  return groups;
}

type IpRange = readonly [start: bigint, end: bigint];

// Treat IPv4 as ::ffff:0:0/96 for coverage only. This catches unions of native
// and mapped CIDRs without changing the spelling or prefix used by BlockList.
function subnetRange(address: string, family: 4 | 6, prefix: number): IpRange {
  const groups = family === 4 ? parseHalf(address) : ipv6Groups(address);
  let value = family === 4 ? 0xffffn : 0n;
  for (const group of groups) value = (value << 16n) | BigInt(group);
  const hostBits = BigInt((family === 4 ? 32 : 128) - prefix);
  const mask = (1n << hostBits) - 1n;
  return [value & ~mask, value | mask];
}

function covers(ranges: readonly IpRange[], first: bigint, last: bigint): boolean {
  let next = first;
  for (const [start, end] of ranges) {
    if (start > next) return false;
    if (end < next) continue;
    if (end >= last) return true;
    next = end + 1n;
  }
  return false;
}

function rejectWildcard(ranges: readonly IpRange[], entry?: string): void {
  const suffix = entry === undefined ? "" : `: ${entry}`;
  if (covers(ranges, IPV4_MAPPED_START, IPV4_MAPPED_END)) {
    throw new Error(`IP policy must not allow the entire IPv4 space${suffix}`);
  }
  // All IPv6 space, with or without the IPv4-mapped block, also covers 2000::/3.
  if (covers(ranges, IPV6_GLOBAL_UNICAST_START, IPV6_GLOBAL_UNICAST_END)) {
    throw new Error(`IP policy must not allow the entire IPv6 space${suffix}`);
  }
}

export function createIpPolicy(
  entries: readonly string[],
  preserveMappedIpv6Prefixes = false,
  rejectAllSpace = preserveMappedIpv6Prefixes,
): TrustedProxyPolicy {
  const blockList = new BlockList();
  const ranges: IpRange[] = [];
  for (const entry of entries) {
    const separator = entry.lastIndexOf("/");
    const addressText = separator === -1 ? entry : entry.slice(0, separator);
    const prefixText =
      separator === -1 ? undefined : entry.slice(separator + 1);
    // Administrator IPv6 CIDRs retain IPv6 prefix widths, even in dotted mapped notation.
    // The default preserves the historical trusted-proxy configuration behavior.
    const address = preserveMappedIpv6Prefixes && prefixText !== undefined && isIP(addressText) === 6
      ? SocketAddress.parse(`[${addressText}]:0`)?.address
      : normalizeIpAddress(addressText);
    if (
      address === undefined ||
      (separator !== -1 && entry.indexOf("/") !== separator)
    ) {
      throw new Error(`IP policy contains an invalid address: ${entry}`);
    }
    const family = isIP(address);
    const maximumPrefix = family === 4 ? 32 : 128;
    const prefix =
      prefixText === undefined
        ? maximumPrefix
        : canonicalPrefixPattern.test(prefixText)
          ? Number(prefixText)
          : Number.NaN;
    if (!Number.isSafeInteger(prefix) || prefix < 1 || prefix > maximumPrefix) {
      throw new Error(`IP policy contains an invalid prefix: ${entry}`);
    }
    if (preserveMappedIpv6Prefixes && rejectAllSpace && (family === 4 || family === 6)) {
      const range = subnetRange(address, family, prefix);
      rejectWildcard([range], entry);
      ranges.push(range);
    }
    blockList.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  if (ranges.length > 1) {
    ranges.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    rejectWildcard(ranges);
  }

  const cidrs = Object.freeze([...entries]);
  return Object.freeze({
    cidrs,
    isTrusted(address: string): boolean {
      const normalized = normalizeIpAddress(address);
      if (normalized === undefined) return false;
      return blockList.check(normalized, normalized.includes(":") ? "ipv6" : "ipv4");
    },
  });
}

export function normalizeIpAddress(
  value: string | undefined,
): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  const family = isIP(value);
  // isIP accepts only canonical dotted decimal for IPv4.
  if (family === 4) return String(value);
  if (family === 6) {
    const canonical = SocketAddress.parse(`[${value}]:0`)?.address;
    if (canonical === undefined) return undefined;
    const mapped = ipv4MappedPattern.exec(canonical);
    if (mapped && isIP(mapped[1]!) === 4) return mapped[1]!;
    return canonical;
  }
  return undefined;
}
