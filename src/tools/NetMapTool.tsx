import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ANDROID, api, errText, isLocalAddr, Job, keepAwake, LanEvent, LanHost, mapBox, MOBILE } from "../lib/api";
import { compare, deviceName, findMap, fits, fromFile, inOrder, layout, Live, MapDevice, NetMap, remember, toFile } from "../lib/netmap";
import { mapInPage, toPage } from "../lib/mappage";
import { t } from "../lib/i18n";
import { LogoPicture, OsLogo } from "../lib/oslogo";
import { ClearableInput, Copyable, ErrorBox, Field, RunButton, Stat } from "../lib/ui";
import { RowActions } from "./LanScanTool";

/** The maps of the networks this device has been on, the last one first. */
const STORE_KEY = "exotools.netmaps";
/** Up to 0.13.1: one map. */
const OLD_KEY = "exotools.netmap";
const AUTO_MS = 30_000;

type Here = { network: string; gatewayMac: string | null };

function loadMaps(): NetMap[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
    const texts = Array.isArray(list) ? list.map((m) => JSON.stringify(m)) : [localStorage.getItem(OLD_KEY) ?? ""];
    return texts.map(fromFile).filter((m) => m !== null);
  } catch {
    return [];
  }
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export function NetMapTool() {
  const [network, setNetwork] = useState("");
  const [first] = useState(loadMaps);
  const [map, setMap] = useState<NetMap | null>(first[0] ?? null);
  /** The network this device is on now. */
  const [here, setHere] = useState<Here | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  /** The map that was here before a new one took its place. */
  const [before, setBefore] = useState<NetMap | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [foreign, setForeign] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [auto, setAuto] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const job = useRef<Job | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const mapRef = useRef(map);
  mapRef.current = map;
  const maps = useRef(first);
  const hereRef = useRef(here);
  hereRef.current = here;
  const typedRef = useRef("");
  typedRef.current = network.trim();

  useEffect(() => {
    if (!map) return;
    maps.current = remember(maps.current, map);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(maps.current.map((m) => JSON.parse(toFile(m, new Date())))));
      localStorage.removeItem(OLD_KEY);
    } catch {
      /* storage unavailable or full: the map can still be saved as a file */
    }
  }, [map]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Hidden tools have no width: keep the last one.
    let shown = false;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth) setWidth(el.clientWidth);
      if (el.clientWidth && !shown) lookRef.current();
      shown = !!el.clientWidth;
    });
    ro.observe(el);
    const back = () => shown && !document.hidden && lookRef.current();
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      ro.disconnect();
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);

  const awake = running || auto;
  useEffect(() => {
    if (!awake) return;
    keepAwake(true);
    return () => keepAwake(false);
  }, [awake]);

  /** Show the map of the network this device is on, unless another range is asked for. */
  const look = async () => {
    const h = await api.lanNetwork().catch(() => null);
    if (!h || busy.current) return;
    setHere(h);
    const m = mapRef.current;
    if (fits(m, h.network, h.gatewayMac)) {
      if (typedRef.current === h.network) setNetwork("");
    } else if (!typedRef.current && m) {
      const own = findMap(maps.current, h.network, h.gatewayMac);
      setBefore(m);
      setMap(own);
      fresh();
    }
  };
  const lookRef = useRef(look);
  lookRef.current = look;

  /** Forget what the last scan said. */
  const fresh = () => {
    setLive({});
    setSel(null);
    setForeign(false);
    setError(null);
    setSaved(null);
    setChecked(false);
  };

  /** Scan `net` and put the answers over `on` (null: draw a new map). "auto": the current network and its own map. */
  const scan = async (net: string, on: NetMap | null | "auto", names = true) => {
    if (busy.current) return;
    busy.current = true;
    const current = mapRef.current;
    const auto = on === "auto";
    let base = auto ? null : on;
    if (auto) {
      const h = await api.lanNetwork().catch(() => null);
      if (h) {
        setHere(h);
        base = fits(current, h.network, h.gatewayMac) ? current : findMap(maps.current, h.network, h.gatewayMac);
      }
      if (base !== current) {
        names = true;
        fresh();
        if (current) setBefore(current);
        setMap(base);
      }
    }
    let real = net;
    let total = 0;
    let stopped = true;
    const hosts = new Map<string, LanHost>();
    setError(null);
    setForeign(false);
    setBlocked(false);
    setProgress(0);
    setRunning(true);
    if (names) setSel(null);
    const show = (finished: boolean) => {
      if (!hosts.size && !finished) return;
      const all = [...hosts.values()];
      const put = () => compare(base, all, { finished, names, network: real, now: Date.now() });
      let c = put();
      if (c.foreign && auto) {
        // The same addresses behind another router: that network has its own map.
        base = findMap(maps.current, real, all.find((h) => h.isGateway)?.mac);
        c = put();
      }
      setForeign(c.foreign);
      setLive(c.live);
      if (c.foreign || !c.map.devices.length) return;
      if (!base && current) setBefore(current);
      setMap(c.map);
    };
    const onEvent = (ev: LanEvent) => {
      if (ev.kind === "start") {
        real = ev.network;
        total = ev.total;
        if (auto && base && base.network !== real) base = findMap(maps.current, real);
      } else if (ev.kind === "host") {
        const { kind: _k, ...h } = ev;
        hosts.set(h.ip, h);
        show(false);
      } else if (ev.kind === "progress") setProgress(total ? ev.done / total : 0);
      else if (ev.kind === "done") {
        stopped = ev.done < total;
        setProgress(1);
        setBlocked(ev.blocked);
        // Without access to the local network silence means nothing.
        show(!stopped && !ev.blocked);
        setChecked(true);
      }
    };
    const j = api.lanScan({ network: net, timeoutMs: 1000, names, watch: false }, onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      busy.current = false;
      job.current = null;
      setRunning(false);
    }
  };
  const scanRef = useRef(scan);
  scanRef.current = scan;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const typed = network.trim();
    if (!typed) scan("", "auto");
    else scan(typed, map?.network === typed ? map : findMap(maps.current, typed));
  };

  // "Check every 30 s": only while the map is on the screen.
  useEffect(() => {
    if (!auto || running) return;
    const id = setInterval(() => {
      const m = mapRef.current;
      if (m && box.current?.offsetParent && !document.hidden) {
        if (typedRef.current) scanRef.current(m.network, m, false);
        else scanRef.current("", "auto", false);
      }
    }, AUTO_MS);
    return () => clearInterval(id);
  }, [auto, running]);

  const replace = (m: NetMap) => {
    setBefore(mapRef.current);
    setMap(m);
    fresh();
    // A map of another network keeps its range in the field: an empty field means the current network.
    const h = hereRef.current;
    setNetwork(h && fits(m, h.network, h.gatewayMac) ? "" : m.network);
  };

  // LAN scan → "Show as map".
  useEffect(() => {
    const take = () => {
      const s = mapBox.take();
      if (!s) return;
      const mac = s.hosts.find((h) => h.isGateway)?.mac;
      const now = mapRef.current;
      const m = fits(now, s.network, mac) ? now : findMap(maps.current, s.network, mac);
      const c = compare(m, s.hosts, { finished: s.finished, names: true, network: s.network, now: Date.now() });
      if (!m || m !== now) replace(c.map);
      else setMap(c.map);
      setForeign(c.foreign);
      setLive(c.live);
      setChecked(true);
    };
    take();
    window.addEventListener("exotools:map", take);
    return () => window.removeEventListener("exotools:map", take);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = async (f?: File) => {
    if (!f || busy.current) return;
    const text = f.size <= 8 * 1024 * 1024 ? await f.text() : "";
    const m = fromFile(mapInPage(text) ?? text);
    if (!m) return setError(t("{name} is not a map saved by ExoIPtools.", { name: f.name }));
    replace(m);
    // See at once who is there; a file with public addresses waits for the button.
    if (isLocalAddr(m.network)) scan(m.network, m);
  };

  /** The map as a web page: the drawing as it is on the screen, with the details of every device. */
  const page = (m: NetMap, now: Date) => {
    const svg = box.current?.querySelector(":scope > svg")?.cloneNode(true) as SVGSVGElement;
    svg.querySelectorAll(".sel").forEach((n) => n.classList.remove("sel"));
    const devices = m.devices.map((d) => {
      const l = live[d.id];
      const rows: [string, string | undefined][] = [
        [t("State"), l?.on ? t("online") : l?.on === false ? t("not answering") : undefined],
        ["IP", d.ip],
        ["MAC", d.mac],
        [t("OS"), d.os ? d.os.name + (d.os.sure ? "" : ` (${t("probably")})`) : t("unknown OS")],
        [t("Name"), d.hostname],
        [t("Model"), d.model],
        [t("Vendor"), d.vendor],
        [t("Note"), d.note],
      ];
      return { id: d.id, ip: d.ip, name: deviceName(d), rows: rows.filter((r): r is [string, string] => !!r[1]) };
    });
    return toPage(new XMLSerializer().serializeToString(svg), devices, toFile(m, now), {
      title: `${t("Network map")} ${m.network}`,
      asOf: t("State on {time}", { time: now.toLocaleString() }),
      hint: t("Click a device for its details."),
      close: t("Close"),
    });
  };

  const save = async (as: "json" | "html") => {
    if (!map) return;
    setError(null);
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    try {
      setSaved(await api.mapSave(`ExoIPtools-map-${map.network.replace("/", "-")}-${day}.${as}`, as === "html" ? page(map, now) : toFile(map, now)));
    } catch (err) {
      setError(errText(err));
    }
  };

  const edit = (id: string, patch: Partial<MapDevice> | null) => {
    setMap((m) => m && { ...m, devices: m.devices.flatMap((d) => (d.id !== id ? [d] : patch ? [{ ...d, ...patch }] : [])) });
    if (!patch) setSel(null);
  };

  const router = map?.devices.find((d) => d.isGateway);
  const around = useMemo(() => inOrder((map?.devices ?? []).filter((d) => d !== router)), [map, router]);
  const plan = useMemo(() => (width ? layout(around.length, width) : null), [around.length, width]);
  const states = Object.values(live);
  const count = (f: (l: Live) => unknown) => states.filter(f).length;
  const chosen = map?.devices.find((d) => d.id === sel);
  const spot = chosen && plan ? (chosen === router ? plan.center : plan.spots[around.indexOf(chosen)]) : undefined;

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={submit}>
        <Field label={t("Network")} grow hint={t("Leave empty for the network this device is on, the same as in LAN scan. Every network keeps its own map.")}>
          <ClearableInput value={network} onValue={setNetwork} placeholder={here ? t("auto ({network})", { network: here.network }) : t("auto — e.g. 192.168.1.0/24")} spellCheck={false} data-main />
        </Field>
        <div className="checks">
          <label title={t("Check who is online again and again while the map is open")}>
            <input type="checkbox" checked={auto} disabled={!map} onChange={(e) => setAuto(e.target.checked)} /> {t("Check every 30 s")}
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} label={map && (!network.trim() || network.trim() === map.network) ? t("Check") : t("Scan")} />
      </form>
      <ErrorBox error={error} />
      {blocked ? (
        <div className="error">
          {t("macOS is blocking ExoIPtools from the local network, so only the router and this computer show up.")}{" "}
          {t("Turn on ExoIPtools in System Settings → Privacy & Security → Local Network, then scan again (restart ExoIPtools if it does not help).")}
        </div>
      ) : null}
      {foreign ? (
        <div className="error">{t("The router here is a different one: this looks like another network with the same addresses. The map was not changed. Press New map to draw this network.")}</div>
      ) : null}

      <div className="stats">
        <Stat label={t("Devices")} value={map?.devices.length || "—"} />
        <Stat label={t("Online")} value={states.length ? count((l) => l.on) : "—"} tone={count((l) => l.on) ? "good" : ""} />
        <Stat label={t("Not answering")} value={checked && !foreign ? count((l) => l.on === false) : "—"} tone={count((l) => l.on === false) ? "bad" : ""} />
        <Stat label={t("New devices")} value={checked && !foreign ? count((l) => l.fresh) : "—"} tone={count((l) => l.fresh) ? "good" : ""} />
      </div>
      {running ? (
        <div className="progress">
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}

      <div className="statusline">
        {saved ? (
          <span className="map-saved">
            {MOBILE && !ANDROID ? t("Saved. Find it in the Files app → On My iPhone → ExoIPtools.") : t("Saved: {path}", { path: saved })}{" "}
            {saved.endsWith(".html") ? (
              <button type="button" className="btn ghost small" onClick={() => api.mapReveal(saved, true).catch((e) => setError(errText(e)))}>
                {t("Open in browser")}
              </button>
            ) : null}{" "}
            {MOBILE ? null : (
              <button type="button" className="btn ghost small" onClick={() => api.mapReveal(saved, false).catch((e) => setError(errText(e)))}>
                {t("Show in folder")}
              </button>
            )}
          </span>
        ) : (
          <span className="muted">{map ? t("Click a device for its details and quick actions.") : t("Draws the devices of your network around the router.")}</span>
        )}
        <span className="spacer" />
        {before ? (
          <button
            type="button"
            className="btn ghost small"
            disabled={running}
            onClick={() => {
              replace(before);
              setBefore(map);
            }}
          >
            {t("Previous map")}
          </button>
        ) : null}
        {map ? (
          <button type="button" className="btn ghost small" disabled={running} onClick={() => (setNetwork(""), scan("", null))} title={t("Scan the network this device is on and draw it from scratch")}>
            {t("New map")}
          </button>
        ) : null}
        <input
          ref={picker}
          type="file"
          // iPhone: go straight to the files. Without this it also offers the camera, which the app may not use.
          // Elsewhere no filter: some Android file apps grey out .json.
          accept={MOBILE && !ANDROID ? ".json,application/json" : undefined}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            open(f);
          }}
        />
        <button type="button" className="btn ghost small" disabled={running} onClick={() => picker.current?.click()}>
          {t("Open file")}
        </button>
        {map ? (
          <button type="button" className="btn ghost small" disabled={running} onClick={() => save("json")} title={t("The file holds the names, addresses and MACs of your devices: share it only with people you trust")}>
            {t("Save file")}
          </button>
        ) : null}
        {map && !MOBILE ? (
          <button type="button" className="btn ghost small" disabled={running} onClick={() => save("html")} title={t("One file that opens in any browser, also without ExoIPtools. Devices can be clicked there too.")}>
            {t("Save as web page")}
          </button>
        ) : null}
      </div>

      <div className="card netmap" ref={box} onClick={() => setSel(null)}>
        {map && plan ? (
          <>
            <svg width={plan.width} height={plan.height} role="group" aria-label={t("Network map")}>
              <g className="rays" transform="translate(0 -14)">
                <line x1={plan.internet.x} y1={plan.internet.y} x2={plan.center.x} y2={plan.center.y} />
                {around.map((d, i) => (
                  <line key={d.id} className={stateClass(live[d.id])} x1={plan.center.x} y1={plan.center.y} x2={plan.spots[i].x} y2={plan.spots[i].y} />
                ))}
              </g>
              <g className="node net" transform={`translate(${plan.internet.x} ${plan.internet.y - 14})`}>
                <circle r="22" />
                <path d="M-11 0h22M0-11c7 6 7 16 0 22M0-11c-7 6-7 16 0 22M0-11a11 11 0 1 0 .01 0" />
                <text y="38">{t("Internet")}</text>
              </g>
              {router ? (
                <Node d={router} at={plan.center} live={live[router.id]} big selected={sel === router.id} onPick={setSel} max={17} />
              ) : (
                <g className="node net" transform={`translate(${plan.center.x} ${plan.center.y - 14})`}>
                  <circle r="26" />
                  <g transform="translate(-12 -12)">
                    <LogoPicture logo="router" />
                  </g>
                  <text y="42">{t("Network")}</text>
                </g>
              )}
              {around.map((d, i) => (
                <Node key={d.id} d={d} at={plan.spots[i]} live={live[d.id]} selected={sel === d.id} onPick={setSel} max={plan.width < 500 ? 14 : 17} />
              ))}
            </svg>
            {chosen && spot ? (
              <Details
                key={chosen.id}
                d={chosen}
                live={live[chosen.id]}
                locked={running}
                style={{ left: Math.max(8, Math.min(spot.x - 150, plan.width - 308)), top: spot.y + 44 }}
                onEdit={(p) => edit(chosen.id, p)}
                onClose={() => setSel(null)}
              />
            ) : null}
          </>
        ) : (
          <div className="empty">{running ? t("Scanning… devices appear here as they answer.") : t("Press Scan to draw your network, or open a saved map.")}</div>
        )}
      </div>
    </div>
  );
}

