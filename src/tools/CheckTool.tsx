import { useRef, useState } from "react";
import { api, errText, HAS_WIFI, Job, openInBrowser, openTool } from "../lib/api";
import { clockOff, Facts, Finding, findings, Say, Step, stepsOf } from "../lib/netcheck";
import { CopyButton, ErrorBox, StopButton } from "../lib/ui";
import { t, tx } from "../lib/i18n";

/** Everything the check may show, in this order; what is still to come is grey. */
const ALL: [Step["id"], string][] = [
  ["link", "Network"],
  ["router", "Router"],
  ["internet", "Internet"],
  ["dns", "DNS (names of sites)"],
  ["web", "Web pages"],
  ["ipv6", "IPv6"],
];
const MARK = { good: "✓", warn: "!", bad: "✕", off: "–" };

// "open" alone means an open port elsewhere.
const say = (s: Say) => (s.text === "open" ? tx("check", s.text) : t(s.text, s.vars));

export function CheckTool() {
  const [facts, setFacts] = useState<Facts>({});
  const [state, setState] = useState<"idle" | "running" | "done" | "stopped">("idle");
  const [error, setError] = useState<string | null>(null);
  const job = useRef<Job | null>(null);
  const running = state === "running";

  const start = async () => {
    if (job.current) return;
    setError(null);
    setFacts({});
    setState("running");
    let whole = false;
    const j = api.netCheck((e) => {
      if (e.kind === "done") return;
      if (e.kind === "ipv6") whole = true;
      setFacts((f) => ({ ...f, [e.kind]: e, ...(e.kind === "web" ? { clock: clockOff(e.date, Date.now()) } : {}) }));
      // The signal matters only when the traffic goes over Wi-Fi.
      if (e.kind === "link" && HAS_WIFI && /wireless|wi-?fi|wlan/i.test(`${e.media} ${e.iface} ${e.dev}`))
        api
          .wifiNow()
          .then((w) => w && job.current === j && setFacts((f) => ({ ...f, rssi: w.rssi })))
          .catch(() => {});
    });
    job.current = j;
    try {
      await j.done;
      setState(whole ? "done" : "stopped");
    } catch (err) {
      setError(errText(err));
      setState("stopped");
    } finally {
      job.current = null;
    }
  };

  const steps = stepsOf(facts);
  const waiting = running ? ALL.filter(([id]) => !steps.some((s) => s.id === id)) : [];
  const found: Finding[] = state === "done" ? findings(facts) : [];
  const main = found[0];

  const report = () =>
    [
      `ExoIPtools · ${t("Internet check")} · ${new Date().toLocaleString()}`,
      "",
      ...(found.length ? found.flatMap((f) => [t(f.text, f.vars), `  ${say(f.advice)}`]) : [t("All is well: the internet works.")]),
      "",
      ...steps.map((s) => `${MARK[s.tone]} ${t(s.label)}: ${s.say.map(say).join(" · ")}`),
    ].join("\n");

  return (
    <div className="tool">
      <div className="toolbar">
        <h2>{t("Internet check")}</h2>
        <span className="spacer" />
        {state === "done" ? <CopyButton text={report} label={t("Copy report")} /> : null}
        {running ? (
          <StopButton onStop={() => job.current?.cancel()} />
        ) : (
          <button type="button" className="btn primary big" onClick={start}>
            {state === "idle" ? t("Check now") : t("Check again")}
          </button>
        )}
      </div>
      <ErrorBox error={error} />

      {state === "idle" ? (
        <div className="card">
          <div>{t("Checks step by step where the internet stops: your network, the router, the provider, DNS or web pages. Takes a few seconds.")}</div>
          <div className="muted check-note">{t("The check asks public servers of Cloudflare, Google, Apple and Wikipedia. Nothing about you or your network is sent to us.")}</div>
        </div>
      ) : (
        <div className={"card check-verdict " + (state === "done" ? (main?.tone ?? "good") : "")} aria-live="polite">
          {running ? <b>{t("Checking…")}</b> : null}
          {state === "stopped" ? <b>{t("The check was stopped.")}</b> : null}
          {state === "done" && !main ? (
            <>
              <b>{t("All is well: the internet works.")}</b>
              <div>
                {t("If something is still slow, run the speed test.")}{" "}
                <button type="button" className="linklike" onClick={() => openTool("speed", "")}>
                  {t("Speed test")}
                </button>
              </div>
            </>
          ) : null}
          {found.map((f) => (
            <div key={f.text} className="check-finding">
              <b>{t(f.text, f.vars)}</b>
              <div>{say(f.advice)}</div>
              {f.signIn ? (
                <button type="button" className="btn primary" onClick={() => openInBrowser("captive.apple.com")}>
                  {t("Open the sign-in page")}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {steps.length || running ? (
        <ul className="card check-steps">
          {steps.map((s) => (
            <li key={s.id}>
              <span className={"check-mark " + s.tone} aria-hidden="true">
                {MARK[s.tone]}
              </span>
              <span className="check-label">{t(s.label)}</span>
              <span className={"check-say" + (s.tone === "off" ? " muted" : "")}>{s.say.map(say).join(" · ")}</span>
            </li>
          ))}
          {waiting.map(([id, label]) => (
            <li key={id} className="muted">
              <span className="check-mark">
                <span className="spinner" />
              </span>
              <span className="check-label">{t(label)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
