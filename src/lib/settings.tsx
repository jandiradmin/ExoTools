import { useEffect, useState } from "react";
import { LangSetting, setLang, t } from "./i18n";

/** App settings kept in localStorage: text size (page zoom) and color theme. */
export type Theme = "auto" | "light" | "dark";
export interface Settings {
  /** Page zoom, 0.8–1.5. */
  zoom: number;
  theme: Theme;
  lang: LangSetting;
}

const KEY = "exotools.settings";
const DEFAULTS: Settings = { zoom: 1, theme: "auto", lang: "auto" };
export const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5];

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      zoom: ZOOMS.includes(s.zoom) ? s.zoom : DEFAULTS.zoom,
      theme: ["auto", "light", "dark"].includes(s.theme) ? s.theme : DEFAULTS.theme,
      lang: ["auto", "en", "uk", "ru", "fr"].includes(s.lang) ? s.lang : DEFAULTS.lang,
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

const darkQuery = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

function resolveTheme(theme: Theme): "light" | "dark" {
  if (theme !== "auto") return theme;
  return darkQuery?.matches ? "dark" : "light";
}

// Auto follows the system: re-resolve when macOS / Windows switches between light and dark.
darkQuery?.addEventListener?.("change", () => {
  if (current.theme === "auto") document.documentElement.dataset.theme = resolveTheme("auto");
});

/** Apply settings to the page (and the native window's light/dark chrome). */
export async function applySettings(s: Settings) {
  setLang(s.lang);
  const root = document.documentElement;
  // Always an explicit light/dark value: WebKit does not reliably restyle the page when the attribute
  // only toggles a :not([data-theme]) selector inside a prefers-color-scheme media query.
  root.dataset.theme = resolveTheme(s.theme);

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

/** Current settings; re-renders the caller when they change (language, theme, size). */
export function useSettings(): Settings {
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
        {t("Settings")}
      </button>
      {open ? (
        <div className="upd-panel" role="dialog" aria-label={t("Settings")}>
          <div className="upd-title">{t("Settings")}</div>
          <div className="muted" style={{ fontSize: 12 }}>{t("Text size")}</div>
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
              {t("Reset")}
            </button>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>{t("Theme")}</div>
          <div className="upd-btns">
            {(["auto", "light", "dark"] as Theme[]).map((th) => (
              <button
                key={th}
                type="button"
                className={"btn" + (s.theme === th ? " primary" : "")}
                onClick={() => updateSettings({ theme: th })}
              >
                {th === "auto" ? t("Auto") : th === "light" ? t("Light") : t("Dark")}
              </button>
            ))}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {t("Language")}
          </div>
          <div className="upd-btns">
            {(
              [
                ["auto", t("Auto")],
                ["en", "English"],
                ["uk", "Українська"],
                ["ru", "Русский"],
                ["fr", "Français"],
              ] as [LangSetting, string][]
            ).map(([l, label]) => (
              <button
                key={l}
                type="button"
                className={"btn" + (s.lang === l ? " primary" : "")}
                onClick={() => updateSettings({ lang: l })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="upd-btns">
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t("Close")}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
