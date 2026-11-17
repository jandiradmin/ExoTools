import { FormEvent, useRef, useState } from "react";
import { api, cleanHost, errText, Family, Job, ms, PingEvent } from "../lib/api";
import { CopyButton, ErrorBox, Field, RttChart, RunButton, Stat, NumInput, HistoryBar, useHistory, ClearableInput } from "../lib/ui";

interface Line {
  seq: number;
  text: string;
  tone?: string;
}

export function PingTool() {
  const [host, setHost] = useState("");
  const history = useHistory("ping");
  const [mode, setMode] = useState<"icmp" | "tcp">("icmp");
  const [port, setPort] = useState(443);
  const [count, setCount] = useState(0);
  const [interval, setIntervalMs] = useState(1000);
  const [size, setSize] = useState(56);
  const [family, setFamily] = useState<Family>("any");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [samples, setSamples] = useState<(number | null)[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const job = useRef<Job | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const start = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    if (running) return;
    const target = cleanHost(override ?? host);
    if (!target) return;
    setHost(target);
    history.add(target);
    setError(null);
    setSamples([]);
    setLines([]);
    setTarget("");
    setRunning(true);
    const onEvent = (ev: PingEvent) => {
      if (ev.kind === "start") setTarget(ev.ip);
      else if (ev.kind === "reply") {
        setSamples((s) => [...s, ev.rttMs]);
        addLine({
          seq: ev.seq,
          text:
            mode === "tcp"
              ? `connected to ${ev.ip}: seq=${ev.seq} time=${ev.rttMs.toFixed(2)} ms`
              : `${ev.bytes} bytes from ${ev.ip}: icmp_seq=${ev.seq}${ev.ttl != null ? ` ttl=${ev.ttl}` : ""} time=${ev.rttMs.toFixed(2)} ms`,
        });
      } else if (ev.kind === "timeout") {
        setSamples((s) => [...s, null]);
        addLine({ seq: ev.seq, text: `Request timeout for seq ${ev.seq}`, tone: "bad" });
      } else if (ev.kind === "error") {
        setSamples((s) => [...s, null]);
        addLine({ seq: ev.seq, text: `seq ${ev.seq}: ${ev.message}`, tone: "warn" });
      }
    };
    const addLine = (l: Line) => {
      setLines((ls) => [...ls.slice(-499), l]);
      requestAnimationFrame(() => logRef.current?.scrollTo({ top: 1e9 }));
    };
    const j = api.ping({ host: target, family, count, intervalMs: interval, timeoutMs: 2000, size, mode, port }, onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      setRunning(false);
      job.current = null;
    }
  };

  const ok = samples.filter((v): v is number => v != null);
  const sent = samples.length;
  const loss = sent ? (100 * (sent - ok.length)) / sent : 0;
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  const min = ok.length ? Math.min(...ok) : null;
  const max = ok.length ? Math.max(...ok) : null;
  const stdev = avg != null ? Math.sqrt(ok.reduce((a, b) => a + (b - avg) ** 2, 0) / ok.length) : null;
  const jitter = ok.length > 1 ? ok.slice(1).reduce((a, v, i) => a + Math.abs(v - ok[i]), 0) / (ok.length - 1) : null;

  const report = () =>
    [
      `PING ${host} (${target}) ${mode.toUpperCase()}${mode === "tcp" ? ":" + port : ""}`,
      ...lines.map((l) => l.text),
      `--- ${host} ping statistics ---`,
      `${sent} packets transmitted, ${ok.length} received, ${loss.toFixed(1)}% packet loss`,
      `rtt min/avg/max/stddev/jitter = ${ms(min, 3)}/${ms(avg, 3)}/${ms(max, 3)}/${ms(stdev, 3)}/${ms(jitter, 3)} ms`,
    ].join("\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label="Host" grow>
          <ClearableInput value={host} onValue={setHost} placeholder="e.g. 1.1.1.1 or google.com" spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label="Mode">
          <select value={mode} onChange={(e) => setMode(e.target.value as "icmp" | "tcp")}>
            <option value="icmp">ICMP</option>
            <option value="tcp">TCP connect</option>
          </select>
        </Field>
        {mode === "tcp" ? (
          <Field label="Port">
            <NumInput value={port} onChange={setPort} min={1} max={65535} />
          </Field>
        ) : (
          <Field label="Size">
            <NumInput value={size} onChange={setSize} min={0} max={65000} />
          </Field>
        )}
        <Field label="Count (0 = ∞)">
          <NumInput value={count} onChange={setCount} min={0} />
        </Field>
        <Field label="Interval ms">
          <NumInput value={interval} onChange={setIntervalMs} min={100} step={100} />
        </Field>
        <Field label="IP">
          <select value={family} onChange={(e) => setFamily(e.target.value as Family)}>
            <option value="any">Auto</option>
            <option value="v4">IPv4</option>
            <option value="v6">IPv6</option>
          </select>
        </Field>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setHost(q); start(undefined, q); }} />
      <ErrorBox error={error} />

      <div className="stats">
        <Stat label="Sent" value={sent} />
        <Stat label="Received" value={ok.length} />
        <Stat label="Loss" value={loss.toFixed(1)} unit="%" tone={sent ? (loss === 0 ? "good" : loss < 20 ? "warn" : "bad") : ""} />
        <Stat label="Min" value={ms(min)} unit="ms" />
        <Stat label="Avg" value={ms(avg)} unit="ms" />
        <Stat label="Max" value={ms(max)} unit="ms" />
        <Stat label="StdDev" value={ms(stdev)} unit="ms" />
        <Stat label="Jitter" value={ms(jitter)} unit="ms" />
      </div>
      <div className="card">
        <div className="card-title">
          Round-trip time {target ? <span className="muted mono">→ {target}</span> : null}
          <CopyButton text={report} label="Copy report" />
        </div>
        <RttChart samples={samples} />
      </div>
      <div className="log mono" ref={logRef}>
        {lines.length === 0 ? <div className="muted">Press Start to begin pinging.</div> : null}
        {lines.map((l, i) => (
          <div key={i} className={l.tone}>
            {l.text}
          </div>
        ))}
      </div>
    </div>
  );
}
