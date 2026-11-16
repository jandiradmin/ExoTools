import { KeyboardEvent, ReactNode, useEffect, useState } from "react";
import { copy } from "./api";

export function Field({ label, children, grow, hint }: { label: string; children: ReactNode; grow?: boolean; hint?: string }) {
  return (
    <label className={"field" + (grow ? " grow" : "")} title={hint}>
      <span>
        {label}
        {hint ? <span className="hint-mark">?</span> : null}
      </span>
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

/**
 * Number input that can be cleared and retyped freely (no stuck leading zero,
 * no browser step validation). The value is clamped when the field loses focus;
 * Arrow Up/Down change it by `step`.
 */
export function NumInput({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  title,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  title?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const commit = (raw: string) => {
    const v = raw === "" ? min : clamp(parseInt(raw, 10));
    setText(String(v));
    onChange(v);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const base = text === "" ? value : parseInt(text, 10);
    commit(String(clamp(base + (e.key === "ArrowUp" ? step : -step))));
  };
  return (
    <input
      className="num mono"
      inputMode="numeric"
      value={text}
      title={title ?? `${min}–${max}`}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        setText(digits);
        if (digits !== "") {
          const v = parseInt(digits, 10);
          if (v >= min && v <= max) onChange(v);
        }
      }}
      onBlur={() => commit(text)}
      onKeyDown={onKey}
    />
  );
}

const HISTORY_MAX = 10;

/** Last-N query history for one tool, persisted in localStorage. */
export function useHistory(key: string) {
  const storageKey = "exotools.history." + key;
  const [items, setItems] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, HISTORY_MAX) : [];
    } catch {
      return [];
    }
  });
  const save = (next: string[]) => {
    setItems(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  return {
    items,
    add: (q: string) => q && save([q, ...items.filter((x) => x !== q)].slice(0, HISTORY_MAX)),
    remove: (q: string) => save(items.filter((x) => x !== q)),
    clear: () => save([]),
    listId: "hist-" + key,
  };
}

export function HistoryBar({ history, onPick }: { history: ReturnType<typeof useHistory>; onPick: (q: string) => void }) {
  if (!history.items.length) return null;
  return (
    <div className="history">
      <span className="muted">Recent:</span>
      {history.items.map((q) => (
        <span key={q} className="chip">
          <button type="button" className="chip-main mono" onClick={() => onPick(q)} title="Run again">
            {q}
          </button>
          <button type="button" className="chip-x" onClick={() => history.remove(q)} title="Remove from history">
            ×
          </button>
        </span>
      ))}
      <button type="button" className="btn ghost small" onClick={history.clear}>
        Clear
      </button>
      <datalist id={history.listId}>
        {history.items.map((q) => (
          <option key={q} value={q} />
        ))}
      </datalist>
    </div>
  );
}
