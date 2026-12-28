import { Fragment, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, flag, Geo, Job, NetApp, NetClass, NetConn, NetMonEvent, openTool, place, Signing } from "../lib/api";
import { CopyButton, ErrorBox, Stat, Copyable } from "../lib/ui";
import { currentLang, t } from "../lib/i18n";
import { esc, GeoMap } from "../lib/GeoMap";
import { addFlow, byCountry, Flow, flowOf, Habit, ipOf, learn, ownerOf, spots, top } from "../lib/netflow";

/** Bytes per class in one tick: [rx inet, tx inet, rx lan, tx lan, rx lo, tx lo]. */
type Vec = number[];
interface Tick {
  t: number;
  dt: number;
  apps: Record<string, Vec>;
  /** Internet addresses of the apps with traffic. */
  flows: Record<string, Flow>;
}
/** An app went to a country or company it never used before. */
interface News {
  t: number;
  app: string;
  name: string;
  ip: string;
  country?: string;
  owner?: string;
}
interface Meta {
  name: string;
  path?: string | null;
  procs: string[];
  pids: number[];
  conns: NetConn[];
  lastActive: number;
  now: Vec;
  nowDt: number;
}
type Filter = "all" | NetClass;
type SortKey = "name" | "sign" | "where" | "conns" | "rateIn" | "rateOut" | "rx" | "tx" | "last";

type ConnKey = "remote" | "owner" | "where" | "proto" | "state" | "local" | "dRx" | "dTx" | "rx" | "tx";
type LandKey = "name" | "rx" | "tx";
interface Order<K> {
  key: K;
  desc: boolean;
}
/** Text goes up first, numbers down: the biggest are what one looks for. */
const turn = <K,>(old: Order<K> | null, key: K, text: boolean): Order<K> => ({ key, desc: old?.key === key ? !old.desc : !text });
const compare = (a: string | number, b: string | number) => (typeof a === "string" && typeof b === "string" ? a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) : a < b ? -1 : a > b ? 1 : 0);
function savedOrder<K extends string>(name: string, keys: readonly K[]): Order<K> | null {
  try {
    const v = JSON.parse(localStorage.getItem(name) ?? "null");
    return v && keys.includes(v.key) && typeof v.desc === "boolean" ? v : null;
  } catch {
    return null;
  }
}
const arrow = (on: boolean, desc: boolean) => (on ? (desc ? "▾ " : "▴ ") : "");

const RAW_KEEP = 60 * 60_000; // per-tick samples: last hour
const MIN_KEEP = 24 * 60 * 60_000; // per-minute sums: last day
const PERIODS: [string, number][] = [
  ["1 min", 60_000],
  ["5 min", 5 * 60_000],
  ["15 min", 15 * 60_000],
  ["1 h", 60 * 60_000],
  ["6 h", 6 * 60 * 60_000],
  ["24 h", 24 * 60 * 60_000],
];
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["inet", "Internet"],
  ["lan", "Local network"],
  ["lo", "Loopback"],
];
const CLASS_LABEL: Record<NetClass, string> = { inet: "Internet", lan: "LAN", lo: "Loopback" };
/** "nolan" = All with the "Hide LAN" box ticked. */
type View = Filter | "nolan";
const IDX: Record<View, number[]> = { all: [0, 2, 4], nolan: [0, 4], inet: [0], lan: [2], lo: [4] };

const vecOf = (a: NetApp): Vec => [...a.inet, ...a.lan, ...a.lo];
const add = (a: Vec | undefined, b: Vec): Vec => (a ? a.map((x, i) => x + b[i]) : [...b]);
const rxOf = (v: Vec | undefined, f: View) => (v ? IDX[f].reduce((s, i) => s + v[i], 0) : 0);
const txOf = (v: Vec | undefined, f: View) => (v ? IDX[f].reduce((s, i) => s + v[i + 1], 0) : 0);

/** Unique React keys for connection rows. Several unconnected sockets share one tuple
 * (e.g. udp6 *:5353 on each interface); duplicate keys made React keep stale rows,
 * so the list grew with every tick. */
function withKeys(conns: NetConn[]): [NetConn, string][] {
  const seen = new Map<string, number>();
  return conns.map((c) => {
    const base = `${c.proto} ${c.local} ${c.remote}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [c, `${base} #${n}`];
  });
}

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 1000 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

