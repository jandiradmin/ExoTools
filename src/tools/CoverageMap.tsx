import { PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, keepAwake, MOBILE } from "../lib/api";
import { emptyPlan, estimate, fromFile, GOOD, Plan, Point, REACH, Room, signalHue, summary, toFile } from "../lib/coverage";
import { t } from "../lib/i18n";
import { ErrorBox, Stat } from "../lib/ui";
import { bandName, signalTone } from "../lib/wifi";

const STORE = "exotools.coverage";
/** A point is the mean of this many readings. */
const READS = 6;
const READ_GAP = 700;
/** Drawn rooms stick to this grid. */
const GRID = 40;

const load = (): Plan => {
  try {
    return fromFile(localStorage.getItem(STORE) ?? "") ?? emptyPlan();
  } catch {
    return emptyPlan();
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Shrink a photo of the plan so that it fits into the saved file. */
async function readImage(file: File): Promise<{ image: string; ratio: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1500 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return { image: c.toDataURL("image/jpeg", 0.75), ratio: c.height / c.width };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function CoverageMap() {
  const [plan, setPlan] = useState(load);
  const [round, setRound] = useState(() => Math.max(0, load().rounds.length - 1));
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Room | null>(null);
  const [busy, setBusy] = useState<{ x: number; y: number; done: number } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** "New map" was pressed once: the second press deletes. */
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const heat = useRef<HTMLCanvasElement>(null);
  const picture = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const run = useRef(0);

  const current = plan.rounds[Math.min(round, plan.rounds.length - 1)];
  const points = current.points;
  const sum = useMemo(() => summary(points, plan.ratio), [points, plan.ratio]);
  const chosen = sel != null ? points[sel] : undefined;
  const blank = !plan.image && !plan.rooms.length;

  useEffect(() => {
    try {
      localStorage.setItem(STORE, toFile(plan));
    } catch {
      /* storage unavailable or full: the map can still be saved as a file */
    }
  }, [plan]);
  useEffect(
    () => () => {
      run.current++;
      keepAwake(false);
    },
    [],
  );

  // The colours: a small picture, stretched smoothly over the plan.
  useEffect(() => {
    const c = heat.current;
    if (!c) return;
    c.width = 120;
    c.height = Math.max(1, Math.round(120 * plan.ratio));
    const g = c.getContext("2d")!;
    for (let i = 0; i < c.width; i++)
      for (let j = 0; j < c.height; j++) {
        const e = estimate(points, (i + 0.5) / c.width, (j + 0.5) / c.height, plan.ratio);
        if (!e || e.near >= REACH) continue;
        const fade = Math.min(1, (REACH - e.near) / (REACH * 0.5));
        g.fillStyle = `hsl(${signalHue(e.rssi)} 85% 48% / ${0.55 * fade})`;
        g.fillRect(i, j, 1, 1);
      }
  }, [points, plan.ratio]);

  const setPoints = (next: (p: Point[]) => Point[], at = round) =>
    setPlan((p) => ({ ...p, rounds: p.rounds.map((r, i) => (i === Math.min(at, p.rounds.length - 1) ? { ...r, points: next(r.points) } : r)) }));

  const measure = async (x: number, y: number, replace: number | null) => {
    if (busy) return;
    const id = ++run.current;
    setError(null);
    setSel(null);
    setBusy({ x, y, done: 0 });
    keepAwake(true);
    try {
      const reads = [];
      for (let i = 0; i < READS; i++) {
        if (i) await pause(READ_GAP);
        const c = await api.wifiNow();
        if (run.current !== id) return;
        if (!c) throw "Connect to your Wi-Fi first: the map measures the network you are on.";
        // Switched to another access point on the way: count from here on.
        if (reads.length && (c.bssid !== reads[0].bssid || c.channel !== reads[0].channel)) reads.length = 0;
        reads.push(c);
        setBusy({ x, y, done: i + 1 });
      }
      const last = reads[reads.length - 1];
      const point: Point = {
        x,
        y,
        rssi: Math.round(reads.reduce((s, c) => s + c.rssi, 0) / reads.length),
        band: last.band,
        channel: last.channel,
        ssid: last.ssid,
        bssid: last.bssid,
        at: Date.now(),
      };
      setPoints((list) => (replace == null ? [...list, point] : list.map((p, i) => (i === replace ? point : p))));
      setSel(replace ?? points.length);
    } catch (e) {
      if (run.current === id) setError(t(errText(e)));
    } finally {
      if (run.current === id) {
        setBusy(null);
        keepAwake(false);
      }
    }
  };
  const stop = () => {
    run.current++;
    setBusy(null);
    keepAwake(false);
  };

  const rows = Math.max(1, Math.round(GRID * plan.ratio));
  const place = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    const k = (v: number) => Math.min(1, Math.max(0, v));
    return [k((e.clientX - r.left) / r.width), k((e.clientY - r.top) / r.height)] as const;
  };
  const snap = (x: number, y: number) => {
    return [Math.round(x * GRID) / GRID, Math.round(y * rows) / rows] as const;
  };
  const start = useRef<readonly [number, number] | null>(null);
  const down = (e: PointerEvent) => {
    if (!drawing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = snap(...place(e));
  };
  const move = (e: PointerEvent) => {
    if (!drawing || !start.current) return;
    const [a, b] = start.current;
    const [x, y] = snap(...place(e));
    setDraft([Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)]);
  };
  const up = () => {
    if (draft && draft[2] > 0 && draft[3] > 0) setPlan((p) => ({ ...p, rooms: [...p.rooms, draft] }));
    start.current = null;
    setDraft(null);
  };
  const click = (e: PointerEvent) => {
    if (drawing || busy || blank) return;
    const [x, y] = place(e);
    // A tap on a point opens it.
    const r = box.current!.getBoundingClientRect();
    const hit = points.findIndex((p) => Math.hypot((p.x - x) * r.width, (p.y - y) * r.height) < 16);
    if (hit >= 0) return setSel(hit === sel ? null : hit);
    void measure(x, y, null);
  };

  const openPicture = async (f?: File) => {
    if (!f) return;
    setError(null);
    try {
      const { image, ratio } = await readImage(f);
      setPlan((p) => ({ ...p, image, ratio, rooms: [] }));
      setDrawing(false);
    } catch {
      setError(t("{name} is not a picture this app can read. Use JPG or PNG.", { name: f.name }));
    }
  };
  const openFile = async (f?: File) => {
    if (!f) return;
    const p = f.size <= 8 * 1024 * 1024 ? fromFile(await f.text()) : null;
    if (!p) return setError(t("{name} is not a coverage map saved by ExoIPtools.", { name: f.name }));
    setError(null);
    setPlan(p);
    setRound(p.rounds.length - 1);
    setSel(null);
  };
  const save = async () => {
    setError(null);
    try {
      setSaved(await api.mapSave(`ExoIPtools-coverage-${new Date().toLocaleDateString("sv")}.json`, toFile(plan)));
    } catch (e) {
      setError(errText(e));
    }
  };

  const [size, setSize] = useState(700);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => e.contentRect.width && setSize(e.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const high = size * plan.ratio;
  const rooms = draft ? [...plan.rooms, draft] : plan.rooms;

  return (
    <>
      <div className="toolbar">
        <button type="button" className="btn small" disabled={!!busy} onClick={() => picture.current?.click()}>
          {t("Load a plan")}
        </button>
        <button type="button" className={"btn small" + (drawing ? " primary" : "")} disabled={!!busy} onClick={() => setDrawing(!drawing)}>
          {drawing ? t("Done drawing") : t("Draw rooms")}
        </button>
        {drawing && plan.rooms.length ? (
          <button type="button" className="btn ghost small" onClick={() => setPlan((p) => ({ ...p, rooms: p.rooms.slice(0, -1) }))}>
            {t("Undo")}
          </button>
        ) : null}
        <span className="spacer" />
        <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => file.current?.click()}>
          {t("Open file")}
        </button>
        {blank && !points.length ? null : (
          <>
            <button type="button" className="btn ghost small" disabled={!!busy} onClick={save}>
              {t("Save file")}
            </button>
            <button
              type="button"
              className={"btn small " + (asking ? "stop" : "ghost")}
              disabled={!!busy}
              onBlur={() => setAsking(false)}
              onClick={() => {
                if (!asking) return setAsking(true);
                setAsking(false);
                setPlan(emptyPlan());
                setRound(0);
                setSel(null);
                setSaved(null);
              }}
            >
              {asking ? t("Delete the plan and all measurements?") : t("New map")}
            </button>
          </>
        )}
        <input ref={picture} type="file" accept="image/*" hidden onChange={(e) => (openPicture(e.target.files?.[0]), (e.target.value = ""))} />
        <input ref={file} type="file" hidden onChange={(e) => (openFile(e.target.files?.[0]), (e.target.value = ""))} />
      </div>
      <ErrorBox error={error} />
      {saved ? (
        <div className="muted">
          {t("Saved: {path}", { path: saved })}{" "}
          {MOBILE ? null : (
            <button type="button" className="btn ghost small" onClick={() => api.mapReveal(saved, false).catch((e) => setError(errText(e)))}>
              {t("Show in folder")}
            </button>
          )}
        </div>
      ) : null}

      <div className="card">
        <div className="card-title cov-title">
          <span className={busy ? "warn" : ""}>
            {busy
              ? t("Measuring, stand still… {n} of {all}", { n: busy.done, all: READS })
              : drawing
                ? t("Drag on the field to draw a room.")
                : blank
                  ? t("Load a picture of your floor plan, or draw the rooms.")
                  : t("Stand somewhere and tap that place on the plan.")}
          </span>
          {busy ? (
            <button type="button" className="btn small stop" onClick={stop}>
              {t("Stop")}
            </button>
          ) : null}
        </div>
        <div
          ref={box}
          className={"cov-plan" + (drawing ? " drawing" : "") + (blank && !drawing ? " blank" : "")}
          style={{ aspectRatio: `1 / ${plan.ratio}`, backgroundSize: `${100 / GRID}% ${100 / rows}%` }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onClick={(e) => click(e as unknown as PointerEvent)}
        >
          {plan.image ? <img src={plan.image} alt="" draggable={false} /> : null}
          <canvas ref={heat} />
          <svg width={size} height={high} role="img" aria-label={t("Coverage map")}>
            {rooms.map(([x, y, w, h], i) => (
              <rect key={i} className="cov-room" x={x * size} y={y * high} width={w * size} height={h * high} />
            ))}
            {points.map((p, i) => (
              <g key={i} className={"cov-point" + (sel === i ? " active" : "")} transform={`translate(${p.x * size} ${p.y * high})`}>
                <circle r={sel === i ? 15 : 13} style={{ fill: `hsl(${signalHue(p.rssi)} 75% 36%)` }} />
                <text textAnchor="middle" y="4">
                  {-p.rssi}
                </text>
              </g>
            ))}
            {busy ? (
              <g transform={`translate(${busy.x * size} ${busy.y * high})`}>
                <circle className="cov-busy" r="15" pathLength={READS} strokeDasharray={`${busy.done} ${READS}`} />
              </g>
            ) : null}
          </svg>
        </div>
        <div className="cov-legend muted">
          <span>−85</span>
          <i style={{ background: `linear-gradient(90deg, ${[-85, -75, -67, -60, -45].map((v) => `hsl(${signalHue(v)} 85% 48%)`).join(",")})` }} />
          <span>−45 dBm</span>
          <span className="cov-note">{t("The numbers are dBm without the minus: smaller is better. Between the points the colour is an estimate.")}</span>
        </div>
      </div>

      {chosen ? (
        <div className="toolbar cov-chosen">
          <span className={"b " + signalTone(chosen.rssi)}>{chosen.rssi} dBm</span>
          <span className="muted">
            {[chosen.ssid, `${bandName(chosen.band as 2 | 5 | 6)} GHz`, `${t("Channel")} ${chosen.channel}`, new Date(chosen.at).toLocaleString()].filter(Boolean).join(" · ")}
          </span>
          <span className="spacer" />
          <button type="button" className="btn ghost small" disabled={!!busy} onClick={() => measure(chosen.x, chosen.y, sel)}>
            {t("Measure again")}
          </button>
          <button
            type="button"
            className="btn ghost small"
            disabled={!!busy}
            onClick={() => {
              setPoints((l) => l.filter((_, i) => i !== sel));
              setSel(null);
            }}
          >
            {t("Delete")}
          </button>
        </div>
      ) : null}

      {sum ? (
        <div className="stats">
          <Stat label={t("Points")} value={sum.count} />
          <Stat label={t("Good coverage")} value={sum.good} unit="%" tone={sum.good >= 80 ? "good" : sum.good >= 50 ? "warn" : "bad"} />
          <Stat label={t("Average")} value={sum.mean} unit="dBm" tone={signalTone(sum.mean)} />
          <Stat label={t("Weakest place")} value={sum.weakest.rssi} unit="dBm" tone={signalTone(sum.weakest.rssi)} />
        </div>
      ) : null}
      {sum && sum.bands.length > 1 ? (
        <div className="muted">{t("The device moved between 2.4, 5 and 6 GHz while you walked. For a fair picture of one band, connect to a network that has only that band.")}</div>
      ) : null}

      {points.length || plan.rounds.length > 1 ? (
        <div className="card">
          <div className="card-title">
            {t("Before and after")}
            <button
              type="button"
              className="btn ghost small"
              disabled={!!busy || !points.length}
              onClick={() => {
                setPlan((p) => ({ ...p, rounds: [...p.rounds, { name: String(p.rounds.length + 1), points: [] }] }));
                setRound(plan.rounds.length);
                setSel(null);
              }}
            >
              {t("New round")}
            </button>
          </div>
          <div className="cov-rounds">
            {plan.rounds.map((r, i) => {
              const s = summary(r.points, plan.ratio);
              return (
                <button key={i} type="button" className={"tab" + (r === current ? " active" : "")} disabled={!!busy} onClick={() => (setRound(i), setSel(null))}>
                  {t("Round {n}", { n: r.name })} · {s ? `${s.good}% · ${s.mean} dBm` : t("empty")}
                </button>
              );
            })}
          </div>
          <div className="muted wifi-note">{t("Move the router, start a new round and walk through the same places. {limit} dBm and better counts as good.", { limit: GOOD })}</div>
        </div>
      ) : null}
    </>
  );
}
