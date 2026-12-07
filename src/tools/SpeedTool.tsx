import { useRef, useState } from "react";
import { api, errText, Job, SpeedEvent } from "../lib/api";
import { ErrorBox, StopButton } from "../lib/ui";
import { t } from "../lib/i18n";

type Phase = "idle" | "latency" | "download" | "upload" | "done";

function Gauge({ label, value, unit, active, max = 1000 }: { label: string; value: number | null; unit: string; active: boolean; max?: number }) {
  // Log scale so 5 Mbps and 900 Mbps both read well.
  const frac = value == null ? 0 : Math.min(1, Math.log10(1 + value) / Math.log10(1 + max));
  const r = 54;
  const c = Math.PI * r * 1.5; // 270° arc
  return (
    <div className={"gauge" + (active ? " active" : "")}>
      <svg viewBox="0 0 140 120">
        <circle cx="70" cy="70" r={r} className="gauge-bg" strokeDasharray={`${c} 999`} transform="rotate(135 70 70)" />
        <circle cx="70" cy="70" r={r} className="gauge-fg" strokeDasharray={`${c * frac} 999`} transform="rotate(135 70 70)" />
        <text x="70" y="70" textAnchor="middle" className="gauge-value">
          {value == null ? "—" : value >= 100 ? value.toFixed(0) : value.toFixed(1)}
        </text>
        <text x="70" y="90" textAnchor="middle" className="gauge-unit">
          {unit}
        </text>
      </svg>
      <div className="gauge-label">{label}</div>
    </div>
  );
}

export function SpeedTool() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [server, setServer] = useState<{ colo: string; city: string; clientIp: string; isp: string } | null>(null);
  const [ping, setPing] = useState<number | null>(null);
  const [jitter, setJitter] = useState<number | null>(null);
  const [down, setDown] = useState<number | null>(null);
  const [up, setUp] = useState<number | null>(null);
  const [series, setSeries] = useState<{ phase: string; mbps: number; t: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const job = useRef<Job | null>(null);
  const running = phase !== "idle" && phase !== "done";

  const start = async () => {
    setError(null);
    setServer(null);
    setPing(null);
    setJitter(null);
    setDown(null);
    setUp(null);
    setSeries([]);
    setPhase("latency");
    const samples: number[] = [];
    const onEvent = (e: SpeedEvent) => {
      switch (e.kind) {
        case "server":
          setServer(e);
          break;
        case "latency":
          samples.push(e.sampleMs);
          setPing(Math.min(...samples));
          break;
        case "latencyDone":
          setPing(e.pingMs);
          setJitter(e.jitterMs);
          setPhase("download");
          break;
        case "progress":
          setPhase(e.phase);
          (e.phase === "download" ? setDown : setUp)(e.mbps);
          setSeries((s) => [...s, { phase: e.phase, mbps: e.mbps, t: e.elapsed }]);
          break;
        case "phaseDone":
          (e.phase === "download" ? setDown : setUp)(e.mbps);
          break;
        case "error":
          setError(e.message);
          break;
      }
    };
    const j = api.speedtest(onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      setPhase("done");
      job.current = null;
    }
  };

  const max = Math.max(10, ...series.map((s) => s.mbps)) * 1.1;
  const line = (ph: string) => {
    const pts = series.filter((s) => s.phase === ph);
    return pts.map((p) => `${(p.t / 10) * 600},${120 - (p.mbps / max) * 115}`).join(" ");
  };

  return (
    <div className="tool">
      <div className="toolbar">
        <h2>{t("Speed test")}</h2>
        <span className="muted">{t("Cloudflare edge · 4 parallel streams · 10 s per direction")}</span>
        <span className="spacer" />
        {running ? (
          <StopButton onStop={() => job.current?.cancel()} />
        ) : (
          <button className="btn primary big" onClick={start}>
            {phase === "done" ? t("Run again") : t("Start test")}
          </button>
        )}
      </div>
      <ErrorBox error={error} />

      <div className="gauges">
        <Gauge label={t("Ping")} value={ping} unit="ms" active={phase === "latency"} max={300} />
        <Gauge label={t("Jitter")} value={jitter} unit="ms" active={phase === "latency"} max={100} />
        <Gauge label={t("Download")} value={down} unit="Mbps" active={phase === "download"} />
        <Gauge label={t("Upload")} value={up} unit="Mbps" active={phase === "upload"} />
      </div>

      <div className="card">
        <div className="card-title">
          {t("Throughput")}
          <span className="legend">
            <i className="dl" /> {t("download")} <i className="ul" /> {t("upload")}
          </span>
        </div>
        <div className="chart-box">
        <span className="chart-label">{series.length ? `${max.toFixed(0)} Mbps` : ""}</span>
        <svg className="chart" viewBox="0 0 600 120" preserveAspectRatio="none">
          <polyline points={line("download")} className="line dl" />
          <polyline points={line("upload")} className="line ul" />
        </svg>
        </div>
      </div>

      {server ? (
        <div className="card">
          <dl className="kv">
            <dt>{t("Server")}</dt>
            <dd>
              Cloudflare {server.colo} {server.city ? `(${server.city})` : ""}
            </dd>
            <dt>{t("Your IP")}</dt>
            <dd className="mono">{server.clientIp}</dd>
            <dt>{t("Provider")}</dt>
            <dd>{server.isp}</dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}