const stateClass = (l?: Live) => (l?.on === false ? "off" : l?.on ? "on" : "");

function Node({ d, at, live, big, selected, onPick, max }: { d: MapDevice; at: { x: number; y: number }; live?: Live; big?: boolean; selected: boolean; onPick: (id: string) => void; max: number }) {
  const r = big ? 26 : 22;
  const name = deviceName(d);
  const state = live?.on === false ? t("not answering") : live?.on ? t("online") : "";
  const pick = (e: { stopPropagation(): void }) => {
    e.stopPropagation();
    onPick(d.id);
  };
  return (
    <g
      data-id={d.id}
      className={["node", stateClass(live), live?.fresh ? "fresh" : "", live?.self ? "self" : "", selected ? "sel" : "", d.os ? "" : "unknown"].join(" ")}
      transform={`translate(${at.x} ${at.y - 14})`}
      role="button"
      tabIndex={0}
      aria-label={[name, d.ip, d.os?.name ?? t("unknown OS"), state].filter(Boolean).join(", ")}
      onClick={pick}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick(e);
        }
      }}
    >
      <title>{`${name} · ${d.ip} · ${d.os?.name ?? t("unknown OS")}`}</title>
      <circle r={r} />
      <g className="pic" transform="translate(-12 -12)">
        <LogoPicture logo={d.os?.logo} />
      </g>
      {live?.on != null ? <circle className="dot" cx={r * 0.72} cy={-r * 0.72} r="5" /> : null}
      {live?.fresh ? (
        <text className="tag" x={-r} y={-r + 4}>
          {t("NEW")}
        </text>
      ) : null}
      <text y={r + 15}>{cut(name, max)}</text>
      {name !== d.ip ? (
        <text className="ip" y={r + 29}>
          {d.ip}
        </text>
      ) : null}
    </g>
  );
}

