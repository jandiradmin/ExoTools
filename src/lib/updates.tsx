import { useCallback, useEffect, useRef, useState, ReactNode } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { ANDROID, MOBILE } from "./api";
import { t, tx } from "./i18n";

const RELEASES = "https://github.com/jandiradmin/ExoTools/releases/latest";
const COFFEE = "https://buymeacoffee.com/exokey";
/* No donation link in App Store builds (iPhone/iPad here, Mac via VITE_APPSTORE): Apple 3.1.1 allows tips only through In-App Purchase. */
const SHOW_COFFEE = !(MOBILE && !ANDROID) && !import.meta.env.VITE_APPSTORE;

async function openCoffee() {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(COFFEE);
}
/* The developer's site with all Exo products; shown in every build, stores included. */
const PRODUCTS = "https://exokey.top";

function ProductsLink() {
  const open = async () => {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(PRODUCTS);
  };
  return (
    <button type="button" className="upd-link" title={PRODUCTS} onClick={() => void open()}>
      {t("All products: exokey.top")}
    </button>
  );
}
const LATEST_API = "https://api.github.com/repos/jandiradmin/ExoTools/releases/latest";
/* Android installs from an APK, so "update" = download the new APK; the system installer takes over. */

/** An available update: desktop has the Tauri updater object, Android a link to the new APK. */
type Upd = { version: string; body?: string | null; native?: Update; apk?: string };

/** 0.2.10 > 0.2.9 */
function newer(a: string, b: string) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

async function checkAndroid(): Promise<Upd | null> {
  const r = await fetch(LATEST_API, { headers: { Accept: "application/vnd.github+json" } });
  if (!r.ok) throw new Error(t("GitHub answered {status}", { status: r.status }));
  const j = (await r.json()) as { tag_name: string; body?: string; assets: { name: string; browser_download_url: string }[] };
  const version = j.tag_name.replace(/^v/, "");
  const apk = j.assets.find((a) => a.name.endsWith(".apk"))?.browser_download_url;
  if (!apk || !newer(version, __APP_VERSION__)) return null;
  // Release notes are Markdown; show them as plain text.
  const body = j.body?.replace(/\*\*|`/g, "").replace(/\r/g, "");
  return { version, body, apk };
}
const RECHECK_MS = 6 * 60 * 60 * 1000;

type State =
  | { s: "idle" }
  | { s: "checking" }
  | { s: "latest" }
  | { s: "available"; update: Upd }
  | { s: "downloading"; update: Upd; pct: number | null }
  | { s: "restarting" }
  | { s: "error"; msg: string };

async function openReleases() {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(RELEASES);
}

/**
 * Sidebar footer: version, "Check for updates", and the update panel.
 * Checks quietly on launch and every 6 hours; installs in place and restarts.
 * Android: finds a newer APK on GitHub and downloads it. iPhone: the App Store updates it.
 */
export function UpdateBox({ children }: { children?: ReactNode }) {
  const [st, setSt] = useState<State>({ s: "idle" });
  const [open, setOpen] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (manual) setSt({ s: "checking" });
    try {
      let update: Upd | null;
      if (ANDROID) update = await checkAndroid();
      else {
        const { check } = await import("@tauri-apps/plugin-updater");
        const native = await check({ timeout: 20000 });
        update = native ? { version: native.version, body: native.body, native } : null;
      }
      if (update) {
        setSt({ s: "available", update });
        if (manual) setOpen(true);
      } else if (manual) {
        setSt({ s: "latest" });
        setTimeout(() => setSt((p) => (p.s === "latest" ? { s: "idle" } : p)), 4000);
      }
    } catch (e) {
      if (manual) setSt({ s: "error", msg: String(e) });
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (MOBILE && !ANDROID) return;
    const first = setTimeout(() => check(false), 4000);
    const every = setInterval(() => check(false), RECHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [check]);

  async function install(update: Upd) {
    if (update.apk) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(update.apk).catch((e) => setSt({ s: "error", msg: String(e) }));
      setOpen(false);
      return;
    }
    const native = update.native!;
    let total = 0;
    let got = 0;
    setSt({ s: "downloading", update, pct: null });
    try {
      await native.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        else if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          setSt({ s: "downloading", update, pct: total ? Math.min(100, Math.round((got / total) * 100)) : null });
        }
      });
      setSt({ s: "restarting" });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (e) {
      setSt({ s: "error", msg: String(e) });
      setOpen(true);
    }
  }

  const ver = <span>v{__APP_VERSION__}</span>;
  if (MOBILE && !ANDROID)
    return (
      <div className="sidebar-foot upd">
        {ver}
        <ProductsLink />
        {children}
      </div>
    );

  const upd = st.s === "available" || st.s === "downloading" ? st.update : null;

  return (
    <div className="sidebar-foot upd">
      {ver}
      {upd ? (
        <button type="button" className="upd-badge" onClick={() => setOpen((o) => !o)}>
          {t("Update to v{version}", { version: upd.version })}
        </button>
      ) : (
        <button type="button" className="upd-link" disabled={st.s === "checking" || st.s === "restarting"} onClick={() => check(true)}>
          {st.s === "checking" ? t("Checking…") : st.s === "latest" ? t("Latest version ✓") : st.s === "restarting" ? t("Restarting…") : t("Check for updates")}
        </button>
      )}
      {SHOW_COFFEE ? (
        <button type="button" className="upd-link" onClick={() => void openCoffee()}>
          ☕ {t("Buy me a coffee")}
        </button>
      ) : null}
      <ProductsLink />
      {children}

      {open && (upd || st.s === "error") ? (
        <div className="upd-panel" role="dialog" aria-label={t("Update")}>
          {upd ? (
            <>
              <div className="upd-title">{t("ExoIPtools v{version} is available", { version: upd.version })}</div>
              <div className="muted small-text">{t("You have v{version}.", { version: __APP_VERSION__ })}</div>
              {upd.body ? <div className="upd-notes">{upd.body}</div> : null}
            </>
          ) : (
            <>
              <div className="upd-title">{t("Could not update")}</div>
              <div className="upd-notes muted">{st.s === "error" ? st.msg : ""}</div>
            </>
          )}
          {ANDROID && st.s === "available" ? (
            <div className="muted small-text">{t("The APK downloads in the browser; open it to install over this version.")}</div>
          ) : null}
          {st.s === "downloading" ? (
            <div className="upd-progress">
              <div style={{ width: `${st.pct ?? 30}%` }} className={st.pct == null ? "indet" : ""} />
            </div>
          ) : null}
          <div className="upd-btns">
            {st.s === "available" ? (
              <button type="button" className="btn primary small" onClick={() => install(st.update)}>
                {st.update.apk ? t("Download update") : t("Update and restart")}
              </button>
            ) : null}
            {st.s === "downloading" ? <span className="muted small-text">{st.pct != null ? t("Downloading {pct}%", { pct: st.pct }) : t("Downloading…")}</span> : null}
            <button type="button" className="btn ghost small" onClick={() => openReleases().catch(() => {})}>
              {tx("verb", "Download")}
            </button>
            {st.s !== "downloading" ? (
              <button type="button" className="btn ghost small" onClick={() => setOpen(false)}>
                {t("Later")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
