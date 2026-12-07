import { Fragment, MouseEvent, useEffect, useRef, useState } from "react";
import { api, errText, flag, Geo, Job, NetApp, NetClass, NetConn, NetMonEvent, openTool, place, Signing } from "../lib/api";
import { CopyButton, ErrorBox, Stat, Copyable } from "../lib/ui";
import { t } from "../lib/i18n";

/** Bytes per class in one tick: [rx inet, tx inet, rx lan, tx lan, rx lo, tx lo]. */
type Vec = number[];
interface Tick {
  t: number;
  dt: number;
  apps: Record<string, Vec>;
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
type SortKey = "name" | "conns" | "rateIn" | "rateOut" | "rx" | "tx" | "last";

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

/** "1.2.3.4:443" / "[2001:db8::1]:443" -> IP, or null for "*". */
function ipOf(remote: string): string | null {
  if (remote.startsWith("*")) return null;
  if (remote.startsWith("[")) return remote.slice(1, remote.indexOf("]"));
  const i = remote.lastIndexOf(":");
  return i > 0 ? remote.slice(0, i) : remote;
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

  const onEvent = (ev: NetMonEvent) => {
    if (ev.kind === "error") {
      setError(ev.message);
      return;
    }
    if (ev.kind !== "tick") return;
    setError(null);
    const tick: Tick = { t: ev.t, dt: ev.dtMs, apps: {} };
    const m = Math.floor(ev.t / 60_000) * 60_000;
    const bucket = minutes.current.get(m) ?? {};
    const present = new Set<string>();
    for (const a of ev.apps) {
      present.add(a.key);
      const v = vecOf(a);
      const active = v.some((x) => x > 0);
      if (active) {
        tick.apps[a.key] = v;
        bucket[a.key] = add(bucket[a.key], v);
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
    minutes.current.set(m, bucket);
    raw.current.push(tick);
    while (raw.current.length && raw.current[0].t < ev.t - RAW_KEEP) raw.current.shift();
    for (const k of minutes.current.keys()) if (k < ev.t - MIN_KEEP) minutes.current.delete(k);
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
    .filter((r) => !q || r.m.name.toLowerCase().includes(q) || r.m.procs.some((p) => p.toLowerCase().includes(q)) || r.m.path?.toLowerCase().includes(q) || r.conns.some((c) => c.remote.includes(q)));
  const val = (r: (typeof rows)[number]): number | string =>
    sort.key === "name" ? r.m.name.toLowerCase() : sort.key === "conns" ? r.conns.length : sort.key === "last" ? r.m.lastActive : r[sort.key];
  // Idle = connections open but no traffic in the period: always below the active ones.
  const isIdle = (r: (typeof rows)[number]) => r.rx + r.tx === 0;
  rows.sort((a, b) => {
    if (isIdle(a) !== isIdle(b)) return isIdle(a) ? 1 : -1;
    const x = val(a);
    const y = val(b);
    const c = x < y ? -1 : x > y ? 1 : 0;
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
  const connsOf = (r: (typeof rows)[number]) =>
    [...r.conns].sort((a, b) => CLASS_ORDER[a.class] - CLASS_ORDER[b.class] || (a.remote.startsWith("*") ? 1 : 0) - (b.remote.startsWith("*") ? 1 : 0) || a.remote.localeCompare(b.remote) || a.local.localeCompare(b.local));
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
  // Owner / country of Internet peers of the expanded apps (one batched request for new IPs).
  const openConns = shown.filter((r) => expanded.has(r.key)).flatMap((r) => r.conns);
  const needGeo = [...new Set(openConns.filter((c) => c.class === "inet").map((c) => ipOf(c.remote)))].filter(
    (ip): ip is string => !!ip && !askedGeo.current.has(ip),
  );
  useEffect(() => {
    if (!needGeo.length) return;
    needGeo.forEach((ip) => askedGeo.current.add(ip));
    api.geoBatch(needGeo).then((m) => setGeo((g) => ({ ...g, ...m })), () => needGeo.forEach((ip) => askedGeo.current.delete(ip)));
  });

  const th = (key: SortKey, label: string, right = true) => (
    <th
      className={(right ? "r " : "") + "sortable" + (sort.key === key ? " sorted" : "")}
      onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" }))}
    >
      {label}
      {sort.key === key ? (sort.desc ? " ▾" : " ▴") : ""}
    </th>
  );

  const report = () =>
    [
      `Network activity, last ${PERIODS.find((p) => p[1] === period)?.[0]} (${FILTERS.find((f) => f[0] === filter)?.[1]}${view === "nolan" ? ", without LAN" : ""})`,
      ["Application", "Signed by", "Connections", "Received", "Sent", "Last activity", "Path"].join("\t"),
      ...rows.map((r) => [r.m.name, r.m.path ? (signing[r.m.path]?.publisher ?? "") : "", r.conns.length, bytes(r.rx), bytes(r.tx), ago(r.m.lastActive, now), r.m.path ?? ""].join("\t")),
    ].join("\n");

  return (
    <div className="tool">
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

      <div className="statusline">
        <span className="muted">
          {running ? <span className="dot on" /> : <span className="dot off" />} {running ? t("Monitoring") : t("Paused")} — {t("click an app to see its connections and signature.")}
        </span>
        <span className="spacer" />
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
            <col style={{ width: 130 }} />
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
              <th>{t("Signing")}</th>
              <th>{t("Where")}</th>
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
                            <col style={{ width: "19%" }} />
                            <col />
                            <col style={{ width: 100 }} />
                            <col style={{ width: 60 }} />
                            <col style={{ width: 105 }} />
                            <col style={{ width: "15%" }} />
                            <col style={{ width: 90 }} />
                            <col style={{ width: 90 }} />
                            <col style={{ width: 80 }} />
                            <col style={{ width: 80 }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th>{t("Remote")}</th>
                              <th>{t("Owner · country")}</th>
                              <th>{t("Where")}</th>
                              <th>{t("Proto")}</th>
                              <th>{t("State")}</th>
                              <th>{t("Local")}</th>
                              <th className="r">{t("↓ now")}</th>
                              <th className="r">{t("↑ now")}</th>
                              <th className="r">{t("Received")}</th>
                              <th className="r">{t("Sent")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {withKeys(conns).map(([c, key]) => (
                              <tr key={key}>
                                <td className="mono" title={c.remote}>
                                  <Copyable value={ipOf(c.remote) ? c.remote : null}>{c.remote}</Copyable>
                                </td>
                                <td>
                                  {c.class === "inet" ? (
                                    <span className="owner-cell">
                                      <Owner g={geo[ipOf(c.remote) ?? ""]} />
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
