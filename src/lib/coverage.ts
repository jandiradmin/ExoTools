/** Coverage map: signal measured at points of a floor plan, and an estimate in between. */

export interface Point {
  /** Place on the plan, 0…1 of its width and height. */
  x: number;
  y: number;
  /** dBm, the mean of a few seconds. */
  rssi: number;
  /** 2, 5 or 6 (GHz). */
  band: number;
  channel: number;
  ssid?: string | null;
  bssid?: string | null;
  at: number;
  /** What the user calls the place. */
  name?: string;
}
export interface Round {
  name: string;
  points: Point[];
  /** Addresses at the time of the walk: this device's and the router's. */
  ip?: string;
  gateway?: string;
  /** Where the router stood, 0…1. */
  router?: [number, number];
}
/** A room drawn by hand: corner, width and height, 0…1. */
export type Room = [number, number, number, number];
export interface Plan {
  /** Picture of the plan as a data URL; null = rooms drawn by hand. */
  image: string | null;
  /** Height / width. */
  ratio: number;
  rooms: Room[];
  rounds: Round[];
}

export const emptyPlan = (): Plan => ({ image: null, ratio: 0.65, rooms: [], rounds: [{ name: "1", points: [] }] });

/** Signal between the points: each counts by the square of its closeness. `near`: distance to the closest one, in plan widths. */
export function estimate(points: Point[], x: number, y: number, ratio: number): { rssi: number; near: number } | null {
  if (!points.length) return null;
  let sum = 0;
  let weights = 0;
  let near = Infinity;
  for (const p of points) {
    const d2 = (p.x - x) ** 2 + ((p.y - y) * ratio) ** 2;
    near = Math.min(near, d2);
    const w = 1 / (d2 + 1e-5);
    sum += w * p.rssi;
    weights += w;
  }
  return { rssi: sum / weights, near: Math.sqrt(near) };
}

/** Farther than this from every point nothing is claimed (plan widths). */
export const REACH = 0.28;

const STOPS: [number, number][] = [
  [-85, 0],
  [-75, 25],
  [-67, 55],
  [-60, 95],
  [-45, 140],
];
/** Hue of a signal: red is weak, green is strong. */
export function signalHue(rssi: number): number {
  if (rssi <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [[a, ha], [b, hb]] = [STOPS[i - 1], STOPS[i]];
    if (rssi <= b) return ha + ((rssi - a) / (b - a)) * (hb - ha);
  }
  return STOPS[STOPS.length - 1][1];
}

/** The usual limit for video calls without stutter. */
export const GOOD = -67;

export interface Summary {
  count: number;
  weakest: Point;
  mean: number;
  /** Part of the measured area with a good signal, %. */
  good: number;
  bands: number[];
}
export function summary(points: Point[], ratio: number): Summary | null {
  if (!points.length) return null;
  let [all, good] = [0, 0];
  const n = 40;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const e = estimate(points, (i + 0.5) / n, (j + 0.5) / n, ratio)!;
      if (e.near > REACH / 2) continue;
      all++;
      if (e.rssi >= GOOD) good++;
    }
  return {
    count: points.length,
    weakest: points.reduce((a, b) => (b.rssi < a.rssi ? b : a)),
    mean: Math.round(points.reduce((s, p) => s + p.rssi, 0) / points.length),
    good: all ? Math.round((100 * good) / all) : 0,
    bands: [...new Set(points.map((p) => p.band))].sort(),
  };
}

const apart = (ax: number, ay: number, bx: number, by: number, ratio: number) => Math.hypot(ax - bx, (ay - by) * ratio);

/** Places of the last round that the new one has not been to yet (closer than 3% of the plan counts as the same place). */
export function toVisit(last: Point[], now: Point[], ratio: number): Point[] {
  return last.filter((p) => !now.some((q) => apart(p.x, p.y, q.x, q.y, ratio) < 0.03));
}

/** Weaker than this, pages load slowly and calls break up. */
export const WEAK = -75;

