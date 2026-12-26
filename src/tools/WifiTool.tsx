import { useEffect, useRef, useState } from "react";
import { ANDROID, api, errText, keepAwake, WINDOWS } from "../lib/api";
import { t, tx } from "../lib/i18n";
import { advise, Band, bandName, BANDS, CHANNELS, EXTENT, freq, hintsFor, hue, sameRouter, signalTone, span, WifiNet, WifiScan } from "../lib/wifi";
import { CoverageMap } from "./CoverageMap";
import { CopyButton, ErrorBox, Field, NumInput, RunButton, Stat, useColumns } from "../lib/ui";

/** A network that misses a scan stays this long: weak ones come and go. */
const KEEP_MS = 60_000;
const HISTORY_MS = 10 * 60_000;
const EVERY_KEY = "exotools.wifi.every";

interface Row extends WifiNet {
  key: string;
  seen: number;
  mine: boolean;
}
type Point = { at: number; rssi: number };

const savedEvery = () => {
  try {
    const v = Number(localStorage.getItem(EVERY_KEY));
    return v >= 1 && v <= 3600 ? v : 5;
  } catch {
    return 5;
  }
};

const EVERY_HINT = ANDROID
  ? "Your own network is measured every time. Android scans the others for an app at most four times in two minutes."
  : WINDOWS
    ? "Your own network is measured every time, the others about every 10 seconds."
    : "Your own network is measured every time. macOS scans the others for real about every 18 seconds, however often it is asked.";
const WHY_LOCATION = ANDROID
  ? "Android lists Wi-Fi networks only to apps that may use the precise location. The app does not read where you are."
  : WINDOWS
    ? "Windows lists Wi-Fi networks only when location access is on for desktop apps. The app does not read where you are."
    : "macOS hides the names of the networks until ExoIPtools may use Location Services. Channels and signal are shown anyway. The app does not read where you are.";

const title = (n: Pick<WifiNet, "ssid">, named: boolean) => n.ssid || (named ? t("(hidden)") : t("(no name)"));

export function WifiTool() {
  const [tab, setTab] = useState<"channels" | "coverage">("channels");
  return (
    <div className="tool">
      <div className="tabs">
        <button type="button" className={"tab" + (tab === "channels" ? " active" : "")} onClick={() => setTab("channels")}>
          {t("Networks and channels")}
        </button>
        <button type="button" className={"tab" + (tab === "coverage" ? " active" : "")} onClick={() => setTab("coverage")}>
          {t("Coverage map")}
        </button>
      </div>
      {/* Both stay: a scan goes on hold and measured points are kept while the other tab is open. */}
      <div hidden={tab !== "channels"}>
        <Channels />
      </div>
      <div className="tool" hidden={tab !== "coverage"}>
        <CoverageMap />
      </div>
    </div>
  );
}

