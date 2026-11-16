import { ReactNode, useState } from "react";
import { copy } from "./api";

export function Field({ label, children, grow }: { label: string; children: ReactNode; grow?: boolean }) {
  return (
    <label className={"field" + (grow ? " grow" : "")}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function ErrorBox({ error }: { error?: string | null }) {
  if (!error) return null;
  return <div className="error">{error}</div>;
}

export function RunButton({
  running,
  onRun,
  onStop,
  label = "Start",
  disabled,
}: {
  running: boolean;
  onRun: () => void;
  onStop?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  if (running && onStop)
    return (
      <button type="button" className="btn stop" onClick={onStop}>
        Stop
      </button>
    );
  return (
    <button type="submit" className="btn primary" disabled={running || disabled} onClick={running ? undefined : onRun}>
      {running ? <span className="spinner" /> : null}
      {label}
    </button>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost small"
      onClick={async () => {
        await copy(text());
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function Stat({ label, value, unit, tone }: { label: string; value: ReactNode; unit?: string; tone?: string }) {
  return (
    <div className={"stat" + (tone ? " " + tone : "")}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
    </div>
  );
}

/** Tiny bar chart of RTT samples; null = lost packet. */
export function RttChart({ samples, height = 90 }: { samples: (number | null)[]; height?: number }) {
  const data = samples.slice(-120);
  const max = Math.max(1, ...data.map((v) => v ?? 0)) * 1.15;
  const w = 600;
  const bw = w / Math.max(60, data.length);
  return (
    <div className="chart-box">
    <span className="chart-label">{data.length ? `${max.toFixed(0)} ms` : ""}</span>
    <svg className="chart" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label="RTT chart">
      {data.map((v, i) =>
        v == null ? (
          <rect key={i} x={i * bw} y={0} width={Math.max(1, bw - 1)} height={height} className="bar-loss" />
        ) : (
          <rect
            key={i}
            x={i * bw}
            y={height - (v / max) * height}
            width={Math.max(1, bw - 1)}
            height={(v / max) * height}
            className="bar"
          />
        ),
      )}
    </svg>
    </div>
  );
}

export function LossBadge({ loss, sent }: { loss: number; sent: number }) {
  const tone = sent === 0 ? "" : loss === 0 ? "good" : loss < 20 ? "warn" : "bad";
  return <span className={"loss " + tone}>{sent === 0 ? "—" : loss.toFixed(loss < 10 && loss > 0 ? 1 : 0) + "%"}</span>;
}
