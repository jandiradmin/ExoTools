/** Net monitor: who the apps talk to. No React here, so scripts/test-netflow.mjs can check it. */
import type { Geo, NetConn } from "./api";

/** Bytes per remote address: [received, sent]. */
export type Flow = Record<string, [number, number]>;

/** "1.2.3.4:443" / "[2001:db8::1]:443" -> IP, or null for "*". */
export function ipOf(remote: string): string | null {
  if (remote.startsWith("*")) return null;
  if (remote.startsWith("[")) return remote.slice(1, remote.indexOf("]"));
  const i = remote.lastIndexOf(":");
  return i > 0 ? remote.slice(0, i) : remote;
}

/** Internet addresses of these connections, with the bytes of this tick. */
export function flowOf(conns: NetConn[]): Flow {
  const f: Flow = {};
  for (const c of conns) {
    const ip = c.class === "inet" ? ipOf(c.remote) : null;
    if (!ip) continue;
    const s = (f[ip] ??= [0, 0]);
    s[0] += c.dRx;
    s[1] += c.dTx;
  }
  return f;
}

export function addFlow(to: Flow, f: Flow) {
  for (const [ip, [rx, tx]] of Object.entries(f)) {
    if (!rx && !tx) continue;
    const s = (to[ip] ??= [0, 0]);
    s[0] += rx;
    s[1] += tx;
  }
}

const found = (g?: Geo) => !!g && !g.special && g.status === "success";
export const ownerOf = (g?: Geo) => (found(g) ? g!.org || g!.isp || g!.asn || "" : "");
/** The same company under slightly different names has one AS number. */
const ownerKey = (g: Geo) => (g.asn ?? "").split(" ")[0] || g.org || g.isp;

export interface CountrySum {
  /** "" = not known. */
  code: string;
  rx: number;
  tx: number;
  ips: number;
  apps: string[];
}
/** Traffic per country, the biggest first; inside, the apps with the most traffic first. */
export function byCountry(flows: Record<string, Flow>, geo: Record<string, Geo>): CountrySum[] {
  const m = new Map<string, { rx: number; tx: number; ips: Set<string>; apps: Map<string, number> }>();
  for (const [app, f] of Object.entries(flows))
    for (const [ip, [rx, tx]] of Object.entries(f)) {
      const code = found(geo[ip]) ? geo[ip].countryCode : "";
      const s = m.get(code) ?? { rx: 0, tx: 0, ips: new Set(), apps: new Map() };
      m.set(code, s);
      s.rx += rx;
      s.tx += tx;
      s.ips.add(ip);
      s.apps.set(app, (s.apps.get(app) ?? 0) + rx + tx);
    }
  return [...m]
    .map(([code, s]) => ({ code, rx: s.rx, tx: s.tx, ips: s.ips.size, apps: [...s.apps].sort((a, b) => b[1] - a[1]).map(([a]) => a) }))
    .sort((a, b) => b.rx + b.tx - (a.rx + a.tx));
}

export interface Spot {
  lat: number;
  lon: number;
  geo: Geo;
  ips: number;
  owners: string[];
}
/** One spot per place for the map. */
export function spots(flows: Record<string, Flow>, geo: Record<string, Geo>): Spot[] {
  const m = new Map<string, Spot>();
  const ips = [...new Set(Object.values(flows).flatMap((f) => Object.keys(f)))].sort();
  for (const ip of ips) {
    const g = geo[ip];
    if (!found(g) || g.lat == null || g.lon == null) continue;
    const key = `${g.lat.toFixed(1)},${g.lon.toFixed(1)}`;
    const s = m.get(key) ?? { lat: g.lat, lon: g.lon, geo: g, ips: 0, owners: [] };
    m.set(key, s);
    s.ips++;
    const o = ownerOf(g);
    if (o && !s.owners.includes(o)) s.owners.push(o);
  }
  return [...m.values()];
}

/** What is usual for an app: where it has connected before. */
export interface Habit {
  /** How long the app has been watched, ms. */
  ms: number;
  countries: string[];
  owners: string[];
}
/** Everything is new at first: this long an app is only watched. */
export const LEARN_MS = 60 * 60_000;

/** Remembers the address in `h`; tells what was new, once the app is known well enough. */
export function learn(h: Habit, g?: Geo): { country?: string; owner?: string } | null {
  if (!found(g)) return null;
  const country = g!.countryCode && !h.countries.includes(g!.countryCode) ? g!.countryCode : undefined;
  const key = ownerKey(g!);
  const owner = key && !h.owners.includes(key) ? ownerOf(g) : undefined;
  if (country) h.countries.push(country);
  if (owner) h.owners.push(key);
  return (country || owner) && h.ms >= LEARN_MS ? { country, owner } : null;
}

/** The apps with the most traffic. */
export function top<T>(sums: Iterable<[string, T]>, size: (v: T) => number, n = 3): [string, number][] {
  return [...sums]
    .map(([k, v]) => [k, size(v)] as [string, number])
    .filter(([, b]) => b > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
}
