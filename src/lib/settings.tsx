import { useEffect, useState } from "react";

/** App settings kept in localStorage: text size (page zoom) and color theme. */
export type Theme = "auto" | "light" | "dark";
export interface Settings {
  /** Page zoom, 0.8–1.5. */
  zoom: number;
  theme: Theme;
}

const KEY = "exotools.settings";
const DEFAULTS: Settings = { zoom: 1, theme: "auto" };
export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5];

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      zoom: ZOOMS.includes(s.zoom) ? s.zoom : DEFAULTS.zoom,
      theme: ["auto", "light", "dark"].includes(s.theme) ? s.theme : DEFAULTS.theme,
    };
  } catch {
    return DEFAULTS;
  }
}

function store(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable */
  }
}

/** Apply settings to the page (and the native window's light/dark chrome). */
export async function applySettings(s: Settings) {
  const root = document.documentElement;
  if (s.theme === "auto") root.removeAttribute("data-theme");
  else root.dataset.theme = s.theme;

  // Prefer the webview's own zoom (like browser zoom: layout stays correct); fall back to CSS zoom.
  let zoomed = false;
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(s.zoom);
    zoomed = true;
  } catch {
    /* not in Tauri, or not supported on this platform */
  }
  root.style.setProperty("zoom", zoomed || s.zoom === 1 ? "" : String(s.zoom));

  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTheme(s.theme === "auto" ? null : s.theme);
  } catch {
    /* not in Tauri / mobile */
  }
}

let current = loadSettings();
const listeners = new Set<(s: Settings) => void>();

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  store(current);
  applySettings(current);
  listeners.forEach((l) => l(current));
}

function useSettings(): Settings {
  const [s, setS] = useState(current);
  useEffect(() => {
    listeners.add(setS);
    return () => void listeners.delete(setS);
  }, []);
  return s;
}

function stepZoom(dir: 1 | -1 | 0) {
  if (dir === 0) return updateSettings({ zoom: 1 });
  const i = ZOOMS.indexOf(current.zoom);
  const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? ZOOMS.indexOf(1) : i) + dir))];
  updateSettings({ zoom: next });
}

/** ⌘/Ctrl + = / − / 0 change the text size anywhere in the app. */
export function useZoomKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.key === "=" || e.key === "+") stepZoom(1);
      else if (e.key === "-" || e.key === "_") stepZoom(-1);
      else if (e.key === "0") stepZoom(0);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** "Settings" link in the sidebar with a small panel: text size and theme. */
export function SettingsBox() {
  const s = useSettings();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const pct = Math.round(s.zoom * 100);
  return (
    <>
      <button type="button" className="upd-link" onClick={() => setOpen((o) => !o)}>
        Settings
      </button>
      {open ? (
        <div className="upd-panel" role="dialog" aria-label="Settings">
          <div className="upd-title">Settings</div>
          <div className="muted" style={{ fontSize: 12 }}>Text size</div>
          <div className="upd-btns">
            <button type="button" className="btn" onClick={() => stepZoom(-1)} disabled={s.zoom <= ZOOMS[0]} title="⌘−">
              A−
            </button>
            <span className="mono" style={{ minWidth: 48, textAlign: "center" }}>
              {pct}%
            </span>
            <button type="button" className="btn" onClick={() => stepZoom(1)} disabled={s.zoom >= ZOOMS[ZOOMS.length - 1]} title="⌘+">
              A+
            </button>
            <button type="button" className="btn" onClick={() => stepZoom(0)} disabled={s.zoom === 1} title="⌘0">
              Reset
            </button>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>Theme</div>
          <div className="upd-btns">
            {(["auto", "light", "dark"] as Theme[]).map((t) => (
              <button
                key={t}
                type="button"
                className={"btn" + (s.theme === t ? " primary" : "")}
                onClick={() => updateSettings({ theme: t })}
              >
                {t === "auto" ? "Auto" : t === "light" ? "Light" : "Dark"}
              </button>
            ))}
          </div>
          <div className="upd-btns">
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