/** Bytes per second → bits per second, like a link speed. */
export function rate(bps: number): string {
  const b = bps * 8;
  if (b < 1) return "0";
  if (b < 1000) return `${b.toFixed(0)} bit/s`;
  const u = ["Kbit/s", "Mbit/s", "Gbit/s"];
  let v = b / 1000;
  let i = 0;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

function ago(ts: number, now: number): string {
  if (!ts) return "—";
  const s = Math.round((now - ts) / 1000);
  if (s < 5) return t("now");
  if (s < 60) return t("{n} s", { n: s });
  if (s < 3600) return t("{n} min", { n: Math.floor(s / 60) });
  return t("{n} h", { n: Math.floor(s / 3600) });
}

function hue(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function Avatar({ name }: { name: string }) {
  return (
    <span className="app-avatar" style={{ background: `hsl(${hue(name)} 55% 50%)` }}>
      {(name.match(/[\p{L}\d]/u)?.[0] ?? "?").toUpperCase()}
    </span>
  );
}

function ClassBadges({ v, conns }: { v?: Vec; conns: NetConn[] }) {
  const has = (c: NetClass, i: number) => (v && v[i] + v[i + 1] > 0) || conns.some((x) => x.class === c);
  return (
    <span className="where">
      {has("inet", 0) ? <span className="cls inet">{t("Internet")}</span> : null}
      {has("lan", 2) ? <span className="cls lan">{t("LAN")}</span> : null}
      {has("lo", 4) ? <span className="cls lo">{t("Loopback")}</span> : null}
    </span>
  );
}

const SIGN_LABEL: Record<Signing["kind"], string> = {
  apple: "Apple system software",
  appstore: "Mac App Store",
  devid: "Developer ID",
  development: "Development certificate",
  unknown: "Signed, certificate details unavailable",
  adhoc: "Ad-hoc signature (no identity)",
  unsigned: "Not signed",
  invalid: "Signature cannot be read",
};
const signTone = (k: Signing["kind"]) => (k === "apple" ? "apple" : k === "appstore" || k === "devid" ? "ok" : k === "unknown" || k === "development" ? "warn" : "bad");

function SignBadge({ s }: { s?: Signing }) {
  if (!s) return <span className="muted">…</span>;
  return (
    <span className={"sign " + signTone(s.kind)} title={[t(SIGN_LABEL[s.kind]), ...s.authority].join("\n")}>
      <svg viewBox="0 0 16 16" width="12" height="12">
        <path d="M8 1l6 2.5v4c0 3.6-2.6 6.5-6 7.5-3.4-1-6-3.9-6-7.5v-4z" fill="currentColor" />
      </svg>
      <span className="ellip">{s.publisher}</span>
    </span>
  );
}

const HABITS_KEY = "exotools.netmon.habits";
const savedHabits = (): Record<string, Habit> => {
  try {
    const v = JSON.parse(localStorage.getItem(HABITS_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

function countryName(code: string): string {
  if (!code) return t("unknown");
  try {
    return new Intl.DisplayNames([currentLang()], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function Owner({ g }: { g?: Geo }) {
  if (!g) return <span className="muted">…</span>;
  if (g.special) return <span className="muted">{g.special}</span>;
  if (g.status !== "success") return <span className="muted">{t("unknown")}</span>;
  const org = g.org || g.isp;
  return (
    <span className="owner" title={[place(g), g.isp, g.org, g.asn].filter(Boolean).join("\n")}>
      <span className="flag">{flag(g.countryCode)}</span> <span className="ellip owner-org">{org || g.country}</span>
      <span className="muted owner-sub">
        {g.countryCode}
        {g.asn ? ` · ${g.asn.split(" ")[0]}` : ""}
      </span>
    </span>
  );
}

/** Download (area) and upload (line) rate over the chosen period. */
function TrafficChart({ bins, binMs, period }: { bins: [number, number][]; binMs: number; period: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const w = 600;
  const h = 140;
  const max = Math.max(1, ...bins.map(([a, b]) => Math.max(a, b))) * 1.15;
  const x = (i: number) => (i / Math.max(1, bins.length - 1)) * w;
  const y = (v: number) => h - (v / max) * h;
  const pts = (k: 0 | 1) => bins.map((b, i) => `${x(i).toFixed(1)},${y(b[k]).toFixed(1)}`).join(" ");
  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(bins.length - 1, Math.round(((e.clientX - r.left) / r.width) * (bins.length - 1)))));
  };
  const span = (ms: number) => (ms >= 3600_000 ? t("{n} h", { n: ms / 3600_000 }) : t("{n} min", { n: ms / 60_000 }));
  const hb = hover != null ? bins[hover] : null;
  const hAgo = hover != null ? (bins.length - 1 - hover) * binMs : 0;
  return (
    <div className="chart-box">
      <span className="chart-label">{rate(max)}</span>
      <svg className="chart traffic" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <polygon points={`0,${h} ${pts(0)} ${w},${h}`} className="area dl" />
        <polyline points={pts(0)} className="line dl" />
        <polyline points={pts(1)} className="line ul" />
        {hover != null ? <line x1={x(hover)} x2={x(hover)} y1={0} y2={h} className="cursor" /> : null}
      </svg>
      {hb ? (
        <span className="chart-tip mono" style={{ left: `${(hover! / Math.max(1, bins.length - 1)) * 100}%` }}>
          {hAgo < 1000 ? t("now") : `−${hAgo >= 60_000 ? t("{n} min", { n: (hAgo / 60_000).toFixed(hAgo % 60_000 ? 1 : 0) }) : t("{n} s", { n: Math.round(hAgo / 1000) })}`}
          <br />↓ {rate(hb[0])}
          <br />↑ {rate(hb[1])}
        </span>
      ) : null}
      <div className="chart-axis muted">
        <span>−{span(period)}</span>
        <span>{t("now")}</span>
      </div>
    </div>
  );
}

export function NetMonTool() {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setVersion] = useState(0);
  const [period, setPeriod] = useState(5 * 60_000);
  const [filter, setFilter] = useState<Filter>(() => {
    const v = localStorage.getItem("exotools.netmon.filter");
    return FILTERS.some(([f]) => f === v) ? (v as Filter) : "all";
  });
  useEffect(() => localStorage.setItem("exotools.netmon.filter", filter), [filter]);
  const [hideLan, setHideLan] = useState(() => localStorage.getItem("exotools.netmon.hidelan") === "1");
  useEffect(() => localStorage.setItem("exotools.netmon.hidelan", hideLan ? "1" : "0"), [hideLan]);
  const view: View = filter === "all" && hideLan ? "nolan" : filter;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>(() => {
    try {
      const v = JSON.parse(localStorage.getItem("exotools.netmon.sort") ?? "");
      if (v && typeof v.key === "string" && typeof v.desc === "boolean") return v;
    } catch {
      /* default below */
    }
    return { key: "name", desc: false };
  });
  useEffect(() => localStorage.setItem("exotools.netmon.sort", JSON.stringify(sort)), [sort]);
  const [connSort, setConnSort] = useState(() => savedOrder<ConnKey>("exotools.netmon.connsort", ["remote", "owner", "where", "proto", "state", "local", "dRx", "dTx", "rx", "tx"]));
  useEffect(() => localStorage.setItem("exotools.netmon.connsort", JSON.stringify(connSort)), [connSort]);
  const [landSort, setLandSort] = useState(() => savedOrder<LandKey>("exotools.netmon.landsort", ["name", "rx", "tx"]));
  useEffect(() => localStorage.setItem("exotools.netmon.landsort", JSON.stringify(landSort)), [landSort]);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showIdle, setShowIdle] = useState(() => localStorage.getItem("exotools.netmon.idle") !== "0");
  const [interval, setIntervalMs] = useState(2000);
  const job = useRef<Job | null>(null);
  const raw = useRef<Tick[]>([]);
  const minutes = useRef<Map<number, Record<string, Vec>>>(new Map());
  const meta = useRef<Map<string, Meta>>(new Map());
  const started = useRef<number>(0);
  const lastT = useRef<number>(0);
  const [signing, setSigning] = useState<Record<string, Signing>>({});
  const [geo, setGeo] = useState<Record<string, Geo>>({});
  const askedSign = useRef(new Set<string>());
  const askedGeo = useRef(new Set<string>());
  const geoBusy = useRef(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const askedNames = useRef(new Set<string>());
  const [mapOpen, setMapOpen] = useState(() => localStorage.getItem("exotools.netmon.map") === "1");
  useEffect(() => localStorage.setItem("exotools.netmon.map", mapOpen ? "1" : "0"), [mapOpen]);
  const [watch, setWatch] = useState(() => localStorage.getItem("exotools.netmon.watch") === "1");
  useEffect(() => localStorage.setItem("exotools.netmon.watch", watch ? "1" : "0"), [watch]);
  const watching = useRef(watch);
  watching.current = watch;
  const [news, setNews] = useState<News[]>([]);
  const habits = useRef<Record<string, Habit> | null>(null);
  habits.current ??= savedHabits();
  /** App → addresses not compared with its habits yet; and those that were. */
  const fresh = useRef(new Map<string, Set<string>>());
  const compared = useRef(new Set<string>());
  const flowMinutes = useRef<Map<number, Record<string, Flow>>>(new Map());

  const saveHabits = () => {
    try {
      localStorage.setItem(HABITS_KEY, JSON.stringify(habits.current));
    } catch {
      // Not kept, that is all.
    }
  };

  const onEvent = (ev: NetMonEvent) => {
    if (ev.kind === "error") {
      setError(ev.message);
      return;
    }
    if (ev.kind !== "tick") return;
    setError(null);
    const tick: Tick = { t: ev.t, dt: ev.dtMs, apps: {}, flows: {} };
    const m = Math.floor(ev.t / 60_000) * 60_000;
    const bucket = minutes.current.get(m) ?? {};
    const flowBucket = flowMinutes.current.get(m) ?? {};
    const present = new Set<string>();
    for (const a of ev.apps) {
      present.add(a.key);
      const v = vecOf(a);
      const active = v.some((x) => x > 0);
      if (active) {
        tick.apps[a.key] = v;
        bucket[a.key] = add(bucket[a.key], v);
      }
      const flow = flowOf(a.conns);
      if (Object.values(flow).some(([rx, tx]) => rx + tx > 0)) {
        addFlow((tick.flows[a.key] = {}), flow);
        addFlow((flowBucket[a.key] ??= {}), flow);
      }
      if (watching.current) {
        const h = (habits.current![a.key] ??= { ms: 0, countries: [], owners: [] });
        h.ms += ev.dtMs;
        for (const ip of Object.keys(flow)) {
          if (compared.current.has(`${a.key} ${ip}`)) continue;
          if (!fresh.current.has(a.key)) fresh.current.set(a.key, new Set());
          fresh.current.get(a.key)!.add(ip);
        }
      }
      const old = meta.current.get(a.key);
      meta.current.set(a.key, {
        name: a.name,
        path: a.path,
        procs: a.procs,
        pids: a.pids,
        conns: a.conns,
        lastActive: active ? ev.t : (old?.lastActive ?? 0),
        now: v,
        nowDt: ev.dtMs,
      });
    }
    // Apps that closed all sockets keep their history but no longer have live connections.
    for (const [k, mt] of meta.current) if (!present.has(k)) meta.current.set(k, { ...mt, conns: [], now: [0, 0, 0, 0, 0, 0] });
    // Once a minute is enough: at worst a minute of learning is lost.
    if (watching.current && !minutes.current.has(m)) saveHabits();
    minutes.current.set(m, bucket);
    flowMinutes.current.set(m, flowBucket);
    raw.current.push(tick);
    while (raw.current.length && raw.current[0].t < ev.t - RAW_KEEP) raw.current.shift();
    for (const k of minutes.current.keys()) if (k < ev.t - MIN_KEEP) minutes.current.delete(k);
    for (const k of flowMinutes.current.keys()) if (k < ev.t - MIN_KEEP) flowMinutes.current.delete(k);
    lastT.current = ev.t;
    setVersion((x) => x + 1);
  };

  const start = async (ms = interval) => {
    if (job.current) return;
    setError(null);
    setRunning(true);
    if (!started.current) started.current = Date.now();
    const j = api.netMonitor(ms, onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      setRunning(false);
      job.current = null;
    }
  };
  const stop = () => job.current?.cancel();

  // Monitoring is passive and cheap — start as soon as the tool is opened.
  useEffect(() => {
    start();
    return () => {
      job.current?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeInterval = async (ms: number) => {
    setIntervalMs(ms);
    if (job.current) {
      const j = job.current;
      await j.cancel();
      await j.done.catch(() => {});
      start(ms);
    }
  };

  const reset = () => {
    raw.current = [];
    minutes.current = new Map();
    flowMinutes.current = new Map();
    setNews([]);
    meta.current = new Map();
    started.current = Date.now();
    setSelected(null);
    setExpanded(new Set());
    setVersion((x) => x + 1);
  };

  // ---- aggregate the chosen period ----
  const now = lastT.current || Date.now();
  const from = now - period;
  const useRaw = period <= RAW_KEEP;
  const totals = new Map<string, Vec>();
  const nBins = 120;
  const binMs = Math.max(useRaw ? interval : 60_000, period / nBins);
  const binCount = Math.round(period / binMs);
  const binsAll: [number, number][] = Array.from({ length: binCount }, () => [0, 0]);
  const binsSel: [number, number][] = Array.from({ length: binCount }, () => [0, 0]);
  const addBin = (t: number, key: string, v: Vec) => {
    const i = binCount - 1 - Math.floor((now - t) / binMs);
    if (i < 0 || i >= binCount) return;
    binsAll[i][0] += rxOf(v, view);
    binsAll[i][1] += txOf(v, view);
    if (key === selected) {
      binsSel[i][0] += rxOf(v, view);
      binsSel[i][1] += txOf(v, view);
    }
  };
  if (useRaw) {
    for (const tk of raw.current) {
      if (tk.t <= from) continue;
      for (const [k, v] of Object.entries(tk.apps)) {
        totals.set(k, add(totals.get(k), v));
        addBin(tk.t, k, v);
      }
    }
  } else {
    for (const [m, apps] of minutes.current) {
      if (m + 60_000 <= from) continue;
      for (const [k, v] of Object.entries(apps)) {
        totals.set(k, add(totals.get(k), v));
        addBin(m + 30_000, k, v);
      }
    }
  }
  // ---- who the apps talk to, over the chosen period ----
  const flows: Record<string, Flow> = {};
  if (mapOpen) {
    const parts = useRaw ? raw.current.filter((tk) => tk.t > from).map((tk) => tk.flows) : [...flowMinutes.current].filter(([m]) => m + 60_000 > from).map(([, f]) => f);
    for (const p of parts) for (const [k, f] of Object.entries(p)) if (!selected || k === selected) addFlow((flows[k] ??= {}), f);
  }
  const lands = byCountry(flows, geo);
  if (landSort) {
    const of = (l: (typeof lands)[number]) => (landSort.key === "name" ? countryName(l.code) : l[landSort.key]);
    lands.sort((a, b) => compare(of(a), of(b)) * (landSort.desc ? -1 : 1));
  }
  const spotKey = JSON.stringify(
    spots(flows, geo).map((s) => ({
      lat: s.lat,
      lon: s.lon,
      tag: s.ips > 1 ? String(s.ips) : undefined,
      label: `<b>${esc(place(s.geo))}</b><br>${s.owners.slice(0, 6).map(esc).join("<br>")}${s.owners.length > 6 ? "<br>…" : ""}`,
    })),
  );
  // The same places must stay the same array: the map redraws its markers for a new one.
  const points = useMemo(() => JSON.parse(spotKey), [spotKey]);

  // ---- the apps with the most traffic, in the last hour and day ----
  const most = (ms: number) => {
    const sums = new Map<string, Vec>();
    for (const [m, apps] of minutes.current) if (m + 60_000 > now - ms) for (const [k, v] of Object.entries(apps)) sums.set(k, add(sums.get(k), v));
    return top(sums, (v) => rxOf(v, view) + txOf(v, view));
  };

  const toRate = (b: [number, number][]) => b.map(([r, t]) => [r / (binMs / 1000), t / (binMs / 1000)] as [number, number]);
  const sinceStart = started.current ? now - started.current : 0;

  const q = query.trim().toLowerCase();
  const rows = [...meta.current.entries()]
    .map(([key, m]) => {
      const v = totals.get(key);
      const conns = view === "all" ? m.conns : view === "nolan" ? m.conns.filter((c) => c.class !== "lan") : m.conns.filter((c) => c.class === view);
      const sec = m.nowDt / 1000 || 1;
      return {
        key,
        m,
        v,
        conns,
        rx: rxOf(v, view),
        tx: txOf(v, view),
        rateIn: rxOf(m.now, view) / sec,
        rateOut: txOf(m.now, view) / sec,
      };
    })
    .filter((r) => r.rx + r.tx > 0 || r.conns.length > 0)
    .filter((r) => !q || r.m.name.toLowerCase().includes(q) || r.m.procs.some((p) => p.toLowerCase().includes(q)) || r.m.path?.toLowerCase().includes(q) || r.conns.some((c) => c.remote.includes(q) || names[ipOf(c.remote) ?? ""]?.toLowerCase().includes(q)));
  const has = (r: (typeof rows)[number], c: NetClass, i: number) => (r.v && r.v[i] + r.v[i + 1] > 0) || r.m.conns.some((x) => x.class === c);
  const val = (r: (typeof rows)[number]): number | string => {
    switch (sort.key) {
      case "name":
        return r.m.name;
      case "sign":
        return (r.m.path && signing[r.m.path]?.publisher) || "\uffff";
      case "where":
        return (has(r, "inet", 0) ? "1" : "") + (has(r, "lan", 2) ? "2" : "") + (has(r, "lo", 4) ? "3" : "");
      case "conns":
        return r.conns.length;
      case "last":
        return r.m.lastActive;
      default:
        return r[sort.key];
    }
  };
  // Idle = connections open but no traffic in the period: below the active ones, but not where that would break a group apart.
  const isIdle = (r: (typeof rows)[number]) => r.rx + r.tx === 0;
  rows.sort((a, b) => {
    if (!["sign", "where", "conns"].includes(sort.key) && isIdle(a) !== isIdle(b)) return isIdle(a) ? 1 : -1;
    const c = compare(val(a), val(b));
    return (sort.desc ? -c : c) || b.rx + b.tx - (a.rx + a.tx) || a.m.name.localeCompare(b.m.name);
  });
  const idleCount = rows.filter(isIdle).length;
  const shown = showIdle ? rows : rows.filter((r) => !isIdle(r));
  const idleText = (r: (typeof rows)[number]) =>
    r.m.lastActive ? t("idle {time}", { time: ago(r.m.lastActive, now) }) : t("idle ≥ {time}", { time: ago(started.current, now).replace(t("now"), t("{n} s", { n: 0 })) });

  // Signing info for every app in the table, fetched once per path.
  const needSign = rows.map((r) => r.m.path).filter((p): p is string => !!p && !askedSign.current.has(p));
  useEffect(() => {
    if (!needSign.length) return;
    needSign.forEach((p) => askedSign.current.add(p));
    api.appSigning(needSign).then((m) => setSigning((s) => ({ ...s, ...m })), () => {});
  });

  const sum = rows.reduce((s, r) => [s[0] + r.rx, s[1] + r.tx, s[2] + r.rateIn, s[3] + r.rateOut, s[4] + r.conns.length], [0, 0, 0, 0, 0]);
  const sel = selected ? meta.current.get(selected) : undefined;
  // Stable order (by kind, then address) so rows do not jump while counters change.
  const CLASS_ORDER: Record<NetClass, number> = { inet: 0, lan: 1, lo: 2 };
  const connVal = (c: NetConn): string | number => {
    const ip = ipOf(c.remote) ?? "";
    switch (connSort!.key) {
      case "remote":
        return names[ip] || c.remote;
      case "owner":
        return c.class === "inet" ? ownerOf(geo[ip]) || "\uffff" : "\uffff" + c.class;
      case "where":
        return CLASS_ORDER[c.class];
      default:
        return c[connSort!.key];
    }
  };
  const connsOf = (r: (typeof rows)[number]) =>
    [...r.conns].sort((a, b) => (connSort ? compare(connVal(a), connVal(b)) * (connSort.desc ? -1 : 1) : 0) || CLASS_ORDER[a.class] - CLASS_ORDER[b.class] || (a.remote.startsWith("*") ? 1 : 0) - (b.remote.startsWith("*") ? 1 : 0) || a.remote.localeCompare(b.remote) || a.local.localeCompare(b.local));
  const toggle = (key: string) => {
    const open = !expanded.has(key);
    setExpanded((e) => {
      const n = new Set(e);
      if (open) n.add(key);
      else n.delete(key);
      return n;
    });
    setSelected(open ? key : selected === key ? null : selected);
  };
  // Names of the Internet addresses of the opened apps, from the system's DNS.
  const openIps = [...new Set(shown.filter((r) => expanded.has(r.key)).flatMap((r) => Object.keys(flowOf(r.conns))))];
  useEffect(() => {
    const ask = openIps.filter((ip) => !askedNames.current.has(ip));
    if (!ask.length) return;
    ask.forEach((ip) => askedNames.current.add(ip));
    api.reverseNames(ask).then((m) => setNames((n) => ({ ...n, ...m })), () => {});
  });
  // Owner / country: of the opened apps, of the map, and of everything only when asked to watch. One request at a time.
  useEffect(() => {
    if (geoBusy.current) return;
    const wanted = new Set([...openIps, ...Object.values(flows).flatMap((f) => Object.keys(f)), ...(watch ? [...fresh.current.values()].flatMap((s) => [...s]) : [])]);
    const ask = [...wanted].filter((ip) => !geo[ip] && !askedGeo.current.has(ip)).slice(0, 100);
    if (!ask.length) return;
    geoBusy.current = true;
    ask.forEach((ip) => askedGeo.current.add(ip));
    api
      .geoBatch(ask)
      .catch(() => ({}) as Record<string, Geo>)
      .then((m) => {
        geoBusy.current = false;
        // No answer for some: ask again in a minute.
        const missed = ask.filter((ip) => !m[ip]);
        if (missed.length) setTimeout(() => missed.forEach((ip) => askedGeo.current.delete(ip)), 60_000);
        setGeo((g) => ({ ...g, ...m }));
      });
  });
  // Compare the places of new addresses with what is usual for the app.
  useEffect(() => {
    if (!watch) return;
    const out: News[] = [];
    let changed = false;
    for (const [app, ips] of fresh.current)
      for (const ip of ips) {
        if (!geo[ip]) continue;
        ips.delete(ip);
        compared.current.add(`${app} ${ip}`);
        changed = true;
        const n = learn((habits.current![app] ??= { ms: 0, countries: [], owners: [] }), geo[ip]);
        if (n) out.push({ t: Date.now(), app, name: meta.current.get(app)?.name ?? app, ip, ...n });
      }
    if (changed) saveHabits();
    if (out.length) setNews((old) => [...out, ...old].slice(0, 200));
  });
  const newApps = new Set(news.map((n) => n.app));
  const newIps = new Set(news.map((n) => `${n.app} ${n.ip}`));

  const th = (key: SortKey, label: string, right = true) => (
    <th
      className={(right ? "r " : "") + "sortable" + (sort.key === key ? " sorted" : "")}
      onClick={() => setSort((s) => turn(s, key, ["name", "sign", "where"].includes(key)))}
    >
      {arrow(sort.key === key, sort.desc)}
      {label}
    </th>
  );

  const connTh = (key: ConnKey, label: string, right = false) => (
    <th className={(right ? "r " : "") + "sortable" + (connSort?.key === key ? " sorted" : "")} onClick={() => setConnSort((s) => turn(s, key, !right))}>
      {arrow(connSort?.key === key, !!connSort?.desc)}
      {label}
    </th>
  );
  const landBtn = (key: LandKey, label: string) => (
    <button type="button" className={"th-sort" + (landSort?.key === key ? " sorted" : "")} onClick={() => setLandSort((s) => turn(s, key, key === "name"))}>
      {arrow(landSort?.key === key, !!landSort?.desc)}
      {label}
    </button>
  );

  const report = () =>
    [
      `Network activity, last ${PERIODS.find((p) => p[1] === period)?.[0]} (${FILTERS.find((f) => f[0] === filter)?.[1]}${view === "nolan" ? ", without LAN" : ""})`,
      ["Application", "Signed by", "Connections", "Received", "Sent", "Last activity", "Path"].join("\t"),
      ...rows.map((r) => [r.m.name, r.m.path ? (signing[r.m.path]?.publisher ?? "") : "", r.conns.length, bytes(r.rx), bytes(r.tx), ago(r.m.lastActive, now), r.m.path ?? ""].join("\t")),
    ].join("\n");

  return (
    <div className="tool netmon">
      <div className="toolbar">
        <div className="seg">
          {FILTERS.map(([f, l]) => (
            <button key={f} type="button" className={"tab" + (filter === f ? " active" : "")} onClick={() => setFilter(f)}>
              {t(l)}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <div className="seg">
          {PERIODS.map(([l, p]) => (
            <button
              key={p}
              type="button"
              className={"tab" + (period === p ? " active" : "")}
              onClick={() => setPeriod(p)}
              title={p > sinceStart && running ? t("Monitoring started less than this ago — shows what was collected so far") : undefined}
            >
              {t(l)}
            </button>
          ))}
        </div>
        <select value={interval} onChange={(e) => changeInterval(Number(e.target.value))} title={t("Sampling interval")}>
          {[1000, 2000, 5000].map((v) => (
            <option key={v} value={v}>
              {t("every {n} s", { n: v / 1000 })}
            </option>
          ))}
        </select>
        {running ? (
          <button type="button" className="btn stop" onClick={stop}>
            {t("Pause")}
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={() => start()}>
            {t("Start")}
          </button>
        )}
      </div>
      <ErrorBox error={error} />

      <div className="stats">
        <Stat label={t("Apps")} value={rows.length} />
        <Stat label={t("Connections")} value={sum[4]} />
        <Stat label={t("Download now")} value={rate(sum[2])} />
        <Stat label={t("Upload now")} value={rate(sum[3])} />
        <Stat label={t("Received")} value={bytes(sum[0])} />
        <Stat label={t("Sent")} value={bytes(sum[1])} />
      </div>

      {(() => {
        const HOUR = 60 * 60_000;
        const since = sinceStart < 60_000 ? "" : sinceStart < HOUR ? t("{n} min", { n: Math.floor(sinceStart / 60_000) }) : t("{n} h", { n: Math.floor(sinceStart / HOUR) });
        const day = sinceStart >= 24 * HOUR ? t("Last 24 hours") : since ? t("Since start, {time}", { time: since }) : t("Since start");
        const lines: [string, [string, number][]][] = [...(sinceStart > HOUR ? [[t("Last hour"), most(HOUR)] as [string, [string, number][]]] : []), [day, most(24 * HOUR)]];
        return (
          <div className="most">
            <b>{t("Most traffic")}</b>
            {lines.map(([label, list]) => (
              <span key={label}>
                <span className="muted">{label}:</span>{" "}
                {list.length
                  ? list.map(([k, b], i) => (
                      <Fragment key={k}>
                        {i ? " · " : ""}
                        <button type="button" className="link" onClick={() => setSelected(k)}>
                          {meta.current.get(k)?.name ?? k}
                        </button>{" "}
                        <span className="mono">{bytes(b)}</span>
                      </Fragment>
                    ))
                  : "—"}
              </span>
            ))}
          </div>
        );
      })()}

      {watch && news.length ? (
        <div className="card">
          <div className="card-title">
            {t("New connections")}
            <button type="button" className="btn ghost small" onClick={() => setNews([])}>
              {t("Mark as seen")}
            </button>
          </div>
          <div className="news">
            {news.map((n) => (
              <div key={`${n.app} ${n.ip}`}>
                <span className="muted mono">{new Date(n.t).toLocaleTimeString(currentLang(), { hour: "2-digit", minute: "2-digit" })}</span>
                <button type="button" className="link" onClick={() => setSelected(n.app)}>
                  {n.name}
                </button>
                <span>
                  {n.country ? `${t("new country")}: ${flag(n.country)} ${countryName(n.country)}` : ""}
                  {n.country && n.owner ? ", " : ""}
                  {n.owner ? `${t("new company")}: ${n.owner}` : ""}
                </span>
                <span className="muted mono">{n.ip}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="card chart-card">
        <div className="card-title">
          {sel ? (
            <>
              <Avatar name={sel.name} /> {sel.name}
              <button type="button" className="btn ghost small" style={{ marginLeft: 0 }} onClick={() => setSelected(null)} title={t("Show all applications")}>
                × {t("All apps")}
              </button>
            </>
          ) : (
            <>{t("Bandwidth · all applications")}</>
          )}
          <span className="legend">
            <i className="dl" /> {t("Download")} <i className="ul" /> {t("Upload")}
          </span>
        </div>
        <TrafficChart bins={toRate(sel ? binsSel : binsAll)} binMs={binMs} period={period} />
      </div>

      {mapOpen ? (
        <div className="card">
          <div className="card-title">{sel ? t("Where {app} connects", { app: sel.name }) : t("Where the apps connect")}</div>
          <div className="lands">
            <GeoMap points={points} path={false} height={340} fitKey={points.length ? `${selected} ${period}` : ""} />
            <div className="lands-list">
              <div className="lands-head">
                {landBtn("name", t("Country"))}
                <span>
                  {landBtn("rx", t("Received"))} {landBtn("tx", t("Sent"))}
                </span>
              </div>
              {lands.map((l) => (
                <div key={l.code}>
                  <span className="ellip">
                    {l.code ? flag(l.code) + " " : ""}
                    {countryName(l.code)}
                  </span>
                  <span className="mono">
                    ↓ {bytes(l.rx)} ↑ {bytes(l.tx)}
                  </span>
                  <span className="muted ellip apps-of">{l.apps.map((a) => meta.current.get(a)?.name ?? a).join(", ")}</span>
                </div>
              ))}
              {lands.length ? null : <span className="muted">{t("No internet traffic in this period.")}</span>}
            </div>
          </div>
        </div>
      ) : null}

      <div className="statusline">
        <span className="muted">
          {running ? <span className="dot on" /> : <span className="dot off" />} {running ? t("Monitoring") : t("Paused")} — {t("click an app to see its connections and signature.")}
        </span>
        <span className="spacer" />
        <button type="button" className={"btn ghost small" + (mapOpen ? " active" : "")} aria-pressed={mapOpen} onClick={() => setMapOpen(!mapOpen)} title={t("To find the country and the owner, the addresses the apps connect to are sent to ip-api.com.")}>
          {mapOpen ? t("Hide map") : t("World map")}
        </button>
        <label
          className="check-inline"
          title={t("Marks an app that connects to a country or a company it never used before. Each app is watched for an hour first.") + "\n" + t("To find the country and the owner, the addresses the apps connect to are sent to ip-api.com.")}
        >
          <input type="checkbox" checked={watch} onChange={(e) => setWatch(e.target.checked)} /> {t("Watch for new")}
        </label>
        <label className="check-inline" title={t("Apps with open connections but no traffic during the period")}>
          <input
            type="checkbox"
            checked={showIdle}
            onChange={(e) => {
              setShowIdle(e.target.checked);
              localStorage.setItem("exotools.netmon.idle", e.target.checked ? "1" : "0");
            }}
          />{" "}
          {t("Show idle")}{idleCount ? ` (${idleCount})` : ""}
        </label>
        {filter === "all" && (
          <label className="check-inline" title={t("Leave out local-network traffic and sockets (mDNS *:5353, router, printers…) in All")}>
            <input type="checkbox" checked={hideLan} onChange={(e) => setHideLan(e.target.checked)} /> {t("Hide LAN")}
          </label>
        )}
        <input className="filter" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search apps, IPs…")} spellCheck={false} />
        <button type="button" className="btn ghost small" onClick={reset} title={t("Forget collected history")}>
          {t("Reset")}
        </button>
        <CopyButton text={report} label={t("Copy table")} />
      </div>

      <div className="card table-wrap">
        <table className="table hops apps">
          {/* Fixed column widths: the table must not re-layout on every tick. */}
          <colgroup>
            <col />
            <col style={{ width: 190 }} />
            <col style={{ width: 190 }} />
            <col style={{ width: 70 }} />
            <col style={{ width: 110 }} />
            <col style={{ width: 110 }} />
            <col style={{ width: 95 }} />
            <col style={{ width: 95 }} />
            <col style={{ width: 110 }} />
          </colgroup>
          <thead>
            <tr>
              {th("name", t("Application"), false)}
              {th("sign", t("Signing"), false)}
              {th("where", t("Where"), false)}
              {th("conns", t("Conns"))}
              {th("rateIn", t("↓ now"))}
              {th("rateOut", t("↑ now"))}
              {th("rx", t("Received"))}
              {th("tx", t("Sent"))}
              {th("last", t("Last activity"))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const open = expanded.has(r.key);
              const idle = isIdle(r);
              const sg = r.m.path ? signing[r.m.path] : undefined;
              const conns = open ? connsOf(r) : [];
              const sec = r.m.nowDt / 1000 || 1;
              return (
                <Fragment key={r.key}>
                  <tr className={"clickable" + (open ? " open" : "") + (r.key === selected ? " selected" : "") + (idle ? " idle" : "")} onClick={() => toggle(r.key)}>
                    <td title={r.m.path ?? r.m.procs.join(", ")}>
                      <span className="app-cell">
                        <span className="caret">{open ? "▾" : "▸"}</span>
                        <Avatar name={r.m.name} />
                        <span className="ellip app-name">{r.m.name}</span>
                        {watch && newApps.has(r.key) ? <span className="pill new">{t("NEW")}</span> : null}
                        {r.rateIn + r.rateOut > 0 ? <span className="dot on" title={t("Active now")} /> : null}
                      </span>
                    </td>
                    <td>{r.m.path ? <SignBadge s={sg} /> : <span className="muted">—</span>}</td>
                    <td>
                      <ClassBadges v={r.v} conns={r.m.conns} />
                    </td>
                    <td className="r mono">{r.conns.length || <span className="muted">0</span>}</td>
                    <td className="r mono">{r.rateIn ? rate(r.rateIn) : <span className="muted">—</span>}</td>
                    <td className="r mono">{r.rateOut ? rate(r.rateOut) : <span className="muted">—</span>}</td>
                    <td className="r mono b">{bytes(r.rx)}</td>
                    <td className="r mono">{bytes(r.tx)}</td>
                    <td className="r muted" title={idle ? t("Connections are open, but nothing was sent or received during the selected period") : undefined}>
                      {idle ? idleText(r) : ago(r.m.lastActive, now)}
                    </td>
                  </tr>
                  {open ? (
                    <tr className="sub-row">
                      <td colSpan={9}>
                        <div className="sub-info">
                          <span className="mono muted ellip" title={r.m.path ?? ""}>
                            {r.m.path ?? r.m.name}
                          </span>
                          <span className="muted">
                            PID {r.m.pids.join(", ")}
                            {r.m.procs.length > 1 || r.m.procs[0] !== r.m.name ? ` · ${r.m.procs.join(", ")}` : ""}
                          </span>
                        </div>
                        {sg ? (
                          <div className="sign-info">
                            <SignBadge s={sg} />
                            <span className="muted">{t(SIGN_LABEL[sg.kind])}</span>
                            {sg.teamId ? (
                              <span>
                                <span className="muted">Team ID</span> <span className="mono">{sg.teamId}</span>
                              </span>
                            ) : null}
                            {sg.identifier ? <span className="mono muted">{sg.identifier}</span> : null}
                            {sg.notarized ? <span className="cls lan">{t("Notarized")}</span> : null}
                            {sg.hardenedRuntime ? <span className="cls lo">Hardened runtime</span> : null}
                            {sg.authority.length ? (
                              <span className="chain muted" title={t("Certificate chain")}>
                                {sg.authority.join(" → ")}
                              </span>
                            ) : null}
                            {sg.timestamp ? <span className="muted">{t("signed {date}", { date: sg.timestamp })}</span> : null}
                          </div>
                        ) : null}
                        <table className="table conns">
                          <colgroup>
                            <col style={{ width: 245 }} />
                            <col />
                            <col style={{ width: 85 }} />
                            <col style={{ width: 50 }} />
                            <col style={{ width: 95 }} />
                            <col style={{ width: 130 }} />
                            <col style={{ width: 98 }} />
                            <col style={{ width: 98 }} />
                            <col style={{ width: 72 }} />
                            <col style={{ width: 72 }} />
                          </colgroup>
                          <thead>
                            <tr>
                              {connTh("remote", t("Remote"))}
                              {connTh("owner", t("Owner · country"))}
                              {connTh("where", t("Where"))}
                              {connTh("proto", t("Proto"))}
                              {connTh("state", t("State"))}
                              {connTh("local", t("Local"))}
                              {connTh("dRx", t("↓ now"), true)}
                              {connTh("dTx", t("↑ now"), true)}
                              {connTh("rx", t("Received"), true)}
                              {connTh("tx", t("Sent"), true)}
                            </tr>
                          </thead>
                          <tbody>
                            {withKeys(conns).map(([c, key]) => (
                              <tr key={key}>
                                <td className="mono" title={c.remote}>
                                  {names[ipOf(c.remote) ?? ""] ? (
                                    <div className="peer-name ellip" title={names[ipOf(c.remote)!]}>
                                      {names[ipOf(c.remote)!]}
                                    </div>
                                  ) : null}
                                  <Copyable value={ipOf(c.remote) ? c.remote : null}>{c.remote}</Copyable>
                                </td>
                                <td>
                                  {c.class === "inet" ? (
                                    <span className="owner-cell">
                                      <Owner g={geo[ipOf(c.remote) ?? ""]} />
                                      {watch && newIps.has(`${r.key} ${ipOf(c.remote)}`) ? <span className="pill new">{t("NEW")}</span> : null}
                                      <button type="button" className="btn ghost small" title={t("Whois: who owns this IP")} onClick={() => openTool("whois", ipOf(c.remote)!)}>
                                        Whois
                                      </button>
                                    </span>
                                  ) : (
                                    <span className="muted">{!ipOf(c.remote) ? t("not connected (listening)") : c.class === "lo" ? t("this computer") : t("local network")}</span>
                                  )}
                                </td>
                                <td>
                                  <span className={"cls " + c.class}>{t(CLASS_LABEL[c.class])}</span>
                                </td>
                                <td className="mono">{c.proto}</td>
                                <td className="muted">{c.state || "—"}</td>
                                <td className="mono muted" title={c.local}>
                                  <Copyable value={c.local} />
                                </td>
                                <td className="r mono">{c.dRx ? rate(c.dRx / sec) : <span className="muted">—</span>}</td>
                                <td className="r mono">{c.dTx ? rate(c.dTx / sec) : <span className="muted">—</span>}</td>
                                <td className="r mono">{bytes(c.rx)}</td>
                                <td className="r mono">{bytes(c.tx)}</td>
                              </tr>
                            ))}
                            {conns.length === 0 ? (
                              <tr>
                                <td colSpan={10} className="empty">
                                  {r.rx + r.tx ? t("No open connections right now — the traffic above was on connections that are already closed.") : t("No open connections right now.")}
                                </td>
                              </tr>
                            ) : null}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
            {shown.length === 0 ? (
              <tr>
                <td colSpan={9} className="empty">
                  {running ? t("Collecting… applications appear here as they use the network.") : q ? t("Nothing matches the search.") : t("Press Start to monitor network activity.")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
