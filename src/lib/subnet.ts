/* Subnet calculator: IPv4 and IPv6 math on BigInt.
   No UI and no app imports here, so scripts/test-subnet.mjs can run it in Node. */

export type Family = 4 | 6;
export interface Net {
  family: Family;
  /** Network address (host bits zero). */
  base: bigint;
  prefix: number;
}

const BITS = (f: Family) => (f === 4 ? 32 : 128);
const ONES = (n: number) => (1n << BigInt(n)) - 1n;
export const maskOf = (f: Family, prefix: number) => ONES(BITS(f)) ^ ONES(BITS(f) - prefix);
export const size = (n: Net) => 1n << BigInt(BITS(n.family) - n.prefix);
export const last = (n: Net) => n.base + size(n) - 1n;
export const netOf = (family: Family, addr: bigint, prefix: number): Net => ({ family, base: addr & maskOf(family, prefix), prefix });
export const contains = (n: Net, family: Family, addr: bigint) => family === n.family && addr >= n.base && addr <= last(n);

// ---------- text ⇄ number ----------

export function parse4(s: string): bigint | null {
  const p = s.trim().split(".");
  if (p.length !== 4) return null;
  let v = 0n;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return null;
    v = (v << 8n) | BigInt(Number(x));
  }
  return v;
}

export function parse6(s: string): bigint | null {
  s = s.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!s.includes(":") || /[^0-9a-fA-F:.]/.test(s)) return null;
  // A dotted IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const tail = s.match(/(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = parse4(tail[2]);
    if (v4 == null) return null;
    s = tail[1] + (v4 >> 16n).toString(16) + ":" + (v4 & 0xffffn).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (h: string) => (h ? h.split(":") : []);
  const a = part(halves[0]);
  const b = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - a.length - b.length : 0;
  if ((halves.length === 2 && fill < 1) || (halves.length === 1 && a.length !== 8)) return null;
  const groups = [...a, ...Array(fill).fill("0"), ...b];
  let v = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    v = (v << 16n) | BigInt(parseInt(g, 16));
  }
  return v;
}

export function parseAddr(s: string): { family: Family; addr: bigint } | null {
  const v4 = parse4(s);
  if (v4 != null) return { family: 4, addr: v4 };
  const v6 = parse6(s);
  return v6 != null ? { family: 6, addr: v6 } : null;
}

export function fmt4(v: bigint): string {
  return [24n, 16n, 8n, 0n].map((s) => String((v >> s) & 255n)).join(".");
}

/** Full form: every group with 4 digits. */
export function fmt6full(v: bigint): string {
  return Array.from({ length: 8 }, (_, i) => ((v >> BigInt((7 - i) * 16)) & 0xffffn).toString(16).padStart(4, "0")).join(":");
}

