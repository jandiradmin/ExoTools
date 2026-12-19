/* Network map: the saved file, comparing it with a scan, and placing the devices around the router.
   No UI and no app imports here, so scripts/test-netmap.mjs can run it in Node. */
import type { LanHost } from "./api";

export interface MapDevice {
  id: string;
  ip: string;
  mac?: string;
  vendor?: string;
  hostname?: string;
  friendly?: string;
  model?: string;
  os?: { logo: string; name: string; sure: boolean; why: string };
  isGateway?: boolean;
  /** Name and note given by the user. */
  label?: string;
  note?: string;
  /** Last time it answered (Unix time, ms). */
  lastSeen?: number;
}
export interface NetMap {
  network: string;
  devices: MapDevice[];
}
/** now: answered in this scan; gone: did not; moved: answered on another address; fresh: not on the map before. */
export interface Live {
  on: boolean | null;
  fresh?: boolean;
  wasIp?: string;
  self?: boolean;
  rttMs?: number | null;
}
export interface Compared {
  map: NetMap;
  live: Record<string, Live>;
  /** The router has another MAC: this is a different network with the same addresses. */
  foreign: boolean;
}

const MAX_DEVICES = 4096;
export const ipNum = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
const isIp = (s: unknown): s is string => typeof s === "string" && /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every((o) => Number(o) < 256);
const norm = (mac?: string | null) => mac?.toLowerCase() || undefined;

export const deviceName = (d: MapDevice) => d.label?.trim() || d.friendly || d.hostname?.replace(/\.(local|lan|home)\.?$/i, "") || d.model || d.vendor || d.ip;

function fromHost(h: LanHost, id: string, old: MapDevice | undefined, now: number, names: boolean): MapDevice {
  // Without the questions about names the system is only guessed from the ping: do not let that replace more.
  const os = h.os && (!old?.os || h.os.sure || (names && !old.os.sure)) ? h.os : old?.os;
  const d: MapDevice = {
    id,
    ip: h.ip,
    mac: norm(h.mac) ?? old?.mac,
    vendor: h.vendor ?? old?.vendor,
    hostname: h.hostname ?? old?.hostname,
    friendly: h.friendly ?? old?.friendly,
    model: h.model ?? old?.model,
    os: os ?? undefined,
    isGateway: h.isGateway || old?.isGateway || undefined,
    label: old?.label,
    note: old?.note,
    lastSeen: now,
  };
  return d;
}

/** Put a scan over the map. `finished`: the whole network was asked, so devices that stayed silent are off. */
export function compare(map: NetMap | null, hosts: LanHost[], opts: { finished: boolean; names: boolean; network: string; now: number }): Compared {
  const { finished, names, now } = opts;
  const base = map ?? { network: opts.network, devices: [] };
  const gw = base.devices.find((d) => d.isGateway);
  const gwNow = hosts.find((h) => h.isGateway);
  const live: Record<string, Live> = {};
  if (gw?.mac && gwNow?.mac && norm(gwNow.mac) !== gw.mac) {
    for (const d of base.devices) live[d.id] = { on: null };
    return { map: base, live, foreign: true };
  }

  const match = new Map<LanHost, MapDevice>();
  const taken = new Set<string>();
  const byIp = new Map(base.devices.map((d) => [d.ip, d]));
  const byMac = new Map(base.devices.filter((d) => d.mac).map((d) => [d.mac!, d]));
  for (const h of hosts) {
    const d = byIp.get(h.ip);
    const m = norm(h.mac);
    if (d && (!m || !d.mac || m === d.mac)) {
      match.set(h, d);
      taken.add(d.id);
    }
  }
  // The same card on another address: the router gave it a new one.
  for (const h of hosts) {
    const d = !match.has(h) && h.mac ? byMac.get(norm(h.mac)!) : undefined;
    if (d && !taken.has(d.id)) {
      match.set(h, d);
      taken.add(d.id);
    }
  }

  const ids = new Set(base.devices.map((d) => d.id));
  const updated = new Map<string, MapDevice>();
  const added: MapDevice[] = [];
  for (const h of hosts) {
    const old = match.get(h);
    let id = old?.id ?? h.ip;
    for (let i = 2; !old && ids.has(id); i++) id = `${h.ip}#${i}`;
    ids.add(id);
    const d = fromHost(h, id, old, now, names);
    if (old) updated.set(id, d);
    else added.push(d);
    live[id] = { on: true, self: h.isSelf, rttMs: h.rttMs, fresh: !!map && !old, wasIp: old && old.ip !== h.ip ? old.ip : undefined };
  }
  for (const d of base.devices) live[d.id] ??= { on: finished ? false : null };
  return { map: { network: base.network, devices: [...base.devices.map((d) => updated.get(d.id) ?? d), ...added] }, live, foreign: false };
}

