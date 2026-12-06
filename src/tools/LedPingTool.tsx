import { FormEvent, useMemo, useRef, useState } from "react";
import {
  api,
  cleanHost,
  errText,
  Family,
  Job,
  LedEvent,
  MtPorts,
} from "../lib/api";
import {
  ClearableInput,
  ErrorBox,
  Field,
  HistoryBar,
  NumInput,
  RunButton,
  Stat,
  useHistory,
} from "../lib/ui";

type Pattern = "blink" | "slow" | "fast" | "count" | "morse" | "solid";

const MORSE: Record<string, string> = {
  A: ".-",
  B: "-...",
  C: "-.-.",
  D: "-..",
  E: ".",
  F: "..-.",
  G: "--.",
  H: "....",
  I: "..",
  J: ".---",
  K: "-.-",
  L: ".-..",
  M: "--",
  N: "-.",
  O: "---",
  P: ".--.",
  Q: "--.-",
  R: ".-.",
  S: "...",
  T: "-",
  U: "..-",
  V: "...-",
  W: ".--",
  X: "-..-",
  Y: "-.--",
  Z: "--..",
  "0": "-----",
  "1": ".----",
  "2": "..---",
  "3": "...--",
  "4": "....-",
  "5": ".....",
  "6": "-....",
  "7": "--...",
  "8": "---..",
  "9": "----.",
};

/** Morse in the Latin alphabet; Cyrillic letters map to their usual Latin counterparts. */
const CYR: Record<string, string> = {
  А: "A",
  Б: "B",
  В: "W",
  Г: "G",
  Д: "D",
  Е: "E",
  Ж: "V",
  З: "Z",
  И: "I",
  Й: "J",
  К: "K",
  Л: "L",
  М: "M",
  Н: "N",
  О: "O",
  П: "P",
  Р: "R",
  С: "S",
  Т: "T",
  У: "U",
  Ф: "F",
  Х: "H",
  Ц: "C",
  Ы: "Y",
  Ь: "X",
  І: "I",
};

