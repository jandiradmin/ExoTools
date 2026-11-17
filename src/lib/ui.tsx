import { InputHTMLAttributes, KeyboardEvent, ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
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
  if (running && onStop) return <StopButton onStop={onStop} />;
  return (
    <button type="submit" className="btn primary" disabled={running || disabled} onClick={running ? undefined : onRun}>
      {running ? <span className="spinner" /> : null}
      {label}
    </button>
  );
}

/** Stop button that also reacts to Esc while its tool is the visible one. */
export function StopButton({ onStop }: { onStop: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const cb = useRef(onStop);
  cb.current = onStop;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Hidden tool panels have no layout box (offsetParent === null) — ignore them.
      if (e.key === "Escape" && ref.current?.offsetParent) {
        e.preventDefault();
        cb.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <button ref={ref} type="button" className="btn stop" onClick={onStop} title="Stop (Esc)">
      Stop
    </button>
  );
}

/** Text input with a × button that clears it and keeps focus in the field. */
export function ClearableInput({
  value,
  onValue,
  ...rest
}: { value: string; onValue: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <span className="clearable">
      <input ref={ref} value={value} onChange={(e) => onValue(e.target.value)} {...rest} />
      {value ? (
        <button
          type="button"
          className="clear-x"
          tabIndex={-1}
          title="Clear"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onValue("");
            ref.current?.focus();
          }}
        >
          ×
        </button>
      ) : null}
    </span>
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

const HISTORY_MAX = 15;
const HISTORY_KEY = "exotools.history";

/** One query history shared by every tool (hosts, IPs, domains), persisted in localStorage. */
const historyStore = (() => {
  const load = (k: string): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(k) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  let items = load(HISTORY_KEY);
  // One-time merge of the old per-tool lists ("exotools.history.<tool>").
  try {
    const old = Object.keys(localStorage).filter((k) => k.startsWith(HISTORY_KEY + "."));
    if (old.length) {
      for (const k of old) {
        items = [...items, ...load(k).filter((x) => !items.includes(x))];
        localStorage.removeItem(k);
      }
      items = items.slice(0, HISTORY_MAX);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
    }
  } catch {
    /* storage unavailable */
  }
  const subs = new Set<() => void>();
  return {
    get: () => items,
    subscribe: (f: () => void) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    set: (next: string[]) => {
      items = next.slice(0, HISTORY_MAX);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
      } catch {
        /* storage unavailable */
      }
      subs.forEach((f) => f());
    },
  };
})();

export function useHistory(_tool?: string) {
  const items = useSyncExternalStore(historyStore.subscribe, historyStore.get);
  return {
    items,
    add: (q: string) => q && historyStore.set([q, ...historyStore.get().filter((x) => x !== q)]),
    remove: (q: string) => historyStore.set(historyStore.get().filter((x) => x !== q)),
    clear: () => historyStore.set([]),
    listId: "hist-shared",
  };
}

export function HistoryBar({ history, onPick }: { history: ReturnType<typeof useHistory>; onPick: (q: string) => void }) {
  if (!history.items.length || import.meta.env.VITE_SHOTS) return null;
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
