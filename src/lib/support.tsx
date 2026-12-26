import { useEffect, useState } from "react";
import { STORE } from "./api";
import { t } from "./i18n";
import { isTurn, neverAgain, tick } from "./launches";

export const COFFEE = "https://buymeacoffee.com/exokey";
const SPONSOR = "https://github.com/sponsors/jandiradmin";
/* No donation links in App Store builds (iPhone/iPad, and Mac via VITE_APPSTORE): Apple 3.1.1 allows tips only through In-App Purchase. */
export const DONATIONS = !STORE;

export async function openLink(url: string) {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

// Once per start of the app, whatever React does later.
const launch = DONATIONS && !import.meta.env.VITE_SHOTS ? tick() : 0;

/** Every tenth start: a small card in the corner that asks for support. It blocks nothing. */
export function SupportCard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!isTurn(launch)) return;
    const timer = setTimeout(() => setOpen(true), 3000);
    return () => clearTimeout(timer);
  }, []);
  if (!open) return null;
  const go = (url: string) => {
    void openLink(url);
    setOpen(false);
  };
  return (
    <aside className="support" role="dialog" aria-label={t("Support the project")}>
      <button type="button" className="support-close" onClick={() => setOpen(false)} aria-label={t("Close")}>
        ×
      </button>
      <div className="b">{t("Support the project")}</div>
      <p className="muted">{t("ExoIPtools is free and has no ads. If it is useful to you, you can support its development.")}</p>
      <div className="toolbar">
        <button type="button" className="btn small primary" onClick={() => go(COFFEE)}>
          ☕ {t("Buy me a coffee")}
        </button>
        <button type="button" className="btn small" onClick={() => go(SPONSOR)}>
          ♥ GitHub Sponsors
        </button>
      </div>
      <button
        type="button"
        className="upd-link"
        onClick={() => {
          neverAgain();
          setOpen(false);
        }}
      >
        {t("Do not ask again")}
      </button>
    </aside>
  );
}
