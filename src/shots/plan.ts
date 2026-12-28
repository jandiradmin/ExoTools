/** Which picture is on the screen at a given moment. The clock decides, so the camera needs no signal from the app. */
export interface Shot {
  name: string;
  tool: string;
  query?: string;
  /** Another tab of the tool (its number). */
  tab?: number;
  /** Lists of the form to set first: number of the list → value. */
  sel?: Record<number, string>;
  menu?: boolean;
  theme?: "dark" | "light";
}
/** VITE_SHOTS: {"langs": ["en"], "shots": [Shot…], "period": seconds per picture} */
const plan: { langs: string[]; shots: Shot[]; period: number } = JSON.parse(import.meta.env.VITE_SHOTS ?? '{"langs":["en"],"shots":[],"period":6}');
export const { langs: LANGS, shots: SHOTS } = plan;
export const PERIOD = plan.period * 1000;

export function now() {
  const i = Math.floor(Date.now() / PERIOD) % (LANGS.length * SHOTS.length || 1);
  return { i, lang: Math.floor(i / SHOTS.length), shot: SHOTS[i % SHOTS.length], left: PERIOD - (Date.now() % PERIOD) };
}