/** Short form (RFC 5952): no leading zeros, the longest run of 2+ zero groups as "::". */
export function fmt6(v: bigint): string {
  const g = Array.from({ length: 8 }, (_, i) => Number((v >> BigInt((7 - i) * 16)) & 0xffffn));
  let best = -1;
  let len = 1;
  for (let i = 0; i < 8; ) {
    if (g[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && !g[j]) j++;
    if (j - i > len) [best, len] = [i, j - i];
    i = j;
  }
  const hex = (a: number[]) => a.map((x) => x.toString(16)).join(":");
  return best < 0 ? hex(g) : hex(g.slice(0, best)) + "::" + hex(g.slice(best + len));
}

export const fmt = (f: Family, v: bigint) => (f === 4 ? fmt4(v) : fmt6(v));
export const cidr = (n: Net) => `${fmt(n.family, n.base)}/${n.prefix}`;

/** Mask → prefix; null when the ones are not all on the left. */
export function maskToPrefix(m: bigint): number | null {
  for (let p = 0; p <= 32; p++) if (maskOf(4, p) === m) return p;
  return null;
}

// ---------- reading what the user typed ----------

export type Parsed =
  | { kind: "net"; family: Family; addr: bigint; net: Net; guessed?: boolean }
  | { kind: "range"; family: Family; from: bigint; to: bigint; nets: Net[] }
  | { kind: "error"; error: "empty" | "address" | "prefix" | "mask" | "range" };

/** Classful prefix for a bare IPv4 address, as old calculators do. */
function classful(a: bigint): number {
  const o = Number(a >> 24n);
  return o < 128 ? 8 : o < 192 ? 16 : 24;
}

/**
 * Accepts "192.168.1.10/26", "192.168.1.10 255.255.255.192", "192.168.1.10/255.255.255.192",
 * a wildcard "192.168.1.10 0.0.0.63", a range "10.0.0.5 - 10.0.0.20", "2001:db8::1/48",
 * or a bare address (IPv4: its old class; IPv6: /64).
 */
export function parseInput(raw: string): Parsed {
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return { kind: "error", error: "empty" };
  const range = s.split(/\s*(?:-|–|—|\.\.)\s*(?=[0-9a-fA-F:]*[.:])/);
  if (range.length === 2 && !s.includes("/")) {
    const a = parseAddr(range[0]);
    const b = parseAddr(range[1]);
    if (!a || !b || a.family !== b.family) return { kind: "error", error: "address" };
    const [from, to] = a.addr <= b.addr ? [a.addr, b.addr] : [b.addr, a.addr];
    return { kind: "range", family: a.family, from, to, nets: rangeToNets(a.family, from, to) };
  }
  const m = s.match(/^(\S+?)(?:\s*\/\s*|\s+)(\S+)$/);
  const addrText = m ? m[1] : s;
  const a = parseAddr(addrText);
  if (!a) return { kind: "error", error: s.includes("-") ? "range" : "address" };
  if (!m) {
    const p = a.family === 4 ? classful(a.addr) : 64;
    return { kind: "net", family: a.family, addr: a.addr, net: netOf(a.family, a.addr, p), guessed: true };
  }
  const tail = m[2];
  if (/^\d{1,3}$/.test(tail)) {
    const p = Number(tail);
    if (p > BITS(a.family)) return { kind: "error", error: "prefix" };
    return { kind: "net", family: a.family, addr: a.addr, net: netOf(a.family, a.addr, p) };
  }
  if (a.family === 4) {
    const mk = parse4(tail);
    if (mk == null) return { kind: "error", error: "mask" };
    const p = maskToPrefix(mk) ?? maskToPrefix(mk ^ ONES(32));
    if (p == null) return { kind: "error", error: "mask" };
    return { kind: "net", family: 4, addr: a.addr, net: netOf(4, a.addr, p) };
  }
  return { kind: "error", error: "prefix" };
}

// ---------- facts about a network ----------

export interface Facts {
  network: string;
  /** IPv4 only. */
  broadcast?: string;
  mask?: string;
  wildcard?: string;
  first: string;
  last: string;
  /** Addresses for devices (IPv4: without network and broadcast, except /31 and /32). */
  hosts: bigint;
  total: bigint;
  kind: string;
  /** IPv4 class letter. */
  cls?: string;
  /** IPv6 full form of the address. */
  full?: string;
  reverse: string;
}

const KINDS4: [string, number, string][] = [
  ["0.0.0.0", 8, "This network"],
  ["10.0.0.0", 8, "Private"],
  ["100.64.0.0", 10, "Shared (CGNAT)"],
  ["127.0.0.0", 8, "Loopback"],
  ["169.254.0.0", 16, "Link-local"],
  ["172.16.0.0", 12, "Private"],
  ["192.0.0.0", 24, "Reserved (IETF)"],
  ["192.0.2.0", 24, "Documentation"],
  ["192.168.0.0", 16, "Private"],
  ["198.18.0.0", 15, "Benchmarking"],
  ["198.51.100.0", 24, "Documentation"],
  ["203.0.113.0", 24, "Documentation"],
  ["224.0.0.0", 4, "Multicast"],
  ["255.255.255.255", 32, "Broadcast"],
  ["240.0.0.0", 4, "Reserved"],
];
const KINDS6: [string, number, string][] = [
  ["::", 128, "Unspecified"],
  ["::1", 128, "Loopback"],
  ["::ffff:0:0", 96, "IPv4-mapped"],
  ["64:ff9b::", 96, "NAT64"],
  ["2001:db8::", 32, "Documentation"],
  ["2002::", 16, "6to4"],
  ["fc00::", 7, "Unique local (private)"],
  ["fe80::", 10, "Link-local"],
  ["ff00::", 8, "Multicast"],
  ["2000::", 3, "Global unicast (public)"],
];

/** What kind of addresses these are (English key for t()). */
export function kindOf(n: Net): string {
  const list = n.family === 4 ? KINDS4 : KINDS6;
  for (const [a, p, k] of list) {
    const r = netOf(n.family, parseAddr(a)!.addr, p);
    if (n.prefix >= p && contains(r, n.family, n.base)) return k;
  }
  return n.family === 4 ? "Public" : "Reserved";
}

function reverseZone(n: Net): string {
  if (n.family === 4) {
    const octets = Math.max(1, Math.floor(n.prefix / 8));
    return fmt4(n.base).split(".").slice(0, octets).reverse().join(".") + ".in-addr.arpa";
  }
  const nibbles = Math.max(1, Math.floor(n.prefix / 4));
  return fmt6full(n.base).replace(/:/g, "").slice(0, nibbles).split("").reverse().join(".") + ".ip6.arpa";
}

export function facts(n: Net, addr?: bigint): Facts {
  const total = size(n);
  const end = last(n);
  const kind = kindOf(n);
  const reverse = reverseZone(n);
  if (n.family === 6) {
    return { network: cidr(n), first: fmt6(n.base), last: fmt6(end), hosts: total, total, kind, full: fmt6full(addr ?? n.base), reverse };
  }
  const o = Number(n.base >> 24n);
  const cls = o < 128 ? "A" : o < 192 ? "B" : o < 224 ? "C" : o < 240 ? "D" : "E";
  const small = n.prefix >= 31;
  return {
    network: cidr(n),
    broadcast: small ? undefined : fmt4(end),
    mask: fmt4(maskOf(4, n.prefix)),
    wildcard: fmt4(maskOf(4, n.prefix) ^ ONES(32)),
    first: fmt4(small ? n.base : n.base + 1n),
    last: fmt4(small ? end : end - 1n),
    hosts: small ? total : total - 2n,
    total,
    kind,
    cls,
    reverse,
  };
}

/** 32 bits as four groups of 8, for the binary view. */
export const bits4 = (v: bigint) => v.toString(2).padStart(32, "0");

// ---------- range → networks, splitting, VLSM, joining ----------

/** The fewest networks that cover from..to exactly. */
export function rangeToNets(f: Family, from: bigint, to: bigint, max = 512): Net[] {
  const out: Net[] = [];
  const w = BITS(f);
  let cur = from;
  while (cur <= to && out.length < max) {
    let p = w;
    // Grow the block while it stays aligned and inside the range.
    while (p > 0) {
      const bigger = 1n << BigInt(w - p + 1);
      if (cur % bigger !== 0n || cur + bigger - 1n > to) break;
      p--;
    }
    out.push({ family: f, base: cur, prefix: p });
    cur += 1n << BigInt(w - p);
  }
  return out;
}

/** Split into parts of `prefix`; returns the first `max` of them and how many there are. */
export function split(n: Net, prefix: number, max = 256): { nets: Net[]; count: bigint } {
  if (prefix < n.prefix || prefix > BITS(n.family)) return { nets: [], count: 0n };
  const count = 1n << BigInt(prefix - n.prefix);
  const step = 1n << BigInt(BITS(n.family) - prefix);
  const nets: Net[] = [];
  for (let i = 0n; i < count && nets.length < max; i++) nets.push({ family: n.family, base: n.base + i * step, prefix });
  return { nets, count };
}

/** Smallest IPv4 prefix that gives `hosts` usable addresses. */
export function prefixForHosts(hosts: number): number {
  if (hosts <= 1) return 32;
  if (hosts === 2) return 31;
  let p = 30;
  while (p > 0 && 2 ** (32 - p) - 2 < hosts) p--;
  return p;
}

export interface VlsmRow {
  name: string;
  need: number;
  net: Net | null;
}

/** Places the biggest needs first, each on the next free aligned block. */
export function vlsm(n: Net, needs: { name: string; hosts: number }[]): { rows: VlsmRow[]; used: bigint; free: Net[] } {
  const order = needs.map((x, i) => ({ ...x, i })).sort((a, b) => b.hosts - a.hosts || a.i - b.i);
  const rows: VlsmRow[] = needs.map((x) => ({ name: x.name, need: x.hosts, net: null }));
  let cur = n.base;
  const end = last(n);
  let used = 0n;
  for (const x of order) {
    const p = n.family === 4 ? prefixForHosts(x.hosts) : Math.max(64, 128 - Math.ceil(Math.log2(Math.max(2, x.hosts))));
    if (p < n.prefix) continue;
    const sz = 1n << BigInt(BITS(n.family) - p);
    const start = ((cur + sz - 1n) / sz) * sz;
    if (start + sz - 1n > end) continue;
    rows[x.i].net = { family: n.family, base: start, prefix: p };
    cur = start + sz;
    used += sz;
  }
  const taken = rows.flatMap((r) => (r.net ? [r.net] : [])).sort((a, b) => (a.base < b.base ? -1 : 1));
  const free: Net[] = [];
  let at = n.base;
  for (const t of [...taken, null]) {
    const stop = t ? t.base - 1n : end;
    if (stop >= at) free.push(...rangeToNets(n.family, at, stop, 64));
    if (t) at = last(t) + 1n;
  }
  return { rows, used, free };
}

/** Joins networks: the exact shortest list, and the one network that covers them all. */
export function join(nets: Net[]): { exact: Net[]; cover: Net | null } {
  if (!nets.length) return { exact: [], cover: null };
  const f = nets[0].family;
  const same = nets.filter((x) => x.family === f).sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : 0));
  // Merge overlapping or touching ranges, then cut each into blocks.
  const ranges: [bigint, bigint][] = [];
  for (const x of same) {
    const r = ranges[ranges.length - 1];
    if (r && x.base <= r[1] + 1n) r[1] = last(x) > r[1] ? last(x) : r[1];
    else ranges.push([x.base, last(x)]);
  }
  const exact = ranges.flatMap(([a, b]) => rangeToNets(f, a, b));
  const lo = same[0].base;
  const hi = ranges[ranges.length - 1][1];
  let p = BITS(f);
  while (p > 0 && !contains(netOf(f, lo, p), f, hi)) p--;
  return { exact, cover: netOf(f, lo, p) };
}
