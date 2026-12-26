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
}
export interface Round {
  name: string;
  points: Point[];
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

export function toFile(plan: Plan): string {
  return JSON.stringify({ exoiptools: "coverage", v: 1, ...plan });
}

const num = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && v >= lo && v <= hi;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);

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
  const rounds: Round[] = d.rounds.slice(0, 20).map((r: { name?: unknown; points?: unknown; router?: unknown }, i: number) => ({
    name: str(r?.name, 60) || String(i + 1),
    points: (Array.isArray(r?.points) ? r.points : [])
      .filter((p: Point) => p && num(p.x, 0, 1) && num(p.y, 0, 1) && num(p.rssi, -120, 0) && num(p.band, 2, 6))
      .slice(0, 500)
      .map((p: Point) => ({ x: p.x, y: p.y, rssi: p.rssi, band: p.band, channel: num(p.channel, 1, 250) ? p.channel : 0, ssid: str(p.ssid, 64), bssid: str(p.bssid, 20), at: num(p.at, 0, 1e14) ? p.at : 0 })),
    ...(Array.isArray(r?.router) && r.router.length === 2 && r.router.every((v) => num(v, 0, 1)) ? { router: r.router as [number, number] } : {}),
  }));
  return { image, ratio: d.ratio, rooms, rounds: rounds.length ? rounds : emptyPlan().rounds };
}