export interface Advice {
  tone: "good" | "warn" | "bad" | "info";
  /** English text, a key for t(). */
  text: string;
  args?: Record<string, number>;
}
/** What the round says about the home, most important first. */
export function advice(round: Round, ratio: number): Advice[] {
  const { points, router } = round;
  if (!points.length) return [];
  const out: Advice[] = [];
  const weak = points.filter((p) => p.rssi <= WEAK).length;
  if (weak) out.push({ tone: "bad", text: "Weak signal at {n} of {all} places: pages load slowly there and video calls break up.", args: { n: weak, all: points.length } });
  if (router) {
    const [x, y] = router;
    const mid = [points.reduce((s, p) => s + p.x, 0) / points.length, points.reduce((s, p) => s + p.y, 0) / points.length];
    const near = points.filter((p) => apart(p.x, p.y, x, y, ratio) < 0.12);
    if (near.length && Math.max(...near.map((p) => p.rssi)) < -55)
      out.push({ tone: "warn", text: "The signal is low even next to the router. Take it out of the cabinet, away from metal and the TV, and check its aerials." });
    if (weak && points.length >= 5)
      out.push(
        apart(mid[0], mid[1], x, y, ratio) > 0.2
          ? { tone: "warn", text: "The router stands far from the middle of the measured places. Move it closer to the middle, start a new round and compare." }
          : { tone: "warn", text: "The router already stands near the middle. A second access point, halfway to the weak places, will help more than moving it." },
      );
  } else if (weak) out.push({ tone: "info", text: "Mark where the router stands, and there will be advice on where to move it." });
  const slow = points.filter((p) => p.band === 2 && p.rssi >= -60).length;
  if (slow) out.push({ tone: "info", text: "Places where the device was on 2.4 GHz with a strong signal: {n}. If the router has 5 GHz, it would be faster there.", args: { n: slow } });
  if (points.length < 8) out.push({ tone: "info", text: "Few points so far: 10 to 20 give a truthful picture." });
  else if (points.every((p) => p.rssi >= GOOD)) out.unshift({ tone: "good", text: "The signal is good at every measured place." });
  return out;
}

/** The next number for a round that has no name of its own. */
export const nextName = (rounds: Round[]) => String(Math.max(0, ...rounds.map((r) => (/^\d+$/.test(r.name) ? Number(r.name) : 0))) + 1);

/** Change of the signal from one round to another at a place, dB; null where one of them was not measured. */
export function change(before: Point[], after: Point[], x: number, y: number, ratio: number): { db: number; near: number } | null {
  const a = estimate(before, x, y, ratio);
  const b = estimate(after, x, y, ratio);
  if (!a || !b) return null;
  const near = Math.max(a.near, b.near);
  return near < REACH ? { db: b.rssi - a.rssi, near } : null;
}
/** Smaller changes than this are chance: the signal swings by itself. */
export const NOTABLE = 3;

/** The two rounds together: parts of the common area that got better and worse, %, and the mean change, dB. */
export function compare(before: Point[], after: Point[], ratio: number): { better: number; worse: number; mean: number } | null {
  let [all, better, worse, sum] = [0, 0, 0, 0];
  const n = 40;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const c = change(before, after, (i + 0.5) / n, (j + 0.5) / n, ratio);
      if (!c || c.near > REACH / 2) continue;
      all++;
      sum += c.db;
      if (c.db >= NOTABLE) better++;
      if (c.db <= -NOTABLE) worse++;
    }
  return all ? { better: Math.round((100 * better) / all), worse: Math.round((100 * worse) / all), mean: Math.round((10 * sum) / all) / 10 } : null;
}

/** Colour of the plan at a place: the signal, or the change since `before`. Null = leave it bare. */
export function colour(points: Point[], before: Point[] | null, x: number, y: number, ratio: number): string | null {
  const fade = (near: number) => Math.min(1, (REACH - near) / (REACH * 0.5));
  if (before) {
    const c = change(before, points, x, y, ratio);
    if (!c) return null;
    const strength = Math.min(1, Math.abs(c.db) / 12);
    return `hsl(${c.db > 0 ? 140 : 0} 85% 45% / ${(0.7 * strength * fade(c.near)).toFixed(3)})`;
  }
  const e = estimate(points, x, y, ratio);
  return e && e.near < REACH ? `hsl(${signalHue(e.rssi)} 85% 48% / ${(0.55 * fade(e.near)).toFixed(3)})` : null;
}

