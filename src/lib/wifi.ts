/** Wi-Fi channels: which frequencies a network occupies, and which channel is the quietest. */

export type Band = 2 | 5 | 6;

export interface WifiNet {
  ssid?: string | null;
  bssid?: string | null;
  vendor?: string | null;
  band: Band;
  channel: number;
  width: number;
  center?: number | null;
  rssi: number;
  security: string;
  standard: string;
  stations?: number | null;
  load?: number | null;
}
export interface WifiCurrent {
  ssid?: string | null;
  bssid?: string | null;
  band: Band;
  channel: number;
  width: number;
  rssi: number;
  noise: number;
  rateMbps: number;
}
export interface WifiScan {
  interface: string;
  names: "granted" | "ask" | "denied";
  bands: Band[];
  current?: WifiCurrent | null;
  networks: WifiNet[];
  fresh: boolean;
}

export const BANDS: Band[] = [2, 5, 6];
export const bandName = (b: Band) => (b === 2 ? "2.4" : String(b));

/** Middle of a 20 MHz channel, MHz. */
export function freq(band: Band, ch: number): number {
  if (band === 2) return ch === 14 ? 2484 : 2407 + 5 * ch;
  if (band === 6) return ch === 2 ? 5935 : 5950 + 5 * ch;
  return 5000 + 5 * ch;
}

const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
export const CHANNELS: Record<Band, number[]> = {
  2: range(1, 13, 1),
  5: [...range(36, 64, 4), ...range(100, 144, 4), ...range(149, 177, 4)],
  6: range(1, 233, 4),
};
/** What the chart of a band covers, MHz. */
export const EXTENT: Record<Band, [number, number]> = { 2: [2397, 2487], 5: [5160, 5905], 6: [5935, 7135] };

/** The frequencies a network occupies, MHz. */
export function span(n: Pick<WifiNet, "band" | "channel" | "width" | "center">): [number, number] {
  const half = n.width / 2;
  if (n.center) return [n.center - half, n.center + half];
  const f = freq(n.band, n.channel);
  if (n.width <= 20) return [f - 10, f + 10];
  // 2.4 GHz: the beacon did not say on which side the second half is; the usual one.
  if (n.band === 2) return n.channel <= 7 ? [f - 10, f + 30] : [f - 30, f + 10];
  // 5 and 6 GHz: wide channels are fixed blocks.
  const base = n.band === 6 ? 1 : n.channel >= 149 ? 149 : n.channel >= 100 ? 100 : 36;
  const size = n.width / 20;
  const first = base + Math.floor((n.channel - base) / 4 / size) * size * 4;
  const lo = freq(n.band, first) - 10;
  return [lo, lo + n.width];
}

type Id = Pick<WifiNet, "band" | "channel" | "bssid">;
/** Addresses of one router (its bands and guest networks) differ only in the first and last byte. */
export function sameRouter(a: Pick<WifiNet, "bssid">, b: Pick<WifiNet, "bssid">): boolean {
  if (!a.bssid || !b.bssid) return false;
  return a.bssid.split(":").slice(1, 5).join() === b.bssid.split(":").slice(1, 5).join();
}
/** Two names of one access point (main and guest network): it is one transmitter on the air. */
export function sameRadio(a: Id, b: Id): boolean {
  return a.band === b.band && a.channel === b.channel && sameRouter(a, b);
}

export interface Advice {
  channel: number;
  /** 0 = nobody there. */
  noise: number;
  /** Weather and airport radars live here: the router must leave when it hears one. */
  radar: boolean;
}

const WIDE: Record<Band, { list: number[]; width: number }> = {
  2: { list: [1, 6, 11], width: 20 },
  5: { list: [36, 52, 100, 116, 132, 149], width: 80 },
  6: { list: range(1, 209, 16), width: 80 },
};

/** Channels a router can be set to, the quietest first. `own`: networks to leave out (your own router's). */
export function advise(band: Band, nets: WifiNet[], own: (n: WifiNet) => boolean): Advice[] {
  const radios: WifiNet[] = [];
  for (const n of [...nets].sort((a, b) => b.rssi - a.rssi)) if (n.band === band && !own(n) && !radios.some((r) => sameRadio(r, n))) radios.push(n);
  const { list, width } = WIDE[band];
  return list
    .map((channel) => {
      const lo = freq(band, channel) - 10;
      const noise = radios.reduce((sum, n) => {
        const [a, b] = span(n);
        const common = Math.max(0, Math.min(b, lo + width) - Math.max(a, lo));
        // How far it is above the noise floor, times the part of our channel it covers.
        return sum + (Math.max(0, n.rssi + 95) * common) / width;
      }, 0);
      // In 6 GHz devices look for networks on every fourth channel first (5, 21, 37…).
      return { channel: band === 6 ? channel + 4 : channel, noise: Math.round(noise), radar: band === 5 && channel >= 52 && channel <= 144 };
    })
    .sort((a, b) => a.noise - b.noise || Number(a.radar) - Number(b.radar) || a.channel - b.channel);
}

export function signalTone(rssi: number): "good" | "warn" | "bad" {
  return rssi >= -60 ? "good" : rssi >= -75 ? "warn" : "bad";
}

/** A steady colour for a network; neighbours in the order of appearance get hues far apart. */
const hues = new Map<string, number>();
export function hue(key: string): number {
  if (!hues.has(key)) hues.set(key, Math.round(hues.size * 137.508 + 205) % 360);
  return hues.get(key)!;
}
