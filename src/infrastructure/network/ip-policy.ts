import { BlockList, isIP, SocketAddress } from "node:net";
import type { TrustedProxyPolicy } from "./trusted-proxy.ts";
const canonicalPrefixPattern = /^(?:0|[1-9][0-9]*)$/;
const ipv4MappedPattern = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAX = 0xffff_ffff;
const IPV4_MAPPED_START = 0xffff_0000_0000n;
const IPV4_MAPPED_END = 0xffff_ffff_ffffn;
const IPV6_MAX = (1n << 128n) - 1n;
const IPV6_GLOBAL_UNICAST_START = 0x2000_0000_0000_0000_0000_0000_0000_0000n;
const IPV6_GLOBAL_UNICAST_END = 0x3fff_ffff_ffff_ffff_ffff_ffff_ffff_ffffn;

function ipv4ToUint32(address: string): number {
  const parts = address.split(".");
  return (
    ((Number(parts[0]) << 24) |
      (Number(parts[1]) << 16) |
      (Number(parts[2]) << 8) |
      Number(parts[3])) >>> 0
  );
}

function ipv6ToBigInt(address: string): bigint {
  let normalized = address;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const v4 = ipv4ToUint32(normalized.slice(lastColon + 1));
    normalized = `${normalized.slice(0, lastColon + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  let groups: string[];
  if (normalized.includes("::")) {
    const [leftRaw = "", rightRaw = ""] = normalized.split("::");
    const left = leftRaw === "" ? [] : leftRaw.split(":");
    const right = rightRaw === "" ? [] : rightRaw.split(":");
    const zeros = Array.from({ length: 8 - left.length - right.length }, () => "0");
    groups = [...left, ...zeros, ...right];
  } else {
    groups = normalized.split(":");
  }
  let value = 0n;
  for (const group of groups) {
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

function ipv4RangeForSubnet(
  address: string,
  family: 4 | 6,
  prefix: number,
): readonly [number, number] | null {
  if (family === 4) {
    const ip = ipv4ToUint32(address);
    const mask = prefix === 32 ? IPV4_MAX : ((IPV4_MAX << (32 - prefix)) >>> 0);
    const start = (ip & mask) >>> 0;
    const end = (start | (~mask >>> 0)) >>> 0;
    return [start, end];
  }
  const ip6 = ipv6ToBigInt(address);
  const hostBits = 128n - BigInt(prefix);
  const hostMask = (1n << hostBits) - 1n;
  const start6 = ip6 & (IPV6_MAX ^ hostMask);
  const end6 = start6 | hostMask;
  if (end6 < IPV4_MAPPED_START || start6 > IPV4_MAPPED_END) return null;
  const start = Number((start6 > IPV4_MAPPED_START ? start6 : IPV4_MAPPED_START) - IPV4_MAPPED_START);
  const end = Number((end6 < IPV4_MAPPED_END ? end6 : IPV4_MAPPED_END) - IPV4_MAPPED_START);
  return [start, end];
}

function ipv6RangeForSubnet(
  address: string,
  prefix: number,
): readonly [bigint, bigint] {
  const ip6 = ipv6ToBigInt(address);
  const hostBits = 128n - BigInt(prefix);
  const hostMask = (1n << hostBits) - 1n;
  const start6 = ip6 & (IPV6_MAX ^ hostMask);
  const end6 = start6 | hostMask;
  return [start6, end6];
}

function coversBigIntRange(
  intervals: readonly (readonly [bigint, bigint])[],
  targetStart: bigint,
  targetEnd: bigint,
): boolean {
  const clipped: Array<readonly [bigint, bigint]> = [];
  for (const [start, end] of intervals) {
    if (end < targetStart || start > targetEnd) continue;
    clipped.push([
      start > targetStart ? start : targetStart,
      end < targetEnd ? end : targetEnd,
    ]);
  }
  if (clipped.length === 0) return false;
  clipped.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (clipped[0]![0] !== targetStart) return false;
  let reach = clipped[0]![1];
  for (let index = 1; index < clipped.length; index += 1) {
    const [start, end] = clipped[index]!;
    if (start > reach + 1n) return false;
    if (end > reach) reach = end;
    if (reach >= targetEnd) return true;
  }
  return reach >= targetEnd;
}

function coversEntireIpv6Space(
  intervals: readonly (readonly [bigint, bigint])[],
): boolean {
  if (intervals.length === 0) return false;
  // Reject covering the entire IPv6 address space, covering all native IPv6
  // outside ::ffff:0:0/96, or covering the entire IANA global unicast space (2000::/3).
  if (coversBigIntRange(intervals, 0n, IPV6_MAX)) return true;
  if (
    coversBigIntRange(intervals, 0n, IPV4_MAPPED_START - 1n) &&
    coversBigIntRange(intervals, IPV4_MAPPED_END + 1n, IPV6_MAX)
  ) {
    return true;
  }
  if (coversBigIntRange(intervals, IPV6_GLOBAL_UNICAST_START, IPV6_GLOBAL_UNICAST_END)) {
    return true;
  }
  return false;
}

function coversEntireIpv4Space(intervals: readonly (readonly [number, number])[]): boolean {
  if (intervals.length === 0) return false;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  if (sorted[0]![0] !== 0) return false;
  let reach = sorted[0]![1];
  for (let index = 1; index < sorted.length; index += 1) {
    const [start, end] = sorted[index]!;
    if (start > reach + 1) return false;
    if (end > reach) reach = end;
    if (reach >= IPV4_MAX) return true;
  }
  return reach >= IPV4_MAX;
}

export function createIpPolicy(
  entries: readonly string[],
  preserveMappedIpv6Prefixes = false,
  rejectAllSpace = preserveMappedIpv6Prefixes,
): TrustedProxyPolicy {
  const blockList = new BlockList();
  const ipv4Intervals: Array<readonly [number, number]> = [];
  const ipv6Intervals: Array<readonly [bigint, bigint]> = [];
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
      const range = ipv4RangeForSubnet(address, family, prefix);
      if (range !== null) {
        if (range[0] === 0 && range[1] === IPV4_MAX) {
          throw new Error(`IP policy must not allow the entire IPv4 space: ${entry}`);
        }
        ipv4Intervals.push(range);
      }
      if (family === 6) {
        const range6 = ipv6RangeForSubnet(address, prefix);
        if (coversEntireIpv6Space([range6])) {
          throw new Error(`IP policy must not allow the entire IPv6 space: ${entry}`);
        }
        ipv6Intervals.push(range6);
      }
    }
    blockList.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
  }
  if (preserveMappedIpv6Prefixes && rejectAllSpace && coversEntireIpv4Space(ipv4Intervals)) {
    throw new Error("IP policy must not allow the entire IPv4 space");
  }
  if (preserveMappedIpv6Prefixes && rejectAllSpace && coversEntireIpv6Space(ipv6Intervals)) {
    throw new Error("IP policy must not allow the entire IPv6 space");
  }

  const cidrs = Object.freeze([...entries]);
  return Object.freeze({
    cidrs,
    isTrusted(address: string): boolean {
      const normalized = normalizeIpAddress(address);
      if (normalized === undefined) return false;
      return blockList.check(
        normalized,
        isIP(normalized) === 4 ? "ipv4" : "ipv6",
      );
    },
  });
}

export function normalizeIpAddress(
  value: string | undefined,
): string | undefined {
  if (value === undefined || value.length === 0) return undefined;
  const family = isIP(value);
  if (family === 4) return SocketAddress.parse(`${value}:0`)?.address;
  if (family === 6) {
    const canonical = SocketAddress.parse(`[${value}]:0`)?.address;
    if (canonical === undefined) return undefined;
    const mapped = ipv4MappedPattern.exec(canonical);
    if (mapped && isIP(mapped[1]!) === 4) return mapped[1]!;
    return canonical;
  }
  return undefined;
}