function Details({ d, live, locked, style, onEdit, onClose }: { d: MapDevice; live?: Live; locked: boolean; style: React.CSSProperties; onEdit: (p: Partial<MapDevice> | null) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const line = (name: string, value?: string | null) =>
    value ? (
      <>
        <dt>{name}</dt>
        <dd>
          <Copyable value={value} />
        </dd>
      </>
    ) : null;
  return (
    <div className="map-details" ref={ref} style={style} role="dialog" aria-label={deviceName(d)} onClick={(e) => e.stopPropagation()}>
      <div className="map-head">
        <OsLogo logo={d.os?.logo} />
        <b>{deviceName(d)}</b>
        <button type="button" className="map-x" onClick={onClose} aria-label={t("Close")}>
          ×
        </button>
      </div>
      <div className="muted small-text">
        {live?.on ? <span className="good">{t("online")}</span> : live?.on === false ? <span className="bad">{t("not answering")}</span> : t("not checked yet")}
        {live?.on && live.rttMs && !live.self ? ` · ${live.rttMs.toFixed(1)} ms` : ""}
        {live?.self ? ` · ${MOBILE ? t("this device") : t("this computer")}` : ""}
        {d.isGateway ? ` · ${t("router")}` : ""}
        {!live?.on && d.lastSeen ? ` · ${t("last seen {time}", { time: new Date(d.lastSeen).toLocaleString() })}` : ""}
        {live?.wasIp ? ` · ${t("was {ip}", { ip: live.wasIp })}` : ""}
      </div>
      <RowActions ip={d.ip} />
      <dl>
        {line("IP", d.ip)}
        {line("MAC", d.mac)}
        <dt>{t("OS")}</dt>
        <dd title={d.os?.why}>
          {d.os ? d.os.name : t("unknown OS")}
          {d.os && !d.os.sure ? <span className="muted"> {t("probably")}</span> : null}
        </dd>
        {line(t("Name"), d.hostname)}
        {line(t("Model"), d.model)}
        {line(t("Vendor"), d.vendor)}
      </dl>
      <input value={d.label ?? ""} disabled={locked} maxLength={60} placeholder={t("Your name for it")} onChange={(e) => onEdit({ label: e.target.value || undefined })} onKeyDown={(e) => e.key === "Enter" && onClose()} />
      <textarea value={d.note ?? ""} disabled={locked} maxLength={500} rows={2} placeholder={t("Note: where it stands, who uses it…")} onChange={(e) => onEdit({ note: e.target.value || undefined })} />
      <button type="button" className="btn ghost small" disabled={locked} onClick={() => onEdit(null)}>
        {t("Remove from the map")}
      </button>
    </div>
  );
}
