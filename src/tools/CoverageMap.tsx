import { PointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, keepAwake, MOBILE } from "../lib/api";
import { advice, change, colour, compare, emptyPlan, fileName, fromFile, GOOD, moveRoom, networks, nextName, NOTABLE, Plan, Point, Room, roomAt, Round, signalHue, summary, toFile, toVisit } from "../lib/coverage";
import { t } from "../lib/i18n";
import { ErrorBox, MenuItem, PopMenu, Stat } from "../lib/ui";
import { Band, bandName, freq, signalTone, WifiNet } from "../lib/wifi";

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
/** A network that is not the connected one, chosen from the scan. */
type Other = { ssid: string; band: Band };
/** The system scans the others in its own time: give up after this long. */
const OTHER_MS = 50_000;
/** What can be opened, moved or deleted on the plan. */
type Item = { kind: "point" | "room"; i: number } | { kind: "router" };

/** "Home · 5 GHz, channel 100 (5500 MHz)" for each network of the points. */
const netNames = (points: Point[]) =>
  networks(points)
    .map((n) => {
      const ch = n.channels.length ? `, ${t("Channel").toLowerCase()} ${n.channels.map((c) => `${c} (${freq(n.band as Band, c)} MHz)`).join(", ")}` : "";
      return `${n.ssid || t("(no name)")} · ${bandName(n.band as Band)} GHz${ch}`;
    })
    .join("; ");
