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
  /** Location permission; "off": location is turned off for the whole phone. */
  names: "granted" | "ask" | "denied" | "off";
  /** Bands of the adapter; empty = unknown. */
  bands: Band[];
  current?: WifiCurrent | null;
  networks: WifiNet[];
  /** How old the list is. */
  ageMs: number;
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

/** The networks of a band without the left out ones, each transmitter once. */
function radiosOf(band: Band, nets: WifiNet[], own: (n: WifiNet) => boolean): WifiNet[] {
  const radios: WifiNet[] = [];
  for (const n of [...nets].sort((a, b) => b.rssi - a.rssi)) if (n.band === band && !own(n) && !radios.some((r) => sameRadio(r, n))) radios.push(n);
  return radios;
}

/** How much the networks disturb a range: how far each is above the noise floor, times the part it covers. */
function disturbance(radios: WifiNet[], lo: number, hi: number): number {
  return Math.round(
    radios.reduce((sum, n) => {
      const [a, b] = span(n);
      return sum + (Math.max(0, n.rssi + 95) * Math.max(0, Math.min(b, hi) - Math.max(a, lo))) / (hi - lo);
    }, 0),
  );
}

/** Channels a router can be set to, the quietest first. `own`: networks to leave out (your own router's). */
export function advise(band: Band, nets: WifiNet[], own: (n: WifiNet) => boolean): Advice[] {
  const radios = radiosOf(band, nets, own);
  const { list, width } = WIDE[band];
  return list
    .map((channel) => {
      const lo = freq(band, channel) - 10;
      // In 6 GHz devices look for networks on every fourth channel first (5, 21, 37…).
      return { channel: band === 6 ? channel + 4 : channel, noise: disturbance(radios, lo, lo + width), radar: band === 5 && channel >= 52 && channel <= 144 };
    })
    .sort((a, b) => a.noise - b.noise || Number(a.radar) - Number(b.radar) || a.channel - b.channel);
}

/** Something to improve; `text` is a key for t(). */
export interface Hint {
  tone: "good" | "warn" | "bad";
  text: string;
  vars?: Record<string, string | number>;
  /** The suggested channel is shared with radars. */
  radar?: boolean;
}

/** Plain advice about your own network. `home`: the networks of your router. */
export function hintsFor(nets: WifiNet[], home: WifiNet[], current: WifiCurrent): Hint[] {
  const out: Hint[] = [];
  const own = (n: WifiNet) => home.some((h) => h === n || sameRouter(n, h));
  const mine = home.find((h) => h.bssid === current.bssid);
  const sec = mine?.security;
  if (sec === "Open") out.push({ tone: "bad", text: "Your network is open: anyone nearby can join and listen. Turn on WPA2 or WPA3 in the router." });
  else if (sec === "WEP" || sec === "WPA") out.push({ tone: "bad", text: "The protection of your network ({sec}) is outdated and easy to break. Switch the router to WPA2 or WPA3.", vars: { sec } });
  if (current.rssi < -75) out.push({ tone: "bad", text: "The signal here is weak ({rssi} dBm). Move closer to the router or add an access point.", vars: { rssi: current.rssi } });
  const five = home.concat(nets.filter(own)).filter((n) => n.band === 5).sort((a, b) => b.rssi - a.rssi)[0];
  if (current.band === 2 && five && five.rssi >= -65)
    out.push({ tone: "warn", text: "You are on 2.4 GHz, but your 5 GHz network {name} is strong here: it is faster.", vars: { name: five.ssid ?? "" } });
  for (const band of BANDS) {
    // The nearest access point of yours in this band.
    const n = nets.filter((x) => x.band === band && own(x)).sort((a, b) => b.rssi - a.rssi)[0];
    if (!n) continue;
    const vars = { band: bandName(band), ch: n.channel };
    if (band === 2 && n.width > 20) out.push({ tone: "warn", text: "2.4 GHz: your router uses {width} MHz. Set 20 MHz: there is no room for more, and neighbours disturb less.", vars: { width: n.width } });
    if (band === 2 && ![1, 6, 11].includes(n.channel)) out.push({ tone: "warn", text: "2.4 GHz: channel {ch} disturbs two groups of neighbours at once. Use 1, 6 or 11.", vars });
    const others = radiosOf(band, nets, own);
    // Judge 2.4 GHz by the 20 MHz it should use.
    const [lo, hi] = band === 2 ? [freq(2, n.channel) - 10, freq(2, n.channel) + 10] : span(n);
    const now = disturbance(others, lo, hi);
    const best = advise(band, nets, own)[0];
    const [bLo, bHi] = band === 2 ? [freq(2, best.channel) - 10, freq(2, best.channel) + 10] : [0, 0];
    const same = band === 2 ? bLo === lo && bHi === hi : best.channel >= n.channel - 12 && best.channel <= n.channel + 12 && best.noise >= now - 1;
    const loud = others.filter((o) => o.channel === n.channel && o.rssi >= -65).length;
    // Worth the trouble only when the difference is clear.
    if (!same && now >= 25 && best.noise <= now * 0.6)
      out.push({
        tone: "warn",
        text: loud ? "{band} GHz: strong neighbours on your channel {ch}: {n}. Channel {best} is quieter." : "{band} GHz: your channel {ch} is crowded. Channel {best} is quieter.",
        vars: { ...vars, n: loud, best: best.channel },
        radar: best.radar,
      });
    if ((n.load ?? 0) >= 60) out.push({ tone: "warn", text: "{band} GHz: channel {ch} is busy {load}% of the time, so your network slows down.", vars: { ...vars, load: n.load! } });
  }
  if (!out.length) out.push({ tone: "good", text: "Your network is set up well: a good signal, protection and a quiet channel." });
  return out;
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