/** On/off durations (ms), alternating and starting with "on". */
function buildSteps(
  p: Pattern,
  count: number,
  text: string,
  unit: number,
): number[] {
  const seq: [boolean, number][] = [];
  const add = (on: boolean, ms: number) => {
    const last = seq[seq.length - 1];
    if (last && last[0] === on) last[1] += ms;
    else seq.push([on, ms]);
  };
  switch (p) {
    case "blink":
      (add(true, 500), add(false, 500));
      break;
    case "slow":
      (add(true, 1000), add(false, 1000));
      break;
    case "fast":
      (add(true, 150), add(false, 150));
      break;
    case "solid":
      add(true, 1000);
      break;
    case "count":
      for (let i = 0; i < Math.max(1, count); i++)
        (add(true, 300), add(false, 300));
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

type Method = "traffic" | "mt-blink" | "mt-link" | "snmp";

const METHODS: { id: Method; label: string }[] = [
  { id: "traffic", label: "Traffic (any switch)" },
  { id: "mt-blink", label: "MikroTik: LED blink" },
  { id: "mt-link", label: "MikroTik: port off/on" },
  { id: "snmp", label: "SNMP: port off/on (Cisco, TP-Link, D-Link…)" },
];

const saved = (k: string, d: string) => {
  try {
    return localStorage.getItem("exotools.led." + k) ?? d;
  } catch {
    return d;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem("exotools.led." + k, v);
  } catch {
    /* storage unavailable */
  }
};

export function LedPingTool() {
  const [method, setMethod] = useState<Method>(
    () => saved("method", "traffic") as Method,
  );
  const [tempo, setTempo] = useState(1);
  const [router, setRouter] = useState(() => saved("router", ""));
  const [user, setUser] = useState(() => saved("user", "admin"));
  const [password, setPassword] = useState("");
  const [snmpVer, setSnmpVer] = useState<"2c" | "1">(() =>
    saved("snmpver", "2c") === "1" ? "1" : "2c",
  );
  const [community, setCommunity] = useState("public");
  const [writeCommunity, setWriteCommunity] = useState("private");
  const [mtPort, setMtPort] = useState("");
  const [mt, setMt] = useState<MtPorts | null>(null);
  const [finding, setFinding] = useState(false);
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

  const mtMode = method !== "traffic";
  const isSnmp = method === "snmp";
  const isLink = method === "mt-link" || isSnmp;
  const portName = (id: string) =>
    mt?.ports.find((p) => p.id === id)?.name ?? id;
  // Port off/on: a copper link needs ~2–3 s to come back, so every step is at least 3 s.
  const steps = useMemo(
    () =>
      method === "mt-blink"
        ? [1000, 0]
        : buildSteps(pattern, count, text, unit).map((ms) =>
            isLink ? Math.max(3000, ms * tempo) : ms * tempo,
          ),
    [pattern, count, text, unit, tempo, method, isLink],
  );
  const login = () => ({ router: cleanHost(router), user, password });

  const findPort = async () => {
    if (!router.trim()) {
      setError(
        isSnmp
          ? "Type the switch address."
          : "Type the router address (e.g. 192.168.88.1).",
      );
      return;
    }
    setError(null);
    setFinding(true);
    save("router", router.trim());
    save("user", user);
    save("snmpver", snmpVer);
    try {
      const r = isSnmp
        ? await api.snmpPorts(
            { switch: cleanHost(router), community, version: snmpVer },
            cleanHost(host),
          )
        : await api.mtPorts(login(), cleanHost(host));
      setMt(r);
      const ids = r.ports.map((p) => p.id);
      if (r.found) setMtPort(r.found);
      else if ((!mtPort || !ids.includes(mtPort)) && r.ports.length)
        setMtPort(r.ports.find((p) => p.id !== r.own)?.id ?? r.ports[0].id);
      if (host.trim() && !r.found)
        setError(
          r.mac
            ? `${cleanHost(host)} (${r.mac}) is not in the switch's MAC table: it may be behind another switch, or idle. Ping it and try again, or pick the port by hand.`
            : `No MAC address for ${cleanHost(host)}: ping it first, or pick the port by hand.`,
        );
    } catch (err) {
      setError(errText(err));
    } finally {
      setFinding(false);
    }
  };
  const total = steps.reduce((a, b) => a + b, 0);

  const start = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    if (running) return;
    const t = cleanHost(override ?? host);
    if (mtMode) {
      if (!mtPort) {
        setError("Press “Find port” or pick a port first.");
        return;
      }
      if (t) history.add(t);
      setError(null);
      setTarget("");
      setSent(0);
      setRecv(null);
      setCycle(0);
      setRunning(true);
      save("router", router.trim());
      save("user", user);
      const onEv = (ev: LedEvent) => {
        if (ev.kind === "start") setTarget(ev.ip);
        else if (ev.kind === "led") {
          setLed(ev.on);
          setStep(ev.on || ev.step ? ev.step : -1);
          setCycle(ev.cycle);
        } else if (ev.kind === "stats") setCycle(ev.sent);
      };
      const j = isSnmp
        ? api.snmpBlink(
            {
              login: {
                switch: cleanHost(router),
                community: writeCommunity || community,
                version: snmpVer,
              },
              port: mtPort,
              portName: portName(mtPort),
              steps,
              repeat,
              own: mt?.own ?? null,
            },
            onEv,
          )
        : api.mtBlink(
            {
              login: login(),
              port: mtPort,
              method: method === "mt-link" ? "link" : "blink",
              steps,
              repeat,
              own: mt?.own ?? null,
            },
            onEv,
          );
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
      return;
    }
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
    const j = api.ledPing(
      { host: t, family, steps, rate, size, mode, port: 9, repeat },
      onEvent,
    );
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
        <Field
          label="Method"
          hint="Traffic works on any switch. MikroTik methods log in to the router (API, port 8728). SNMP works on most managed switches (v1/v2c; port off/on needs a write community)."
        >
          <select
            value={method}
            onChange={(e) => {
              setMethod(e.target.value as Method);
              save("method", e.target.value);
            }}
            disabled={running}
          >
            {METHODS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={
            mtMode
              ? "Device (optional: finds its port)"
              : "Host (device on the switch port)"
          }
          grow
        >
          <ClearableInput
            value={host}
            onValue={setHost}
            placeholder="e.g. 192.168.1.50"
            spellCheck={false}
            data-main
            list={history.listId}
          />
        </Field>
        {method === "mt-blink" ? null : (
          <>
            <Field label="Pattern">
              <select
                value={pattern}
                onChange={(e) => setPattern(e.target.value as Pattern)}
                disabled={running}
              >
                {PATTERNS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
            {pattern === "count" ? (
              <Field
                label="Blinks"
                hint="N blinks, then a pause: e.g. the port number"
              >
                <NumInput value={count} onChange={setCount} min={1} max={48} />
              </Field>
            ) : null}
            {pattern === "morse" ? (
              <>
                <Field label="Text">
                  <input
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    spellCheck={false}
                    disabled={running}
                    style={{ width: 110 }}
                  />
                </Field>
                <Field label="Dot ms">
                  <NumInput
                    value={unit}
                    onChange={setUnit}
                    min={60}
                    max={2000}
                    step={20}
                  />
                </Field>
              </>
            ) : null}
            <Field
              label="Tempo"
              hint="Stretch the pattern for LEDs that update slowly (e.g. once a second)"
            >
              <select
                value={tempo}
                onChange={(e) => setTempo(Number(e.target.value))}
                disabled={running}
              >
                {[1, 2, 4, 8].map((t) => (
                  <option key={t} value={t}>
                    ×{t}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {mtMode ? null : (
          <>
            <Field
              label="Rate"
              hint="Packets per second while the LED should be lit"
            >
              <select
                value={rate}
                onChange={(e) => setRate(Number(e.target.value))}
                disabled={running}
              >
                {[10, 20, 50, 100, 200].map((r) => (
                  <option key={r} value={r}>
                    {r} pkt/s
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Mode"
              hint="ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked."
            >
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "icmp" | "udp")}
                disabled={running}
              >
                <option value="icmp">ICMP echo</option>
                <option value="udp">UDP</option>
              </select>
            </Field>
            <Field label="Size">
              <NumInput
                value={size}
                onChange={setSize}
                min={0}
                max={1472}
                step={100}
              />
            </Field>
            <Field label="IP">
              <select
                value={family}
                onChange={(e) => setFamily(e.target.value as Family)}
                disabled={running}
              >
                <option value="any">Auto</option>
                <option value="v4">IPv4</option>
                <option value="v6">IPv6</option>
              </select>
            </Field>
          </>
        )}
        <label className="check-inline" title="Loop the pattern until Stop">
          <input
            type="checkbox"
            checked={repeat}
            onChange={(e) => setRepeat(e.target.checked)}
            disabled={running}
          />{" "}
          Repeat
        </label>
        <RunButton
          running={running}
          onRun={() => {}}
          onStop={() => job.current?.cancel()}
        />
      </form>
      {mtMode ? (
        <div className="toolbar form">
          <Field label={isSnmp ? "Switch" : "Router"}>
            <input
              value={router}
              onChange={(e) => setRouter(e.target.value)}
              placeholder="192.168.88.1"
              spellCheck={false}
              disabled={running}
              style={{ width: 140 }}
            />
          </Field>
          {isSnmp ? (
            <>
              <Field label="SNMP">
                <select
                  value={snmpVer}
                  onChange={(e) => setSnmpVer(e.target.value as "2c" | "1")}
                  disabled={running}
                >
                  <option value="2c">v2c</option>
                  <option value="1">v1</option>
                </select>
              </Field>
              <Field
                label="Read community"
                hint="Not saved: kept only while the app is open"
              >
                <input
                  type="password"
                  value={community}
                  onChange={(e) => setCommunity(e.target.value)}
                  disabled={running}
                  style={{ width: 110 }}
                />
              </Field>
              <Field
                label="Write community"
                hint="Needed to switch the port off/on. Not saved."
              >
                <input
                  type="password"
                  value={writeCommunity}
                  onChange={(e) => setWriteCommunity(e.target.value)}
                  disabled={running}
                  style={{ width: 110 }}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="User">
                <input
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="off"
                  disabled={running}
                  style={{ width: 100 }}
                />
              </Field>
              <Field
                label="Password"
                hint="Not saved: kept only while the app is open"
              >
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={running}
                  style={{ width: 120 }}
                />
              </Field>
            </>
          )}
          <button
            type="button"
            className="btn"
            onClick={findPort}
            disabled={running || finding}
          >
            {finding ? <span className="spinner" /> : null}
            {host.trim() ? "Find port" : "Load ports"}
          </button>
          <Field label="Port">
            <select
              value={mtPort}
              onChange={(e) => setMtPort(e.target.value)}
              disabled={running || !mt}
            >
              {!mt ? <option value="">—</option> : null}
              {mt?.ports.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.comment ? ` (${p.comment})` : ""}
                  {p.id === mt.found ? " ← device" : ""}
                  {p.id === mt.own ? " ← this computer" : ""}
                  {p.disabled ? " [disabled]" : p.running ? "" : " [no link]"}
                </option>
              ))}
            </select>
          </Field>
          {mt ? (
            <span className="muted small-text">
              {mt.identity}
              {mt.found
                ? ` · ${cleanHost(host)} (${mt.mac}) is on ${portName(mt.found)}`
                : ""}
            </span>
          ) : null}
        </div>
      ) : null}
      {isLink ? (
        <div className="error">
          Port off/on disconnects the device on{" "}
          {mtPort ? portName(mtPort) : "that port"} during the “off” steps.
          Every step lasts at least 3 s; the port is switched back on when you
          press Stop.
        </div>
      ) : null}
      <HistoryBar
        history={history}
        onPick={(q) => {
          setHost(q);
          start(undefined, q);
        }}
      />
      <ErrorBox error={error} />

      <div className="card led-card">
        <div
          className={"led-big" + (led ? " on" : "")}
          aria-label={led ? "LED on" : "LED off"}
        />
        <div className="led-info">
          <div className="led-state">
            {!running
              ? "Stopped"
              : method === "mt-blink"
                ? "The router is blinking the port LED"
                : isLink
                  ? led
                    ? "Port ON: link LED should be lit"
                    : "Port OFF: link LED should be dark"
                  : led
                    ? "Traffic: LED should be ON"
                    : "Silence: LED should be OFF"}
          </div>
          <div className="muted mono">
            {target
              ? `→ ${target}`
              : host
                ? `→ ${host}`
                : "Pick a device on the switch port"}
          </div>
          <div
            className="led-strip"
            title={`One cycle: ${(total / 1000).toFixed(1)} s`}
          >
            {steps.map((ms, i) => (
              <span
                key={i}
                className={
                  (i % 2 === 0 ? "on" : "off") +
                  (i === step && running ? " cur" : "")
                }
                style={{ flexGrow: ms }}
              />
            ))}
          </div>
          <div className="muted small-text">
            One cycle: {(total / 1000).toFixed(1)} s
          </div>
        </div>
      </div>

      <div className="stats">
        {mtMode ? null : (
          <>
            <Stat label="Sent" value={sent} />
            <Stat
              label="Replies"
              value={recv ?? "—"}
              tone={recv == null || !sent ? "" : lossy ? "bad" : "good"}
            />
          </>
        )}
        <Stat label="Cycles" value={cycle} />
      </div>
      {lossy ? (
        <div className="error">
          Few replies: the device may be off, block ICMP, or rate-limit it. The
          LED still blinks while packets reach the port; try UDP mode.
        </div>
      ) : null}

      <div className="card help-card">
        <div className="card-title">How it works</div>
        <ul>
          <li>
            The app sends packets to the device only while the pattern is "on".
            The <b>activity (ACT) LED</b> of the switch port the device is
            plugged into flickers or lights during traffic and goes dark in the
            pauses, so it blinks your pattern.
          </li>
          <li>
            The device must be <b>on, connected and recently seen</b> (ping it
            once). If the switch does not know its MAC, the traffic is flooded
            and every port blinks.
          </li>
          <li>
            Your own uplink port blinks too. Background traffic (Wi-Fi APs,
            cameras, PCs) adds noise: use <b>Count N</b> or <b>Slow</b> and a
            higher rate to make it stand out.
          </li>
          <li>
            Managed switches: <b>SNMP</b> finds the port in the switch's MAC
            table and switches it off/on with the write community (most brands;
            turn SNMP on in the switch's web UI). The <b>MikroTik</b> methods
            log in to the router and find the port by the device's MAC. “LED
            blink” flashes the port LED without cutting the link; “port off/on”
            switches the link itself, which every LED shows.
          </li>
          <li>
            Some managed switches show link speed, PoE or nothing on the LEDs;
            switch the LED mode to activity first. A port with nothing plugged
            in cannot be found this way.
          </li>
        </ul>
      </div>
    </div>
  );
}
