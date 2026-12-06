import { useCallback, useEffect, useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { MOBILE } from "./api";

const RELEASES = "https://github.com/jandiradmin/ExoTools/releases/latest";
const RECHECK_MS = 6 * 60 * 60 * 1000;

type State =
  | { s: "idle" }
  | { s: "checking" }
  | { s: "latest" }
  | { s: "available"; update: Update }
  | { s: "downloading"; update: Update; pct: number | null }
  | { s: "restarting" }
  | { s: "error"; msg: string };

async function openReleases() {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(RELEASES);
}

/**
 * Sidebar footer: version, "Check for updates", and the update panel.
 * Checks quietly on launch and every 6 hours; installs in place and restarts.
 * Not on phones: the App Store / Play Store updates them.
 */
export function UpdateBox() {
  const [st, setSt] = useState<State>({ s: "idle" });
  const [open, setOpen] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    if (manual) setSt({ s: "checking" });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check({ timeout: 20000 });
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
    if (MOBILE) return;
    const first = setTimeout(() => check(false), 4000);
    const every = setInterval(() => check(false), RECHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [check]);

  async function install(update: Update) {
    let total = 0;
    let got = 0;
    setSt({ s: "downloading", update, pct: null });
    try {
      await update.downloadAndInstall((ev) => {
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
  if (MOBILE) return <div className="sidebar-foot">{ver}</div>;

  const upd = st.s === "available" || st.s === "downloading" ? st.update : null;

  return (
    <div className="sidebar-foot upd">
      {ver}
      {upd ? (
        <button type="button" className="upd-badge" onClick={() => setOpen((o) => !o)}>
          Update to v{upd.version}
        </button>
      ) : (
        <button type="button" className="upd-link" disabled={st.s === "checking" || st.s === "restarting"} onClick={() => check(true)}>
          {st.s === "checking" ? "Checking…" : st.s === "latest" ? "Latest version ✓" : st.s === "restarting" ? "Restarting…" : "Check for updates"}
        </button>
      )}

      {open && (upd || st.s === "error") ? (
        <div className="upd-panel" role="dialog" aria-label="Update">
          {upd ? (
            <>
              <div className="upd-title">ExoTools v{upd.version} is available</div>
              <div className="muted small-text">You have v{__APP_VERSION__}.</div>
              {upd.body ? <div className="upd-notes">{upd.body}</div> : null}
            </>
          ) : (
            <>
              <div className="upd-title">Could not update</div>
              <div className="upd-notes muted">{st.s === "error" ? st.msg : ""}</div>
            </>
          )}
          {st.s === "downloading" ? (
            <div className="upd-progress">
              <div style={{ width: `${st.pct ?? 30}%` }} className={st.pct == null ? "indet" : ""} />
            </div>
          ) : null}
          <div className="upd-btns">
            {st.s === "available" ? (
              <button type="button" className="btn primary small" onClick={() => install(st.update)}>
                Update and restart
              </button>
            ) : null}
            {st.s === "downloading" ? <span className="muted small-text">Downloading{st.pct != null ? ` ${st.pct}%` : "…"}</span> : null}
            <button type="button" className="btn ghost small" onClick={() => openReleases().catch(() => {})}>
              Download
            </button>
            {st.s !== "downloading" ? (
              <button type="button" className="btn ghost small" onClick={() => setOpen(false)}>
                Later
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
