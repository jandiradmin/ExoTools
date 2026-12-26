import { PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, keepAwake, MOBILE } from "../lib/api";
import { advice, change, colour, compare, emptyPlan, fromFile, GOOD, nextName, NOTABLE, Plan, Point, Room, Round, signalHue, summary, toFile, toVisit } from "../lib/coverage";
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

/** The colours as a small picture, to be stretched smoothly over the plan. */
function paint(c: HTMLCanvasElement, points: Point[], before: Point[] | null, ratio: number) {
  c.width = 120;
  c.height = Math.max(1, Math.round(120 * ratio));
  const g = c.getContext("2d")!;
  for (let i = 0; i < c.width; i++)
    for (let j = 0; j < c.height; j++) {
      const f = colour(points, before, (i + 0.5) / c.width, (j + 0.5) / c.height, ratio);
      if (!f) continue;
      g.fillStyle = f;
      g.fillRect(i, j, 1, 1);
    }
}

const roundName = (r: Round) => (/^\d+$/.test(r.name) ? t("Round {n}", { n: r.name }) : r.name);
const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n);
/** What stands in a point's circle, and its colour. */
function label(p: Point, before: Point[] | null, ratio: number): [string, string] {
  if (!before) return [String(-p.rssi), `hsl(${signalHue(p.rssi)} 75% 36%)`];
  const c = change(before, [p], p.x, p.y, ratio);
  if (!c) return ["?", "#6b7684"];
  const db = Math.round(c.db);
  return [signed(db), Math.abs(db) < NOTABLE ? "#6b7684" : `hsl(${db > 0 ? 140 : 0} 75% 36%)`];
}
/** A small house-like router: box and two aerials, around 0,0. */
const ROUTER = "M-10 0h20v8h-20zM-6 0v-9M6 0v-9";

/** The whole map as a PNG in base64. */
async function picture64(plan: Plan, round: Round, before: Point[] | null, title: string, note: string): Promise<string> {
  const [w, top, foot] = [1600, 90, 60];
  const h = Math.round(w * plan.ratio);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = top + h + foot;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#17202b";
  g.font = "bold 38px system-ui, sans-serif";
  g.fillText(title, 24, 58, w - 48);
  g.font = "26px system-ui, sans-serif";
  g.fillStyle = "#6b7684";
  g.fillText(note, 24, top + h + 40, w - 48);
  g.translate(0, top);
  if (plan.image) {
    const img = new Image();
    img.src = plan.image;
    await img.decode();
    g.drawImage(img, 0, 0, w, h);
  }
  const heat = document.createElement("canvas");
  paint(heat, round.points, before, plan.ratio);
  g.imageSmoothingQuality = "high";
  g.drawImage(heat, 0, 0, w, h);
  g.strokeStyle = "#17202b";
  g.lineWidth = 4;
  for (const [x, y, a, b] of plan.rooms) g.strokeRect(x * w, y * h, a * w, b * h);
  g.textAlign = "center";
  g.font = "bold 20px system-ui, sans-serif";
  for (const p of round.points) {
    const [text, fill] = label(p, before, plan.ratio);
    g.beginPath();
    g.arc(p.x * w, p.y * h, 24, 0, 7);
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = "#fff";
    g.lineWidth = 3;
    g.stroke();
    g.fillStyle = "#fff";
    g.fillText(text, p.x * w, p.y * h + 7);
  }
  if (round.router) {
    g.translate(round.router[0] * w, round.router[1] * h);
    g.scale(2, 2);
    const icon = new Path2D(ROUTER);
    g.lineJoin = "round";
    g.strokeStyle = "#fff";
    g.lineWidth = 6;
    g.stroke(icon);
    g.strokeStyle = g.fillStyle = "#0f6fd8";
    g.lineWidth = 2.5;
    g.fill(icon);
    g.stroke(icon);
  }
  return c.toDataURL("image/png").split(",")[1];
}