// ---------------------------------------------------------------- one map per network

const MAX_MAPS = 12;

/** Is this the map of that network? Same addresses behind another router (home and office) are not. */
export function fits(map: NetMap | null, network: string, gatewayMac?: string | null): map is NetMap {
  if (!map || map.network !== network) return false;
  const mac = map.devices.find((d) => d.isGateway)?.mac;
  return !mac || !gatewayMac || mac === norm(gatewayMac);
}
export const findMap = (maps: NetMap[], network: string, gatewayMac?: string | null) => maps.find((m) => fits(m, network, gatewayMac)) ?? null;
const routerMac = (map: NetMap) => map.devices.find((d) => d.isGateway)?.mac;
/** The maps with this one in front, in place of the older map of the same network. */
export const remember = (maps: NetMap[], map: NetMap) => [map, ...maps.filter((m) => !fits(m, map.network, routerMac(map)))].slice(0, MAX_MAPS);

// ---------------------------------------------------------------- file

export function toFile(map: NetMap, savedAt: Date): string {
  return JSON.stringify({ app: "ExoIPtools", type: "network-map", version: 1, savedAt: savedAt.toISOString(), ...map }, null, 2);
}

/** Read a map file; null when it is not one. The file may come from anywhere: every field is checked. */
export function fromFile(text: string): NetMap | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || j.type !== "network-map" || j.version !== 1 || !Array.isArray(j.devices)) return null;
  const [addr, prefix] = String(j.network).split("/");
  if (!isIp(addr) || !/^\d{1,2}$/.test(prefix ?? "") || Number(prefix) > 32) return null;
  const str = (v: unknown, max = 120) => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);
  const ids = new Set<string>();
  const devices: MapDevice[] = [];
  for (const d of j.devices.slice(0, MAX_DEVICES) as Record<string, unknown>[]) {
    if (!d || typeof d !== "object" || !isIp(d.ip)) continue;
    let id = d.ip;
    for (let i = 2; ids.has(id); i++) id = `${d.ip}#${i}`;
    ids.add(id);
    const mac = norm(str(d.mac));
    const o = d.os as Record<string, unknown> | undefined;
    const osName = o && typeof o === "object" ? str(o.name, 40) : undefined;
    devices.push({
      id,
      ip: d.ip,
      mac: mac && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) ? mac : undefined,
      vendor: str(d.vendor),
      hostname: str(d.hostname),
      friendly: str(d.friendly),
      model: str(d.model),
      os: osName ? { logo: str(o!.logo, 12) ?? "unknown", name: osName, sure: o!.sure === true, why: str(o!.why, 160) ?? "" } : undefined,
      isGateway: d.isGateway === true || undefined,
      label: str(d.label, 60),
      note: str(d.note, 500),
      lastSeen: typeof d.lastSeen === "number" && Number.isFinite(d.lastSeen) ? d.lastSeen : undefined,
    });
  }
  return { network: `${addr}/${Number(prefix)}`, devices };
}

// ---------------------------------------------------------------- layout

/** Room for one device: the circle with its logo and two lines of text. Narrower on phones: three fit side by side. */
export const nodeSize = (width: number) => ({ w: width < 500 ? 106 : 122, h: 92 });
export interface Spot {
  x: number;
  y: number;
}
export interface Layout {
  width: number;
  height: number;
  center: Spot;
  internet: Spot;
  spots: Spot[];
}

