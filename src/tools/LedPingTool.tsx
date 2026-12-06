import { FormEvent, useMemo, useRef, useState } from "react";
import { api, cleanHost, errText, Family, Job, LedEvent } from "../lib/api";
import { ClearableInput, ErrorBox, Field, HistoryBar, NumInput, RunButton, Stat, useHistory } from "../lib/ui";

type Pattern = "blink" | "slow" | "fast" | "count" | "morse" | "solid";

const MORSE: Record<string, string> = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....", I: "..", J: ".---",
  K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-",
  U: "..-", V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
  "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-", "5": ".....", "6": "-....",
  "7": "--...", "8": "---..", "9": "----.",
};

/** Morse in the Latin alphabet; Cyrillic letters map to their usual Latin counterparts. */
const CYR: Record<string, string> = {
  А: "A", Б: "B", В: "W", Г: "G", Д: "D", Е: "E", Ж: "V", З: "Z", И: "I", Й: "J", К: "K", Л: "L", М: "M",
  Н: "N", О: "O", П: "P", Р: "R", С: "S", Т: "T", У: "U", Ф: "F", Х: "H", Ц: "C", Ы: "Y", Ь: "X", І: "I",
};

/** On/off durations (ms), alternating and starting with "on". */
function buildSteps(p: Pattern, count: number, text: string, unit: number): number[] {
  const seq: [boolean, number][] = [];
  const add = (on: boolean, ms: number) => {
    const last = seq[seq.length - 1];
    if (last && last[0] === on) last[1] += ms;
    else seq.push([on, ms]);
  };
  switch (p) {
    case "blink":
      add(true, 500), add(false, 500);
      break;
    case "slow":
      add(true, 1000), add(false, 1000);
      break;
    case "fast":
      add(true, 150), add(false, 150);
      break;
    case "solid":
      add(true, 1000);
      break;
    case "count":
      for (let i = 0; i < Math.max(1, count); i++) add(true, 300), add(false, 300);
      add(false, 1700);
      break;
    case "morse": {
      const words = text
        .toUpperCase()
        .split("")
        .map((c) => CYR[c] ?? c)
        .join("")
        .split(/\s+/)
        .filter(Boolean);
      words.forEach((w) => {
        [...w].forEach((ch) => {
          const code = MORSE[ch];
          if (!code) return;
          [...code].forEach((s) => {
            add(true, unit * (s === "-" ? 3 : 1));
            add(false, unit);
          });
          add(false, unit * 2); // letter gap = 3 units
        });
        add(false, unit * 4); // word gap = 7 units
      });
      break;
    }
  }
  if (!seq.length || !seq[0][0]) return [];
  if (seq[seq.length - 1][0]) add(false, 0); // keep on/off pairs even
  return seq.map(([, ms]) => Math.max(20, Math.round(ms)));
}

const PATTERNS: { id: Pattern; label: string }[] = [
  { id: "blink", label: "Blink (0.5 s)" },
  { id: "slow", label: "Slow (1 s)" },
  { id: "fast", label: "Fast (0.15 s)" },
  { id: "count", label: "Count N + pause" },
  { id: "morse", label: "Morse text" },
  { id: "solid", label: "Solid (constant traffic)" },
];