export function CoverageMap() {
  const [plan, setPlan] = useState(load);
  const [round, setRound] = useState(() => Math.max(0, load().rounds.length - 1));
  const [drawing, setDrawing] = useState(false);
  /** The next tap on the plan places the router. */
  const [placing, setPlacing] = useState(false);
  /** Index of the round the current one is compared with. */
  const [base, setBase] = useState<number | null>(null);
  const [draft, setDraft] = useState<Room | null>(null);
  const [busy, setBusy] = useState<{ x: number; y: number; done: number } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** "New map" was pressed once: the second press deletes. */
  const [asking, setAsking] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const heat = useRef<HTMLCanvasElement>(null);
  const picture = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const run = useRef(0);

  const current = plan.rounds[Math.min(round, plan.rounds.length - 1)];
  const points = current.points;
  const before = base != null && plan.rounds[base] && plan.rounds[base] !== current ? plan.rounds[base].points : null;
  const diff = useMemo(() => (before ? compare(before, points, plan.ratio) : null), [before, points, plan.ratio]);
  const sum = useMemo(() => summary(points, plan.ratio), [points, plan.ratio]);
  const hints = useMemo(() => advice(current, plan.ratio), [current, plan.ratio]);
  // The places of the round before, to walk through the same ones.
  const at = plan.rounds.indexOf(current);
  const ghosts = useMemo(() => (at > 0 && !before ? toVisit(plan.rounds[at - 1].points, points, plan.ratio) : []), [plan.rounds, at, before, points, plan.ratio]);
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

  useEffect(() => {
    if (heat.current) paint(heat.current, points, before, plan.ratio);
  }, [points, before, plan.ratio]);

  const setCurrent = (next: (r: Round) => Round) =>
    setPlan((p) => ({ ...p, rounds: p.rounds.map((r, i) => (i === Math.min(round, p.rounds.length - 1) ? next(r) : r)) }));
  const setPoints = (next: (p: Point[]) => Point[]) => setCurrent((r) => ({ ...r, points: next(r.points) }));
  const show = (i: number) => {
    setRound(i);
    setSel(null);
    if (base === i) setBase(null);
  };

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
  /** A point under the finger; `to` once it is really being dragged. */
  const grab = useRef<{ i: number; from: [number, number] } | null>(null);
  const [drag, setDrag] = useState<{ i: number; to: readonly [number, number] } | null>(null);
  // While a finger holds a point the page must not scroll: Android would take the touch away
  // (touch-action has no effect on shapes inside a picture there).
  useEffect(() => {
    const el = box.current!;
    const hold = (e: TouchEvent) => {
      if (grab.current && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, []);
  /** The click that follows a drag is not a tap. */
  const dragged = useRef(false);
  const pointAt = (x: number, y: number, list: Point[]) => {
    const r = box.current!.getBoundingClientRect();
    return list.findIndex((p) => Math.hypot((p.x - x) * r.width, (p.y - y) * r.height) < 16);
  };
  const down = (e: PointerEvent) => {
    dragged.current = false;
    if (!drawing) {
      if (busy || before || placing) return;
      const i = pointAt(...place(e), points);
      if (i < 0) return;
      grab.current = { i, from: [e.clientX, e.clientY] };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = snap(...place(e));
  };
  const move = (e: PointerEvent) => {
    const g = grab.current;
    if (g && (drag || Math.hypot(e.clientX - g.from[0], e.clientY - g.from[1]) > 6)) return setDrag({ i: g.i, to: place(e) });
    if (!drawing || !start.current) return;
    const [a, b] = start.current;
    const [x, y] = snap(...place(e));
    setDraft([Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)]);
  };
  const cancel = () => {
    grab.current = null;
    start.current = null;
    setDrag(null);
    setDraft(null);
  };
  const up = () => {
    if (drag) {
      const { i, to } = drag;
      setPoints((l) => l.map((p, n) => (n === i ? { ...p, x: to[0], y: to[1] } : p)));
      dragged.current = true;
    }
    grab.current = null;
    setDrag(null);
    if (draft && draft[2] > 0 && draft[3] > 0) setPlan((p) => ({ ...p, rooms: [...p.rooms, draft] }));
    start.current = null;
    setDraft(null);
  };
  const click = (e: PointerEvent) => {
    if (drawing || busy || blank || dragged.current) return;
    const [x, y] = place(e);
    if (placing) {
      setPlacing(false);
      return setCurrent((r) => ({ ...r, router: [x, y] }));
    }
    // A tap on a point opens it.
    const hit = pointAt(x, y, points);
    if (hit >= 0) return setSel(hit === sel ? null : hit);
    // While comparing, a tap would measure without the signal in sight.
    if (before) return;
    const again = ghosts[pointAt(x, y, ghosts)];
    void measure(again?.x ?? x, again?.y ?? y, null);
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
    setBase(null);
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

  const savePicture = async () => {
    setError(null);
    try {
      const names = before ? `${roundName(plan.rounds[base!])} → ${roundName(current)}` : roundName(current);
      const note = before
        ? diff
          ? t("Better: {better}% of the area, worse: {worse}%, on average {mean} dB", { better: diff.better, worse: diff.worse, mean: signed(diff.mean) })
          : ""
        : sum
          ? `${t("Good coverage")}: ${sum.good}% · ${t("Average")}: ${sum.mean} dBm · ${t("Weakest place")}: ${sum.weakest.rssi} dBm`
          : "";
      const data = await picture64(plan, current, before, `${t("Coverage map")} · ${names}`, note);
      setSaved(await api.mapSavePicture(`ExoIPtools-coverage-${new Date().toLocaleDateString("sv")}.png`, data));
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
        <button type="button" className={"btn small" + (drawing ? " primary" : "")} disabled={!!busy} onClick={() => (setDrawing(!drawing), setPlacing(false))}>
          {drawing ? t("Done drawing") : t("Draw rooms")}
        </button>
        {blank || drawing ? null : (
          <button type="button" className={"btn small" + (placing ? " primary" : "")} disabled={!!busy} onClick={() => setPlacing(!placing)}>
            {t("Place the router")}
          </button>
        )}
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
            <button type="button" className="btn ghost small" disabled={!!busy || !points.length} onClick={savePicture}>
              {t("Save picture")}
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
                setBase(null);
                setPlacing(false);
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
                : placing
                  ? t("Tap the place where the router stands.")
                  : before
                    ? t("Green: the signal got stronger, red: weaker. The numbers are dB.")
                    : blank
                  ? t("Load a picture of your floor plan, or draw the rooms.")
                  : ghosts.length
                    ? t("Go to the dashed circles and tap them: the same places as in the last round. Left: {n}", { n: ghosts.length })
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
          style={{ aspectRatio: `1 / ${plan.ratio}`, maxWidth: `min(1000px, ${Math.round(70 / plan.ratio)}vh)`, backgroundSize: `${100 / GRID}% ${100 / rows}%` }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
          onClick={(e) => click(e as unknown as PointerEvent)}
        >
          {plan.image ? <img src={plan.image} alt="" draggable={false} /> : null}
          <canvas ref={heat} />
          <svg width={size} height={high} role="img" aria-label={t("Coverage map")}>
            {rooms.map(([x, y, w, h], i) => (
              <rect key={i} className="cov-room" x={x * size} y={y * high} width={w * size} height={h * high} />
            ))}
            {ghosts.map((p, i) => (
              <circle key={"g" + i} className="cov-ghost" cx={p.x * size} cy={p.y * high} r="12" />
            ))}
            {points.map((p, i) => {
              const [text, fill] = label(p, before, plan.ratio);
              const [x, y] = drag?.i === i ? drag.to : [p.x, p.y];
              return (
                <g key={i} className={"cov-point" + (sel === i ? " active" : "")} transform={`translate(${x * size} ${y * high})`}>
                  <circle r={sel === i ? 15 : 13} style={{ fill }} />
                  <text textAnchor="middle" y="4">
                    {text}
                  </text>
                </g>
              );
            })}
            {current.router ? (
              <g className="cov-router" transform={`translate(${current.router[0] * size} ${current.router[1] * high})`}>
                <path className="edge" d={ROUTER} />
                <path d={ROUTER} />
              </g>
            ) : null}
            {busy ? (
              <g transform={`translate(${busy.x * size} ${busy.y * high})`}>
                <circle className="cov-busy" r="15" pathLength={READS} strokeDasharray={`${busy.done} ${READS}`} />
              </g>
            ) : null}
          </svg>
        </div>
        <div className="cov-legend muted" hidden={!!before}>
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

      {before ? (
        diff ? (
          <div className="stats">
            <Stat label={t("Better")} value={diff.better} unit="%" tone={diff.better > diff.worse ? "good" : undefined} />
            <Stat label={t("Worse")} value={diff.worse} unit="%" tone={diff.worse > diff.better ? "bad" : undefined} />
            <Stat label={t("Change on average")} value={signed(diff.mean)} unit="dB" tone={diff.mean >= NOTABLE ? "good" : diff.mean <= -NOTABLE ? "bad" : undefined} />
          </div>
        ) : (
          <div className="muted">{t("The two rounds have no places in common. Measure at the same places in both.")}</div>
        )
      ) : sum ? (
        <div className="stats">
          <Stat label={t("Points")} value={sum.count} />
          <Stat label={t("Good coverage")} value={sum.good} unit="%" tone={sum.good >= 80 ? "good" : sum.good >= 50 ? "warn" : "bad"} />
          <Stat label={t("Average")} value={sum.mean} unit="dBm" tone={signalTone(sum.mean)} />
          <Stat label={t("Weakest place")} value={sum.weakest.rssi} unit="dBm" tone={signalTone(sum.weakest.rssi)} />
        </div>
      ) : null}
      {!before && sum && sum.bands.length > 1 ? (
        <div className="muted">{t("The device moved between 2.4, 5 and 6 GHz while you walked. For a fair picture of one band, connect to a network that has only that band.")}</div>
      ) : null}

      {!before && hints.length ? (
        <div className="card">
          <div className="card-title">{t("What to improve")}</div>
          <ul className="wifi-hints">
            {hints.map((h) => (
              <li key={h.text} className={h.tone === "info" ? "muted" : h.tone}>
                <span>{t(h.text, h.args)}</span>
              </li>
            ))}
          </ul>
        </div>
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
                setPlan((p) => ({ ...p, rounds: [...p.rounds, { name: nextName(p.rounds), points: [] }] }));
                show(plan.rounds.length);
                setBase(null);
              }}
            >
              {t("New round")}
            </button>
          </div>
          <div className="cov-rounds">
            {plan.rounds.map((r, i) => {
              const s = summary(r.points, plan.ratio);
              return (
                <button key={i} type="button" className={"tab" + (r === current ? " active" : "")} disabled={!!busy} onClick={() => show(i)}>
                  {roundName(r)} · {s ? `${s.good}% · ${s.mean} dBm` : t("empty")}
                </button>
              );
            })}
          </div>
          <div className="toolbar cov-round">
            <input
              value={/^\d+$/.test(current.name) ? "" : current.name}
              placeholder={roundName(current)}
              maxLength={60}
              aria-label={t("Name of the round")}
              title={t("Name of the round")}
              onChange={(e) => {
                const name = e.target.value || nextName(plan.rounds.filter((r) => r !== current));
                setCurrent((r) => ({ ...r, name }));
              }}
            />
            {plan.rounds.length > 1 ? (
              <select value={base ?? ""} disabled={!!busy} aria-label={t("Compare with")} onChange={(e) => (setBase(e.target.value === "" ? null : Number(e.target.value)), setSel(null))}>
                <option value="">{t("Compare with…")}</option>
                {plan.rounds.map((r, i) =>
                  r === current || !r.points.length ? null : (
                    <option key={i} value={i}>
                      {roundName(r)}
                    </option>
                  ),
                )}
              </select>
            ) : null}
            {plan.rounds.length > 1 ? (
              <button
                type="button"
                className={"btn small " + (dropping ? "stop" : "ghost")}
                disabled={!!busy}
                onBlur={() => setDropping(false)}
                onClick={() => {
                  if (!dropping && points.length) return setDropping(true);
                  setDropping(false);
                  setPlan((p) => ({ ...p, rounds: p.rounds.filter((r) => r !== current) }));
                  show(Math.max(0, plan.rounds.indexOf(current) - 1));
                  setBase(null);
                }}
              >
                {dropping ? t("Delete the round with its measurements?") : t("Delete the round")}
              </button>
            ) : null}
          </div>
          <div className="muted wifi-note">{t("Move the router, start a new round and walk through the same places. {limit} dBm and better counts as good.", { limit: GOOD })}</div>
        </div>
      ) : null}
    </>
  );
}