/** `n` points on an ellipse at equal distances along it, clockwise from the top; `shift` in steps. */
function around(n: number, a: number, b: number, shift: number): Spot[] {
  const STEPS = 720;
  const at = (i: number) => ({ x: a * Math.sin((2 * Math.PI * i) / STEPS), y: -b * Math.cos((2 * Math.PI * i) / STEPS) });
  const len = [0];
  for (let i = 1; i <= STEPS; i++) len.push(len[i - 1] + Math.hypot(at(i).x - at(i - 1).x, at(i).y - at(i - 1).y));
  const out: Spot[] = [];
  let i = 0;
  for (let k = 0; k < n; k++) {
    const want = (len[STEPS] * (k + shift)) / n;
    while (i < STEPS && len[i] < want) i++;
    out.push(at(i));
  }
  return out;
}

/** Rays from the router: the internet above it, `n` devices around it in one ring or two. When the ring would
    get too tall for the window, the devices stand in rows around the router instead, the nearest places first. */
export function layout(n: number, width: number): Layout {
  const node = nodeSize(width);
  const w = Math.max(width, node.w * 3);
  return rings(n, w, node) ?? rows(n, w, node);
}

type Size = { w: number; h: number };

function rings(n: number, w: number, node: Size): Layout | null {
  const inner = n > 24 && w > 700 ? Math.round(n * 0.3) : 0;
  const outer = n - inner;
  const a = Math.min((w - node.w) / 2, Math.max(190, outer * 34));
  for (let b = 150; b <= Math.max(220, w * 0.42); b += 10) {
    // Slot 0 of the outer ring is the top: the internet.
    const spots = [...around(outer + 1, a, b, 0), ...around(inner, a * 0.55, b * 0.55, 0.5)];
    const all = [...spots, { x: 0, y: 0 }];
    if (all.some((p, i) => all.some((q, k) => k > i && Math.abs(p.x - q.x) < node.w && Math.abs(p.y - q.y) < node.h))) continue;
    const put = (p: Spot) => ({ x: p.x + w / 2, y: p.y + b + node.h / 2 });
    return { width: w, height: 2 * b + node.h, center: put({ x: 0, y: 0 }), internet: put(spots[0]), spots: spots.slice(1).map(put) };
  }
  return null;
}

function rows(n: number, w: number, node: Size): Layout {
  const side = Math.floor((Math.floor(w / node.w) - 1) / 2);
  const colW = Math.min((w - node.w) / (2 * side), node.w * 1.25);
  const cells: { c: number; r: number; d: number }[] = [];
  const half = Math.ceil(n / (2 * side + 1) / 2) + 2;
  for (let r = -half; r <= half; r++)
    for (let c = -side; c <= side; c++)
      // The middle is the router, the place above it the internet.
      if (c || (r !== 0 && r !== -1)) cells.push({ c, r, d: Math.hypot(c * colW, r * node.h) });
  cells.sort((p, q) => p.d - q.d || p.r - q.r || p.c - q.c);
  const used = cells.slice(0, n);
  const top = Math.min(-1, ...used.map((p) => p.r));
  const bottom = Math.max(0, ...used.map((p) => p.r));
  const put = (c: number, r: number) => ({ x: w / 2 + c * colW, y: (r - top + 0.5) * node.h });
  // Clockwise from the top, so that neighbours in the list stay neighbours on the map.
  const angle = (p: { c: number; r: number }) => (Math.atan2(p.c * colW, -p.r * node.h) + 2 * Math.PI) % (2 * Math.PI);
  used.sort((p, q) => angle(p) - angle(q) || p.d - q.d);
  return { width: w, height: (bottom - top + 1) * node.h, center: put(0, 0), internet: put(0, -1), spots: used.map((p) => put(p.c, p.r)) };
}

const ORDER = ["windows", "apple", "linux", "android", "tv", "nas", "router"];
/** Order around the router: the same systems side by side, unknown ones last, then by address. */
export function inOrder(ds: MapDevice[]): MapDevice[] {
  const rank = (d: MapDevice) => {
    const i = ORDER.indexOf(d.os?.logo ?? "");
    return i < 0 ? ORDER.length : i;
  };
  return [...ds].sort((p, q) => rank(p) - rank(q) || ipNum(p.ip) - ipNum(q.ip));
}