function Channels() {
  const [every, setEvery] = useState(savedEvery);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<WifiScan | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [freshAt, setFreshAt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [only, setOnly] = useState<Band | 0>(0);
  const [sort, setSort] = useState<"rssi" | "channel" | "name">("rssi");
  const history = useRef(new Map<string, Point[]>());
  const box = useRef<HTMLDivElement>(null);
  const everyRef = useRef(every);
  everyRef.current = every;

  useEffect(() => {
    if (!running) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const known = new Map<string, Row>();
    history.current.clear();
    let asked = false;
    let first = true;
    let scannedAt = 0;
    keepAwake(true);
    const tick = async () => {
      const began = Date.now();
      // Scanning takes the adapter away from the traffic for moments: not while nobody looks.
      const looked = !!box.current?.offsetParent && !document.hidden;
      if (looked || first) {
        first = false;
        setBusy(true);
        try {
          const s = await api.wifiScan();
          if (over) return;
          if (s.names === "ask" && !asked) {
            asked = true;
            api.wifiAsk().catch(() => {});
          }
          const now = Date.now();
          const c = s.current;
          const at = now - s.ageMs;
          const fresh = at > scannedAt + 1000;
          if (fresh) scannedAt = at;
          const named = s.networks.some((n) => n.bssid);
          // Without addresses networks cannot be told apart between scans: show the last scan only.
          if (!named) known.clear();
          else for (const k of known.keys()) if (k.startsWith("#")) known.delete(k);
          let mineFound = false;
          s.networks.forEach((n, i) => {
            const mine = !!c && !mineFound && (c.bssid ? c.bssid === n.bssid : !named && c.band === n.band && c.channel === n.channel && c.width === n.width && Math.abs(c.rssi - n.rssi) <= 6);
            if (mine) mineFound = true;
            const key = n.bssid ?? "#" + i;
            const old = known.get(key);
            known.set(key, { ...n, rssi: mine ? c!.rssi : n.rssi, key, mine, seen: fresh || !old ? now : old.seen });
            if (n.bssid && !mine && (fresh || !old)) remember(key, now, n.rssi);
          });
          for (const [k, r] of known) if (now - r.seen > Math.max(KEEP_MS, everyRef.current * 2000) && !r.mine) known.delete(k);
          for (const r of known.values()) if (r.mine && c?.bssid && r.key !== c.bssid) r.mine = false;
          if (c) remember("", now, c.rssi);
          setScan(s);
          setRows([...known.values()]);
          if (fresh && s.networks.length) setFreshAt(at);
          setError(null);
        } catch (e) {
          if (!over) setError(t(errText(e)));
        } finally {
          if (!over) setBusy(false);
        }
      } else {
        // Go on as soon as the tool is back in sight.
        timer = setTimeout(tick, 500);
        return;
      }
      if (!over) timer = setTimeout(tick, Math.max(200, everyRef.current * 1000 - (Date.now() - began)));
    };
    const remember = (key: string, at: number, rssi: number) => {
      const list = (history.current.get(key) ?? []).filter((p) => at - p.at < HISTORY_MS);
      history.current.set(key, [...list, { at, rssi }]);
    };
    tick();
    return () => {
      over = true;
      keepAwake(false);
      clearTimeout(timer);
      setBusy(false);
    };
  }, [running]);

  const c = scan?.current;
  const named = rows.some((r) => r.bssid);
  const mine = rows.find((r) => r.mine);
  // Your router: the network you are on, its other bands, and its networks with other names.
  const home = mine ? rows.filter((r) => r === mine || (!!mine.ssid && r.ssid === mine.ssid)) : [];
  const own = (n: WifiNet) => home.some((h) => h === n || sameRouter(n, h));
  const chosen = rows.find((r) => r.key === picked) ?? mine;
  const points = chosen ? (history.current.get(chosen.mine ? "" : chosen.key) ?? []) : [];
  const listed = rows
    .filter((r) => !only || r.band === only)
    .sort((a, b) =>
      sort === "name"
        ? Number(!a.ssid) - Number(!b.ssid) || (a.ssid ?? "").localeCompare(b.ssid ?? "") || b.rssi - a.rssi
        : sort === "channel"
          ? a.band - b.band || a.channel - b.channel || b.rssi - a.rssi
          : b.rssi - a.rssi,
    );
  const report = () =>
    [
      ["SSID", "BSSID", t("Band"), t("Channel"), t("Width"), t("Signal"), t("Security")].join("\t"),
      ...listed.map((r) => [title(r, named), r.bssid ?? "", `${bandName(r.band)} GHz`, r.channel, `${r.width} MHz`, `${r.rssi} dBm`, r.security].join("\t")),
    ].join("\n");
  const cols = useColumns("wifi", 701);
  const head = (id: typeof sort, label: string, n: number) => (
    <th className={`sortable${sort === id ? " sorted" : ""}`} onClick={() => setSort(id)}>
      {label}
      {sort === id ? " ↓" : ""}
      {cols.grip(n)}
    </th>
  );

  return (
    <div className="tool" ref={box}>
      <form className="toolbar form" onSubmit={(e) => { e.preventDefault(); setRunning(true); }}>
        <Field label={t("Update every, s")} hint={t(EVERY_HINT)}>
          <NumInput
            value={every}
            min={1}
            max={3600}
            onChange={(v) => {
              setEvery(v);
              try {
                localStorage.setItem(EVERY_KEY, String(v));
              } catch {
                /* storage unavailable */
              }
            }}
          />
        </Field>
        <RunButton running={running} onRun={() => {}} onStop={() => setRunning(false)} />
        <div className="wifi-state muted">
          {busy ? <span className="spinner" /> : null}
          {busy && !scan ? t("Scanning all channels, up to 10 seconds…") : freshAt ? <Age at={freshAt} running={running} /> : null}
        </div>
      </form>
      <ErrorBox error={error} />
      {scan && scan.names !== "granted" ? (
        <div className="card wifi-ask">
          <div>
            {t(scan.names === "off" ? "Location is turned off on this phone, and Android then hides the Wi-Fi networks. Turn it on; the app does not read where you are." : WHY_LOCATION)}
          </div>
          <button type="button" className="btn small" onClick={() => (scan.names === "ask" ? api.wifiAsk() : api.wifiSettings()).catch((e) => setError(errText(e)))}>
            {scan.names === "ask" ? t("Allow") : t("Open settings")}
          </button>
        </div>
      ) : null}

      {c ? (
        <div className="stats">
          <Stat label={t("Your network")} value={c.ssid ?? "—"} />
          <Stat label={t("Channel")} value={c.channel} unit={`${bandName(c.band)} GHz, ${c.width} MHz`} />
          <Stat label={t("Signal")} value={c.rssi} unit="dBm" tone={signalTone(c.rssi)} />
          {c.noise ? <Stat label={t("Above the noise")} value={c.rssi - c.noise} unit="dB" tone={c.rssi - c.noise >= 25 ? "good" : c.rssi - c.noise >= 15 ? "warn" : "bad"} /> : null}
          <Stat label={t("Link speed")} value={Math.round(c.rateMbps)} unit="Mbit/s" />
        </div>
      ) : null}

      {c && mine && named ? (
        <div className="card">
          <div className="card-title">{t("What to improve")}</div>
          <ul className="wifi-hints">
            {hintsFor(rows, home, c).map((h) => (
              <li key={h.text + (h.vars?.band ?? "")} className={h.tone}>
                <span>
                  {t(h.text, h.vars)}
                  {h.radar ? " " + t("Radars use it too: when the router hears one, it changes the channel by itself.") : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!scan ? <div className="card muted">{t("Press Start to see the Wi-Fi networks around and the channels they use.")}</div> : null}
      {scan && (rows.length || scan.names === "granted")
        ? BANDS.map((b) => {
            const here = rows.filter((r) => r.band === b);
            const best = advise(b, here, own)[0];
            return (
              <div className="card" key={b}>
                <div className="card-title wifi-title">
                  {t("{band} GHz", { band: bandName(b) })}
                  <span className="muted">{t("networks: {n}", { n: here.length })}</span>
                  {here.length && freshAt ? (
                    <span className="wifi-best" title={t("By the signal and width of the neighbours' networks; your own router is left out.")}>
                      {t("Quietest channel: {ch}", { ch: best.channel })}
                      {best.radar ? <small> {t("(shared with radars)")}</small> : null}
                    </span>
                  ) : null}
                </div>
                {scan.bands.length && !scan.bands.includes(b) ? (
                  <div className="muted">{t("The Wi-Fi adapter of this device does not support {band} GHz.", { band: bandName(b) })}</div>
                ) : (
                  <BandChart band={b} rows={here} named={named} active={hover ?? chosen?.key ?? null} onHover={setHover} onPick={setPicked} />
                )}
              </div>
            );
          })
        : null}

      {chosen && points.length > 1 ? (
        <div className="card">
          <div className="card-title">
            {t("Signal over time")} <span className="muted">{title(chosen, named)}</span>
          </div>
          <SignalChart points={points} />
          {chosen.mine ? <div className="muted wifi-note">{t("Walk around the home with this device: where the line goes down, the coverage is weak.")}</div> : null}
        </div>
      ) : null}

      {scan ? (
        <>
          <div className="toolbar">
            <div className="seg">
              {([0, ...BANDS] as (Band | 0)[]).map((b) => (
                <button key={b} type="button" className={"tab" + (only === b ? " active" : "")} onClick={() => setOnly(b)}>
                  {b ? t("{band} GHz", { band: bandName(b) }) : t("All")}
                </button>
              ))}
            </div>
            <span className="spacer" />
            <CopyButton text={report} label={t("Copy list")} />
          </div>
          <div className="card table-wrap">
            {cols.style}
            <table className="table wifi-table snug" data-cols="wifi">
              <thead>
                <tr>
                  {head("name", t("Network"), 1)}
                  {head("channel", t("Channel"), 2)}
                  <th>
                    {t("Width")}
                    {cols.grip(3)}
                  </th>
                  {head("rssi", t("Signal"), 4)}
                  <th className="wifi-wide">
                    {t("Security")}
                    {cols.grip(5)}
                  </th>
                  <th className="wifi-wide">
                    {t("Standard")}
                    {cols.grip(6)}
                  </th>
                  <th className="wifi-wide" title={t("How busy the channel is and how many devices are connected, as the access point itself counts. Not all of them tell.")}>
                    {t("Load")}
                    {cols.grip(7)}
                  </th>
                  <th className="fill" aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {listed.map((r) => (
                  <tr
                    key={r.key}
                    className={"clickable" + (chosen?.key === r.key ? " selected" : "")}
                    onClick={() => setPicked(r.key)}
                    onMouseEnter={() => setHover(r.key)}
                    onMouseLeave={() => setHover(null)}
                  >
                    <td>
                      <span className="wifi-dot" style={{ background: color(r) }} />
                      <span className={r.ssid ? "b" : "muted"}>{title(r, named)}</span> {r.mine ? <span className="pill">{t("connected")}</span> : null}
                      {r.bssid ? (
                        <div className="sub mono">
                          {r.bssid} {r.vendor ?? ""}
                        </div>
                      ) : null}
                      <div className="sub wifi-more">{[r.security === "Open" ? tx("wifi", "Open") : r.security, r.standard, r.load != null ? `${t("Load")} ${r.load}%` : ""].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>
                      {r.channel}
                      <div className="sub">{bandName(r.band)} GHz</div>
                    </td>
                    <td>{r.width} MHz</td>
                    <td className={signalTone(r.rssi)}>{r.rssi} dBm</td>
                    <td className={"wifi-wide" + (r.security === "Open" || r.security === "WEP" ? " bad" : "")}>{r.security === "Open" ? tx("wifi", "Open") : r.security || "—"}</td>
                    <td className="wifi-wide">{r.standard || "—"}</td>
                    <td className="wifi-wide">
                      {r.load != null ? `${r.load}%` : "—"}
                      {r.stations != null ? <div className="sub">{t("devices: {n}", { n: r.stations })}</div> : null}
                    </td>
                    <td className="fill" aria-hidden="true" />
                  </tr>
                ))}
                {!listed.length ? (
                  <tr>
                    <td colSpan={8} className="empty">
                      {t("No networks found")}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

const color = (r: Row) => `hsl(${hue(r.bssid ?? `${r.band}/${r.channel}/${r.key}`)} 65% 50%)`;

function Age({ at, running }: { at: number; running: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  if (!running) return <>{t("Stopped")}</>;
  return <>{t("Neighbours scanned {n} s ago", { n: Math.max(0, Math.round((Date.now() - at) / 1000)) })}</>;
}

/** Width of an element in CSS pixels, so that text in the SVG keeps its size. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    if (!ref.current) return;
    const o = new ResizeObserver(([e]) => e.contentRect.width && setW(Math.round(e.contentRect.width)));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

const H = 230;
const TOP = 14;
const BASE = H - 22;
const LEFT = 38;
const MIN = -100;
const MAX = -20;
const yOf = (rssi: number) => BASE - ((Math.min(MAX, Math.max(MIN, rssi)) - MIN) / (MAX - MIN)) * (BASE - TOP);

function Levels({ w }: { w: number }) {
  return (
    <>
      {[-100, -80, -60, -40, -20].map((v) => (
        <g key={v}>
          <line className="wifi-grid" x1={LEFT} x2={w} y1={yOf(v)} y2={yOf(v)} />
          <text className="wifi-axis" x={LEFT - 6} y={yOf(v) + 4} textAnchor="end">
            {v}
          </text>
        </g>
      ))}
    </>
  );
}

function BandChart({ band, rows, named, active, onHover, onPick }: { band: Band; rows: Row[]; named: boolean; active: string | null; onHover: (k: string | null) => void; onPick: (k: string) => void }) {
  const [ref, w] = useWidth();
  const [lo, hi] = EXTENT[band];
  const x = (f: number) => LEFT + ((f - lo) / (hi - lo)) * (w - LEFT - 4);
  // Channel numbers, as many as fit.
  let last = -100;
  const ticks = CHANNELS[band].filter((ch) => {
    const at = x(freq(band, ch));
    if (at - last < 26) return false;
    last = at;
    return true;
  });
  // Names: the strongest first; one that would cover another moves up, or is left to the table.
  const placed: { x0: number; x1: number; y: number }[] = [];
  const strongest = [...rows].sort((a, b) => Number(b.key === active) - Number(a.key === active) || b.rssi - a.rssi);
  const labels = strongest.flatMap((r) => {
    if (!r.ssid && r.key !== active) return [];
    const full = title(r, named);
    const text = full.length > 18 ? full.slice(0, 17) + "…" : full;
    const half = text.length * 3.5 + 3;
    const [a, b] = span(r);
    const mid = Math.min(w - half, Math.max(LEFT + half, x((a + b) / 2)));
    for (let k = 0; k < 5; k++) {
      const y = yOf(r.rssi) - 5 - k * 13;
      if (y < 9) break;
      if (placed.some((p) => Math.abs(p.y - y) < 12 && p.x0 < mid + half && p.x1 > mid - half)) continue;
      placed.push({ x0: mid - half, x1: mid + half, y });
      return [{ r, text, mid, y }];
    }
    return [];
  });
  return (
    <div ref={ref} className="wifi-chart">
      <svg width={w} height={H} role="img" aria-label={t("Networks by channel, {band} GHz", { band: bandName(band) })} onMouseLeave={() => onHover(null)}>
        <Levels w={w} />
        {ticks.map((ch) => (
          <text key={ch} className="wifi-axis" x={x(freq(band, ch))} y={H - 6} textAnchor="middle">
            {ch}
          </text>
        ))}
        {[...strongest].reverse().map((r) => {
          const [a, b] = span(r);
          const [x0, x1, y] = [x(a), x(b), yOf(r.rssi)];
          const s = Math.min((x1 - x0) / 2, Math.max(6, (x1 - x0) * 0.22));
          return (
            <path
              key={r.key}
              className={"wifi-net" + (r.key === active ? " active" : "") + (r.mine ? " mine" : "")}
              style={{ fill: color(r), stroke: color(r) }}
              d={`M${x0} ${BASE}C${x0 + s * 0.5} ${BASE} ${x0 + s * 0.4} ${y} ${x0 + s} ${y}L${x1 - s} ${y}C${x1 - s * 0.4} ${y} ${x1 - s * 0.5} ${BASE} ${x1} ${BASE}`}
              onMouseEnter={() => onHover(r.key)}
              onClick={() => onPick(r.key)}
            >
              <title>{`${title(r, named)}\n${t("Channel")} ${r.channel}, ${r.width} MHz, ${r.rssi} dBm`}</title>
            </path>
          );
        })}
        {labels.map(({ r, text, mid, y }) => (
          <text key={r.key} className={"wifi-label" + (r.key === active || r.mine ? " strong" : "")} x={mid} y={y} textAnchor="middle">
            {text}
          </text>
        ))}
      </svg>
    </div>
  );
}

function SignalChart({ points }: { points: Point[] }) {
  const [ref, w] = useWidth();
  const end = points[points.length - 1].at;
  const from = Math.min(points[0].at, end - 60_000);
  const x = (at: number) => LEFT + ((at - from) / (end - from)) * (w - LEFT - 6);
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div ref={ref} className="wifi-chart">
      <svg width={w} height={H} role="img" aria-label={t("Signal over time")}>
        <Levels w={w} />
        <polyline className="wifi-line" points={points.map((p) => `${x(p.at)},${yOf(p.rssi)}`).join(" ")} />
        <circle className="wifi-now" cx={x(end)} cy={yOf(points[points.length - 1].rssi)} r="3.5" />
        <text className="wifi-axis" x={LEFT} y={H - 6}>
          {time(from)}
        </text>
        <text className="wifi-axis" x={w - 4} y={H - 6} textAnchor="end">
          {time(end)}
        </text>
      </svg>
    </div>
  );
}