export function LedPingTool() {
  const [host, setHost] = useState("");
  const history = useHistory("ledping");
  const [pattern, setPattern] = useState<Pattern>("blink");
  const [count, setCount] = useState(3);
  const [text, setText] = useState("SOS");
  const [unit, setUnit] = useState(200);
  const [rate, setRate] = useState(50);
  const [size, setSize] = useState(1000);
  const [mode, setMode] = useState<"icmp" | "udp">("icmp");
  const [family, setFamily] = useState<Family>("any");
  const [repeat, setRepeat] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [led, setLed] = useState(false);
  const [step, setStep] = useState(-1);
  const [cycle, setCycle] = useState(0);
  const [sent, setSent] = useState(0);
  const [recv, setRecv] = useState<number | null>(null);
  const job = useRef<Job | null>(null);

  const steps = useMemo(() => buildSteps(pattern, count, text, unit), [pattern, count, text, unit]);
  const total = steps.reduce((a, b) => a + b, 0);

  const start = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    if (running) return;
    const t = cleanHost(override ?? host);
    if (!t) return;
    if (!steps.length) {
      setError("The pattern is empty: type letters or digits for Morse.");
      return;
    }
    setHost(t);
    history.add(t);
    setError(null);
    setTarget("");
    setSent(0);
    setRecv(null);
    setCycle(0);
    setRunning(true);
    const onEvent = (ev: LedEvent) => {
      if (ev.kind === "start") setTarget(ev.ip);
      else if (ev.kind === "led") {
        setLed(ev.on);
        setStep(ev.on || ev.step ? ev.step : -1);
        setCycle(ev.cycle);
      } else if (ev.kind === "stats") {
        setSent(ev.sent);
        setRecv(ev.received);
      }
    };
    const j = api.ledPing({ host: t, family, steps, rate, size, mode, port: 9, repeat }, onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      setRunning(false);
      setLed(false);
      setStep(-1);
      job.current = null;
    }
  };

  const lossy = recv != null && sent > 20 && recv < sent * 0.5;

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label="Host (device on the switch port)" grow>
          <ClearableInput value={host} onValue={setHost} placeholder="e.g. 192.168.1.50" spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label="Pattern">
          <select value={pattern} onChange={(e) => setPattern(e.target.value as Pattern)} disabled={running}>
            {PATTERNS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </Field>
        {pattern === "count" ? (
          <Field label="Blinks" hint="N blinks, then a pause: e.g. the port number">
            <NumInput value={count} onChange={setCount} min={1} max={48} />
          </Field>
        ) : null}
        {pattern === "morse" ? (
          <>
            <Field label="Text">
              <input value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} disabled={running} style={{ width: 110 }} />
            </Field>
            <Field label="Dot ms">
              <NumInput value={unit} onChange={setUnit} min={60} max={2000} step={20} />
            </Field>
          </>
        ) : null}
        <Field label="Rate" hint="Packets per second while the LED should be lit">
          <select value={rate} onChange={(e) => setRate(Number(e.target.value))} disabled={running}>
            {[10, 20, 50, 100, 200].map((r) => (
              <option key={r} value={r}>
                {r} pkt/s
              </option>
            ))}
          </select>
        </Field>
        <Field label="Mode" hint="ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked.">
          <select value={mode} onChange={(e) => setMode(e.target.value as "icmp" | "udp")} disabled={running}>
            <option value="icmp">ICMP echo</option>
            <option value="udp">UDP</option>
          </select>
        </Field>
        <Field label="Size">
          <NumInput value={size} onChange={setSize} min={0} max={1472} step={100} />
        </Field>
        <Field label="IP">
          <select value={family} onChange={(e) => setFamily(e.target.value as Family)} disabled={running}>
            <option value="any">Auto</option>
            <option value="v4">IPv4</option>
            <option value="v6">IPv6</option>
          </select>
        </Field>
        <label className="check-inline" title="Loop the pattern until Stop">
          <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} disabled={running} /> Repeat
        </label>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setHost(q); start(undefined, q); }} />
      <ErrorBox error={error} />

      <div className="card led-card">
        <div className={"led-big" + (led ? " on" : "")} aria-label={led ? "LED on" : "LED off"} />
        <div className="led-info">
          <div className="led-state">{running ? (led ? "Traffic: LED should be ON" : "Silence: LED should be OFF") : "Stopped"}</div>
          <div className="muted mono">{target ? `→ ${target}` : host ? `→ ${host}` : "Pick a device on the switch port"}</div>
          <div className="led-strip" title={`One cycle: ${(total / 1000).toFixed(1)} s`}>
            {steps.map((ms, i) => (
              <span
                key={i}
                className={(i % 2 === 0 ? "on" : "off") + (i === step && running ? " cur" : "")}
                style={{ flexGrow: ms }}
              />
            ))}
          </div>
          <div className="muted small-text">One cycle: {(total / 1000).toFixed(1)} s</div>
        </div>
      </div>

      <div className="stats">
        <Stat label="Sent" value={sent} />
        <Stat label="Replies" value={recv ?? "—"} tone={recv == null || !sent ? "" : lossy ? "bad" : "good"} />
        <Stat label="Cycles" value={cycle} />
      </div>
      {lossy ? (
        <div className="error">
          Few replies: the device may be off, block ICMP, or rate-limit it. The LED still blinks while packets reach the port; try UDP mode.
        </div>
      ) : null}

      <div className="card help-card">
        <div className="card-title">How it works</div>
        <ul>
          <li>
            The app sends packets to the device only while the pattern is "on". The <b>activity (ACT) LED</b> of the switch port the
            device is plugged into flickers or lights during traffic and goes dark in the pauses, so it blinks your pattern.
          </li>
          <li>
            The device must be <b>on, connected and recently seen</b> (ping it once). If the switch does not know its MAC, the traffic
            is flooded and every port blinks.
          </li>
          <li>
            Your own uplink port blinks too. Background traffic (Wi-Fi APs, cameras, PCs) adds noise: use <b>Count N</b> or <b>Slow</b>{" "}
            and a higher rate to make it stand out.
          </li>
          <li>
            Some managed switches show link speed, PoE or nothing on the LEDs; switch the LED mode to activity first. A port with
            nothing plugged in cannot be found this way.
          </li>
        </ul>
      </div>
    </div>
  );
}
