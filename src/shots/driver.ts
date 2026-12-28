/** Screenshots only: opens the tools one after another, see plan.ts. scripts/shots.py takes the pictures. */
import { updateSettings } from "../lib/settings";
import { DEVICE, TALK } from "./core";
import { LANGS, now, Shot } from "./plan";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const section = (id: string) => document.querySelector<HTMLElement>(`section[data-tool="${id}"]`);

/** A flat with a router, measured in a few places. */
const PLAN = (() => {
  const at = Date.now();
  const p = (x: number, y: number, rssi: number) => ({ x, y, rssi, band: 5, channel: 36, ssid: "Home", bssid: "3c:84:6a:10:20:05", at });
  return {
    exoiptools: "coverage", v: 1, image: null, ratio: 0.6,
    rooms: [[0.05, 0.07, 0.4, 0.45], [0.45, 0.07, 0.25, 0.45], [0.7, 0.07, 0.25, 0.45], [0.05, 0.52, 0.28, 0.41], [0.33, 0.52, 0.32, 0.41], [0.65, 0.52, 0.3, 0.41]],
    rounds: [{ name: "1", ip: "192.168.1.23", gateway: "192.168.1.1", router: [0.13, 0.17], points: [p(0.15, 0.4, -41), p(0.36, 0.2, -47), p(0.35, 0.43, -50), p(0.57, 0.28, -59), p(0.82, 0.2, -71), p(0.85, 0.44, -75), p(0.17, 0.75, -54), p(0.48, 0.72, -62), p(0.78, 0.68, -77), p(0.9, 0.85, -83)] }],
  };
})();

async function show(s: Shot) {
  document.querySelector<HTMLElement>(".app.menu-open .menu-shade")?.click();
  updateSettings({ theme: s.theme ?? "dark" });
  const event = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
  if (s.sel) {
    event("exotools:show", s.tool); // the form exists only after the first visit
    await sleep(300);
  }
  for (const [i, v] of Object.entries(s.sel ?? {})) {
    const list = section(s.tool)?.querySelectorAll("select")[+i];
    if (!list) continue;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(list, v);
    list.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (s.sel) await sleep(100);
  if (s.menu || s.query === undefined) event("exotools:show", s.tool);
  else event("exotools:open", { tool: s.tool, query: s.query });
  await sleep(900);
  const el = section(s.tool);
  if (s.tab !== undefined) el?.querySelectorAll<HTMLElement>(".tabs .tab")[s.tab]?.click();
  if (s.menu) document.querySelector<HTMLElement>(".mobile-menu:not(.menu-close)")?.click();
  const find = () => section(s.tool)?.querySelector<HTMLTextAreaElement>(".chat-send textarea");
  for (let i = 0; s.tool === "lanchat" && !find() && i < 15; i++) await sleep(100);
  const box = find();
  if (box && el && !el.querySelector(".chat-msg.mine")) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, TALK[lang][3]);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(100);
    box.form?.requestSubmit();
  }
  await sleep(300);
  (document.activeElement as HTMLElement | null)?.blur();
  document.querySelectorAll("main, section, .content").forEach((e) => (e.scrollTop = 0));
}

const lang = LANGS[now().lang];
const saved = JSON.parse(localStorage.getItem("exotools.settings") ?? "{}");
if (saved.lang !== lang || localStorage.getItem("exotools.coverage") === null) {
  localStorage.clear();
  localStorage.setItem("exotools.settings", JSON.stringify({ zoom: 1, theme: "dark", lang }));
  localStorage.setItem("exotools.coverage", JSON.stringify(PLAN));
  localStorage.setItem("exotools.chat.name", DEVICE);
  localStorage.setItem("exotools.launches", "never");
  location.reload();
} else
  (async () => {
    await sleep(700);
    for (;;) {
      const n = now();
      if (LANGS[n.lang] !== lang) return location.reload();
      await show(n.shot);
      await sleep(now().i === n.i ? now().left + 20 : 0);
    }
  })();