/** The networks of these points with their channels, the most measured first. */
export function networks(points: Point[]): { ssid: string; band: number; channels: number[]; count: number }[] {
  const out = new Map<string, { ssid: string; band: number; channels: number[]; count: number }>();
  for (const p of points) {
    const key = `${p.band}|${p.ssid ?? ""}`;
    const n = out.get(key) ?? { ssid: p.ssid ?? "", band: p.band, channels: [], count: 0 };
    n.count++;
    if (p.channel && !n.channels.includes(p.channel)) n.channels.push(p.channel);
    out.set(key, n);
  }
  return [...out.values()].sort((a, b) => b.count - a.count);
}

/** File name with the network, the day and the time: "ExoIPtools-coverage-Home-2026-12-26_13-05.png". */
export function fileName(points: Point[], now: Date, ext: string): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const ssid = (networks(points)[0]?.ssid ?? "").replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 32);
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}-${two(now.getMinutes())}`;
  return ["ExoIPtools-coverage", ssid, day].filter(Boolean).join("-") + "." + ext;
}

/** The room at a place: the smallest one, when they lie in each other. -1 = none. */
export function roomAt(rooms: Room[], x: number, y: number): number {
  let best = -1;
  rooms.forEach(([a, b, w, h], i) => {
    if (x < a || y < b || x > a + w || y > b + h) return;
    if (best < 0 || w * h < rooms[best][2] * rooms[best][3]) best = i;
  });
  return best;
}
/** A room with its middle at a place, whole inside the plan and on the grid of `cols` × `rows`. */
export function moveRoom([, , w, h]: Room, x: number, y: number, cols: number, rows: number): Room {
  const at = (v: number, size: number, n: number) => Math.max(0, Math.min(1 - size, Math.round((v - size / 2) * n) / n));
  return [at(x, w, cols), at(y, h, rows), w, h];
}

export function toFile(plan: Plan): string {
  return JSON.stringify({ exoiptools: "coverage", v: 1, ...plan });
}

const num = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && v >= lo && v <= hi;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);

const addr = (v: unknown) => typeof v === "string" && /^[0-9a-fA-F.:]{3,45}$/.test(v);

/** Read a saved plan; null when it is something else. Nothing from the file is trusted. */
export function fromFile(text: string): Plan | null {
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (d?.exoiptools !== "coverage" || !num(d.ratio, 0.1, 10) || !Array.isArray(d.rounds)) return null;
  // Only a picture inside the file: never an address to load.
  const image = typeof d.image === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d.image) ? d.image : null;
  const rooms = (Array.isArray(d.rooms) ? d.rooms : []).filter((r: unknown) => Array.isArray(r) && r.length === 4 && r.every((v) => num(v, 0, 1))).slice(0, 200);
  const rounds: Round[] = d.rounds.slice(0, 20).map((r: { name?: unknown; points?: unknown; router?: unknown; ip?: unknown; gateway?: unknown }, i: number) => ({
    name: str(r?.name, 60) || String(i + 1),
    points: (Array.isArray(r?.points) ? r.points : [])
      .filter((p: Point) => p && num(p.x, 0, 1) && num(p.y, 0, 1) && num(p.rssi, -120, 0) && num(p.band, 2, 6))
      .slice(0, 500)
      .map((p: Point) => ({ x: p.x, y: p.y, rssi: p.rssi, band: p.band, channel: num(p.channel, 1, 250) ? p.channel : 0, ssid: str(p.ssid, 64), bssid: str(p.bssid, 20), at: num(p.at, 0, 1e14) ? p.at : 0, ...(str(p.name, 40) ? { name: str(p.name, 40)! } : {}) })),
    ...(addr(r?.ip) ? { ip: r.ip as string } : {}),
    ...(addr(r?.gateway) ? { gateway: r.gateway as string } : {}),
    ...(Array.isArray(r?.router) && r.router.length === 2 && r.router.every((v) => num(v, 0, 1)) ? { router: r.router as [number, number] } : {}),
  }));
  return { image, ratio: d.ratio, rooms, rounds: rounds.length ? rounds : emptyPlan().rounds };
}