/** Network, frequency, addresses and time of a round, for the screen and the picture. */
const about = (r: Round) =>
  r.points.length
    ? [
        netNames(r.points),
        r.ip ? `IP ${r.ip}` : "",
        r.gateway ? `${t("router")} ${r.gateway}` : "",
        new Date(Math.max(...r.points.map((p) => p.at))).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

const glyph = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICONS = {
  image: glyph("M4 5h16v14H4z M4 16l5-5 4 4 2-2 5 4 M15.500 9.500v.01"),
  rooms: glyph("M4 4h16v16H4z M4 12h7 M11 4v4 M11 12v8 M15 12h5"),
  router: glyph("M4 13h16v6H4z M8 13V5 M16 13V5 M8 16v.01 M11 16v.01"),
  undo: glyph("M8 5L4 9l4 4 M4 9h10a5 5 0 0 1 0 10h-3"),
  open: glyph("M3 6h6l2 2h10v11H3z M12 17v-6 M9.500 13.500L12 11l2.500 2.500"),
  save: glyph("M5 4h11l3 3v13H5z M8 4v5h7V4 M8 20v-6h8v6"),
  picture: glyph("M4 4h16v11H4z M4 12l5-4 4 3 3-2 4 3 M12 17v5 M9.500 19.500L12 22l2.500-2.500"),
  clear: glyph("M5 7h14 M9 7V4h6v3 M7 7l1 13h8l1-13 M10.500 11v5 M13.500 11v5"),
};
/** A square button with a picture; `text` shows the words too. */
function Tool({ icon, label, on, text, disabled, onClick }: { icon: ReactNode; label: string; on?: boolean; text?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={"btn ghost small cov-tool" + (on ? " on" : "")} title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick}>
      {icon}
      {text ? label : null}
    </button>
  );
}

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
async function picture64(plan: Plan, round: Round, before: Point[] | null, title: string, facts: string[], note: string): Promise<string> {
  const [w, top, foot] = [1600, 84 + 36 * facts.length, 60];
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
  facts.forEach((f, i) => g.fillText(f, 24, 96 + 36 * i, w - 48));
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
    if (p.name) {
      g.lineWidth = 5;
      g.strokeText(p.name, p.x * w, p.y * h + 48);
      g.fillStyle = "#17202b";
      g.fillText(p.name, p.x * w, p.y * h + 48);
    }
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
  /** The next tap on the plan puts this there. */
  const [placing, setPlacing] = useState<Item | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: Item | null; place: readonly [number, number] } | null>(null);
  /** Null = the network this device is on. */
  const [other, setOther] = useState<Other | null>(null);
  const [around, setAround] = useState<WifiNet[]>([]);
  const [looking, setLooking] = useState(false);
  /** Index of the round the current one is compared with. */
  const [base, setBase] = useState<number | null>(null);
  const [draft, setDraft] = useState<Room | null>(null);
  const [busy, setBusy] = useState<{ x: number; y: number; done: number; since?: number } | null>(null);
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

  /** One network of the list: a name in a band. Its strongest access point counts, as for a device that joins it. */
  const strongest = (list: WifiNet[], o: Other) => list.filter((n) => n.ssid === o.ssid && n.band === o.band).sort((a, b) => b.rssi - a.rssi)[0];
  const look = async () => {
    setLooking(true);
    setError(null);
    try {
      const s = await api.wifiScan();
      if (s.names !== "granted") throw "The names of the networks are hidden: allow the location in the other tab first.";
      const seen = new Set<string>();
      setAround(
        [...s.networks]
          .sort((a, b) => b.rssi - a.rssi)
          .filter((n) => n.ssid && !seen.has(`${n.band}|${n.ssid}`) && seen.add(`${n.band}|${n.ssid}`))
          .slice(0, 60),
      );
    } catch (e) {
      setError(t(errText(e)));
    } finally {
      setLooking(false);
    }
  };
  /** Another network is heard only in a scan, and only a scan begun here and now tells about this place. */
  const hear = async (o: Other, x: number, y: number, id: number): Promise<Omit<Point, "x" | "y" | "at"> | null> => {
    const since = Date.now();
    setBusy({ x, y, done: 0, since });
    const clock = setInterval(() => run.current === id && setBusy({ x, y, done: Math.min(READS - 0.5, ((Date.now() - since) / 20_000) * READS), since }), 500);
    try {
      while (Date.now() - since < OTHER_MS) {
        const s = await api.wifiScan();
        if (run.current !== id) return null;
        // The age is that of the end of the scan, which itself takes some seconds.
        if (Date.now() - s.ageMs > since + 3000) {
          const n = strongest(s.networks, o);
          if (!n) throw "This network is not heard here.";
          return { rssi: n.rssi, band: n.band, channel: n.channel, ssid: n.ssid, bssid: n.bssid };
        }
        await pause(1500);
        if (run.current !== id) return null;
      }
      throw "The system did not scan in time. Try again.";
    } finally {
      clearInterval(clock);
    }
  };
  /** The addresses belong to the connected network, and are not known everywhere. */
  const addresses = async () => {
    try {
      const c = await api.ipConfig();
      const i = c.interfaces.find((x) => x.default);
      const gateway = (i?.gatewayIp ?? c.gateway).find((g) => !g.includes(":"));
      return { ...(i?.ipv4[0] ? { ip: i.ipv4[0].ip } : {}), ...(gateway ? { gateway } : {}) };
    } catch {
      return {};
    }
  };

  const measure = async (x: number, y: number, replace: number | null) => {
    if (busy) return;
    const id = ++run.current;
    setError(null);
    setSel(null);
    setBusy({ x, y, done: 0 });
    keepAwake(true);
    const keep = (p: Omit<Point, "x" | "y" | "at">) => {
      const point: Point = { x, y, at: Date.now(), ...p };
      setPoints((list) => (replace == null ? [...list, point] : list.map((o, i) => (i === replace ? { ...point, ...(o.name ? { name: o.name } : {}) } : o))));
      setSel(replace ?? points.length);
    };
    try {
      if (other) {
        const p = await hear(other, x, y, id);
        if (p) keep(p);
        return;
      }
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
      keep({ rssi: Math.round(reads.reduce((s, c) => s + c.rssi, 0) / reads.length), band: last.band, channel: last.channel, ssid: last.ssid, bssid: last.bssid });
      if (!current.ip) {
        const a = await addresses();
        if (run.current === id) setCurrent((r) => ({ ...r, ...a }));
      }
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
  /** A point (or the router, -1) under the finger; `to` once it is really being dragged. */
  const grab = useRef<{ i: number; from: [number, number] } | null>(null);
  const [drag, setDrag] = useState<{ i: number; to: readonly [number, number] } | null>(null);
  /** A finger that stays where it is opens the menu, like the right button of a mouse. */
  const held = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(held.current), []);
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
  const itemAt = (x: number, y: number, withRooms: boolean): Item | null => {
    const i = pointAt(x, y, points);
    if (i >= 0) return { kind: "point", i };
    if (current.router && pointAt(x, y, [{ x: current.router[0], y: current.router[1] } as Point]) === 0) return { kind: "router" };
    const r = withRooms ? roomAt(plan.rooms, x, y) : -1;
    return r >= 0 ? { kind: "room", i: r } : null;
  };
  const openMenu = (e: { clientX: number; clientY: number }, withRooms: boolean) => {
    if (busy || before || placing) return false;
    const at = place(e as PointerEvent);
    const item = itemAt(...at, withRooms);
    if (!item && blank) return false;
    if (item?.kind === "point") setSel(item.i);
    cancel();
    setMenu({ x: e.clientX + 4, y: e.clientY + 4, item, place: at });
    return true;
  };
  const down = (e: PointerEvent) => {
    dragged.current = false;
    clearTimeout(held.current);
    if (e.button) return;
    pressed.current = [e.clientX, e.clientY];
    if (e.pointerType === "touch") {
      const at = { clientX: e.clientX, clientY: e.clientY };
      held.current = setTimeout(() => {
        // The click that follows the lifted finger is not a tap.
        if (openMenu(at, true)) dragged.current = true;
      }, 550);
    }
    if (!drawing) {
      if (busy || before || placing) return;
      const item = itemAt(...place(e), false);
      if (!item) return;
      const i = item.kind === "point" ? item.i : -1;
      grab.current = { i, from: [e.clientX, e.clientY] };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (placing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = snap(...place(e));
  };
  const pressed = useRef<[number, number]>([0, 0]);
  const move = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - pressed.current[0], e.clientY - pressed.current[1]) > 8) clearTimeout(held.current);
    const g = grab.current;
    if (g && (drag || Math.hypot(e.clientX - g.from[0], e.clientY - g.from[1]) > 6)) return setDrag({ i: g.i, to: place(e) });
    if (!drawing || !start.current) return;
    const [a, b] = start.current;
    const [x, y] = snap(...place(e));
    setDraft([Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)]);
  };
  const cancel = () => {
    clearTimeout(held.current);
    grab.current = null;
    start.current = null;
    setDrag(null);
    setDraft(null);
  };
  const up = () => {
    clearTimeout(held.current);
    if (drag) {
      const { i, to } = drag;
      if (i < 0) setCurrent((r) => ({ ...r, router: [to[0], to[1]] }));
      else setPoints((l) => l.map((p, n) => (n === i ? { ...p, x: to[0], y: to[1] } : p)));
      dragged.current = true;
    }
    grab.current = null;
    setDrag(null);
    if (draft && draft[2] > 0 && draft[3] > 0) setPlan((p) => ({ ...p, rooms: [...p.rooms, draft] }));
    start.current = null;
    setDraft(null);
  };
  const click = (e: PointerEvent) => {
    if (busy || blank || dragged.current) return;
    const [x, y] = place(e);
    if (placing) {
      setPlacing(null);
      if (placing.kind === "router") return setCurrent((r) => ({ ...r, router: [x, y] }));
      if (placing.kind === "point") return setPoints((l) => l.map((p, n) => (n === placing.i ? { ...p, x, y } : p)));
      return setPlan((p) => ({ ...p, rooms: p.rooms.map((r, n) => (n === placing.i ? moveRoom(r, x, y, GRID, rows) : r)) }));
    }
    if (drawing) {
      // Not a drag: a click on a room opens its menu.
      if (roomAt(plan.rooms, x, y) >= 0) openMenu(e, true);
      return;
    }
    const hit = itemAt(x, y, false);
    if (hit) {
      if (before) return setSel(hit.kind === "point" ? hit.i : null);
      openMenu(e, false);
      return;
    }
    if (sel != null) setSel(null);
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
      setSaved(await api.mapSave(fileName(points, new Date(), "json"), toFile(plan)));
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
      const facts = before ? [`${roundName(plan.rounds[base!])}: ${about(plan.rounds[base!])}`, `${roundName(current)}: ${about(current)}`] : [about(current)];
      const data = await picture64(plan, current, before, `${t("Coverage map")} · ${names}`, facts, note);
      setSaved(await api.mapSavePicture(fileName(points, new Date(), "png"), data));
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
  const put = (kind: Item) => (setSel(null), setPlacing(kind));

  const menuItems = (): MenuItem[] => {
    const { item, place: at } = menu!;
    if (item?.kind === "point")
      return [
        { label: t("Measure again"), run: () => measure(points[item.i].x, points[item.i].y, item.i) },
        { label: t("Move"), run: () => put(item) },
        { label: t("Delete"), bad: true, run: () => (setPoints((l) => l.filter((_, i) => i !== item.i)), setSel(null)) },
      ];
    if (item?.kind === "router")
      return [
        { label: t("Move"), run: () => put(item) },
        { label: t("Delete"), bad: true, run: () => setCurrent(({ router: _r, ...r }) => r) },
      ];
    const here: MenuItem[] = [
      { label: t("Measure here"), run: () => measure(at[0], at[1], null) },
      { label: t("The router is here"), run: () => setCurrent((r) => ({ ...r, router: [at[0], at[1]] })) },
    ];
    if (item?.kind === "room")
      return [
        ...(drawing ? [] : here),
        { label: t("Move the room"), run: () => put(item) },
        { label: t("Delete the room"), bad: true, run: () => setPlan((p) => ({ ...p, rooms: p.rooms.filter((_, i) => i !== item.i) })) },
      ];
    return drawing ? [] : here;
  };
  const menuPoint = menu?.item?.kind === "point" ? points[menu.item.i] : undefined;
  const mixed = new Set(points.map((p) => p.ssid ?? "")).size > 1;

  return (
    <>
      <div className="toolbar">
        <Tool icon={ICONS.image} label={t("Load a plan")} text={blank && !drawing} disabled={!!busy} onClick={() => picture.current?.click()} />
        <Tool icon={ICONS.rooms} label={drawing ? t("Done drawing") : t("Draw rooms")} text={blank || drawing} on={drawing} disabled={!!busy} onClick={() => (setDrawing(!drawing), setPlacing(null))} />
        {blank || drawing ? null : (
          <Tool icon={ICONS.router} label={t("Place the router")} on={placing?.kind === "router"} disabled={!!busy} onClick={() => (placing ? setPlacing(null) : put({ kind: "router" }))} />
        )}
        {drawing && plan.rooms.length ? <Tool icon={ICONS.undo} label={t("Undo")} onClick={() => setPlan((p) => ({ ...p, rooms: p.rooms.slice(0, -1) }))} /> : null}
        <select
          className="cov-net"
          aria-label={t("Network to measure")}
          title={t("Network to measure")}
          disabled={!!busy || looking}
          value={other ? `${other.band}|${other.ssid}` : ""}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "?") return void look();
            setOther(v ? { band: Number(v[0]) as Band, ssid: v.slice(2) } : null);
          }}
        >
          <option value="">{looking ? t("Scanning all channels, up to 10 seconds…") : t("My network (connected)")}</option>
          {other && !around.some((n) => n.ssid === other.ssid && n.band === other.band) ? <option value={`${other.band}|${other.ssid}`}>{`${other.ssid} · ${bandName(other.band)} GHz`}</option> : null}
          {around.map((n) => (
            <option key={`${n.band}|${n.ssid}`} value={`${n.band}|${n.ssid}`}>
              {`${n.ssid} · ${bandName(n.band)} GHz · ${n.rssi} dBm`}
            </option>
          ))}
          <option value="?">{around.length ? t("Search again…") : t("Another network…")}</option>
        </select>
        <span className="spacer" />
        <Tool icon={ICONS.open} label={t("Open file")} disabled={!!busy} onClick={() => file.current?.click()} />
        {blank && !points.length ? null : (
          <>
            <Tool icon={ICONS.save} label={t("Save file")} disabled={!!busy} onClick={save} />
            <Tool icon={ICONS.picture} label={t("Save picture")} disabled={!!busy || !points.length} onClick={savePicture} />
            <button
              type="button"
              className={"btn small " + (asking ? "stop" : "ghost cov-tool")}
              title={t("New map")}
              aria-label={asking ? undefined : t("New map")}
              disabled={!!busy}
              onBlur={() => setAsking(false)}
              onClick={() => {
                if (!asking) return setAsking(true);
                setAsking(false);
                setPlan(emptyPlan());
                setRound(0);
                setBase(null);
                setPlacing(null);
                setSel(null);
                setSaved(null);
              }}
            >
              {asking ? t("Delete the plan and all measurements?") : ICONS.clear}
            </button>
          </>
        )}
        <input ref={picture} type="file" accept="image/*" hidden onChange={(e) => (openPicture(e.target.files?.[0]), (e.target.value = ""))} />
        <input ref={file} type="file" hidden onChange={(e) => (openFile(e.target.files?.[0]), (e.target.value = ""))} />
      </div>
      <ErrorBox error={error} />
      {other ? (
        <div className="muted">{t("The signal of {name} is taken from a scan: about 20 seconds at each place, and one reading instead of six.", { name: other.ssid })}</div>
      ) : null}
      {mixed ? <div className="warn">{t("This round has points of different networks, and the colours mix them. Start a new round for each network.")}</div> : null}
      {menu ? (
        <PopMenu
          at={menu}
          head={menuPoint ? `${menuPoint.rssi} dBm · ${menuPoint.ssid ?? ""} ${bandName(menuPoint.band as Band)} GHz` : menu.item?.kind === "router" ? t("router") : undefined}
          items={menuItems()}
          onClose={() => setMenu(null)}
        >
          {menuPoint ? (
            <input
              className="cov-rename"
              value={menuPoint.name ?? ""}
              maxLength={40}
              placeholder={t("Name of the place")}
              aria-label={t("Name of the place")}
              onChange={(e) => {
                const name = e.target.value;
                const i = (menu.item as { i: number }).i;
                setPoints((l) => l.map(({ name: _n, ...p }, n) => (n === i ? { ...p, ...(name ? { name } : {}) } : l[n])));
              }}
              onKeyDown={(e) => e.key === "Enter" && setMenu(null)}
            />
          ) : null}
        </PopMenu>
      ) : null}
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
              ? busy.since
                ? t("Scanning, stand still, up to 20 seconds… {n} s", { n: Math.round((Date.now() - busy.since) / 1000) })
                : t("Measuring, stand still… {n} of {all}", { n: busy.done, all: READS })
              : placing
                ? placing.kind === "router"
                  ? t("Tap the place where the router stands.")
                  : t("Tap the new place.")
                : drawing
                  ? t("Drag on the field to draw a room. A click on a room opens its menu.")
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
        {points.length ? <div className="muted cov-about">{about(current)}</div> : null}
        <div
          ref={box}
          className={"cov-plan" + (drawing && !placing ? " drawing" : "") + (blank && !drawing ? " blank" : "")}
          style={{ aspectRatio: `1 / ${plan.ratio}`, maxWidth: `min(1000px, ${Math.round(70 / plan.ratio)}vh)`, backgroundSize: `${100 / GRID}% ${100 / rows}%` }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
          onClick={(e) => click(e as unknown as PointerEvent)}
          onContextMenu={(e) => {
            e.preventDefault();
            // A finger has its own timer.
            if (!held.current || (e.nativeEvent as unknown as PointerEvent).pointerType !== "touch") openMenu(e, true);
          }}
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
                  {p.name ? (
                    <text className="cov-name" textAnchor="middle" y="28">
                      {p.name}
                    </text>
                  ) : null}
                </g>
              );
            })}
            {current.router ? (
              <g className="cov-router" transform={`translate(${(drag?.i === -1 ? drag.to[0] : current.router[0]) * size} ${(drag?.i === -1 ? drag.to[1] : current.router[1]) * high})`}>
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
            {[chosen.name, chosen.ssid, `${bandName(chosen.band as 2 | 5 | 6)} GHz`, `${t("Channel")} ${chosen.channel}`, new Date(chosen.at).toLocaleString()].filter(Boolean).join(" · ")}
          </span>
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
