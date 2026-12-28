import { FormEvent, useMemo, useState } from "react";
import {
  api,
  cleanHost,
  errText,
  Family,
  LedEvent,
  MtPorts,
} from "../lib/api";
import {
  ClearableInput,
  DnsServerField,
  useDnsServer,
  ErrorBox,
  Field,
  HistoryBar,
  NumInput,
  RunButton,
  Stat,
  useHistory,
  useJob,
  thisDevice,
} from "../lib/ui";
import { t } from "../lib/i18n";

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
  const dns = useDnsServer();
  const [repeat, setRepeat] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [led, setLed] = useState(false);
  const [step, setStep] = useState(-1);
  const [cycle, setCycle] = useState(0);
  const [sent, setSent] = useState(0);
  const [recv, setRecv] = useState<number | null>(null);
  const [job, clear] = useJob();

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
          ? t("Type the switch address.")
          : t("Type the router address (e.g. 192.168.88.1)."),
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
            ? t(
                "{host} ({mac}) is not in the switch's MAC table: it may be behind another switch, or idle. Ping it and try again, or pick the port by hand.",
                { host: cleanHost(host), mac: r.mac },
              )
            : t(
                "No MAC address for {host}: ping it first, or pick the port by hand.",
                { host: cleanHost(host) },
              ),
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
    // A port of a real switch is being blinked: only Stop ends that.
    if (running && mtMode) return;
    const h = cleanHost(override ?? host);
    if (mtMode) {
      if (!mtPort) {
        setError(t("Press “Find port” or pick a port first."));
        return;
      }
      if (h) history.add(h);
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
    if (!h) return;
    if (!steps.length) {
      setError(t("The pattern is empty: type letters or digits for Morse."));
      return;
    }
    setHost(h);
    history.add(h);
    if (!(await clear())) return;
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
      { host: h, family, dns: dns.take(), steps, rate, size, mode, port: 9, repeat },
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
          label={t("Method")}
          hint={t(
            "Traffic works on any switch. MikroTik methods log in to the router (API, port 8728). SNMP works on most managed switches (v1/v2c; port off/on needs a write community).",
          )}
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
                {t(m.label)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label={
            mtMode
              ? t("Device (optional: finds its port)")
              : t("Host (device on the switch port)")
          }
          grow
        >
          <ClearableInput
            value={host}
            onValue={setHost}
            placeholder={t("e.g. 192.168.1.50")}
            spellCheck={false}
            data-main
            list={history.listId}
          />
        </Field>
        {method === "mt-blink" ? null : (
          <>
            <Field label={t("Pattern")}>
              <select
                value={pattern}
                onChange={(e) => setPattern(e.target.value as Pattern)}
                disabled={running}
              >
                {PATTERNS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(p.label)}
                  </option>
                ))}
              </select>
            </Field>
            {pattern === "count" ? (
              <Field
                label={t("Blinks")}
                hint={t("N blinks, then a pause: e.g. the port number")}
              >
                <NumInput value={count} onChange={setCount} min={1} max={48} />
              </Field>
            ) : null}
            {pattern === "morse" ? (
              <>
                <Field label={t("Text")}>
                  <input
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    spellCheck={false}
                    disabled={running}
                    style={{ width: 110 }}
                  />
                </Field>
                <Field label={t("Dot ms")}>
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
              label={t("Tempo")}
              hint={t(
                "Stretch the pattern for LEDs that update slowly (e.g. once a second)",
              )}
            >
              <select
                value={tempo}
                onChange={(e) => setTempo(Number(e.target.value))}
                disabled={running}
              >
                {[1, 2, 4, 8].map((x) => (
                  <option key={x} value={x}>
                    ×{x}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {mtMode ? null : (
          <>
            <Field
              label={t("Rate")}
              hint={t("Packets per second while the LED should be lit")}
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
              label={t("Mode")}
              hint={t(
                "ICMP counts replies. UDP is one-way (port 9) and works where ICMP is blocked.",
              )}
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
            <Field label={t("Size")}>
              <NumInput
                value={size}
                onChange={setSize}
                min={0}
                max={1472}
                step={100}
              />
            </Field>
            <DnsServerField dns={dns} disabled={running} />
            <Field label="IP">
              <select
                value={family}
                onChange={(e) => setFamily(e.target.value as Family)}
                disabled={running}
              >
                <option value="any">{t("Auto")}</option>
                <option value="v4">IPv4</option>
                <option value="v6">IPv6</option>
              </select>
            </Field>
          </>
        )}
        <label className="check-inline" title={t("Loop the pattern until Stop")}>
          <input
            type="checkbox"
            checked={repeat}
            onChange={(e) => setRepeat(e.target.checked)}
            disabled={running}
          />{" "}
          {t("Repeat")}
        </label>
        <RunButton
          running={running}
          onRun={() => {}}
          onStop={() => job.current?.cancel()}
        />
      </form>
      {mtMode ? (
        <div className="toolbar form">
          <Field label={isSnmp ? t("Switch") : t("Router")}>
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
                label={t("Read community")}
                hint={t("Not saved: kept only while the app is open")}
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
                label={t("Write community")}
                hint={t("Needed to switch the port off/on. Not saved.")}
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
              <Field label={t("User")}>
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
                label={t("Password")}
                hint={t("Not saved: kept only while the app is open")}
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
            {host.trim() ? t("Find port") : t("Load ports")}
          </button>
          <Field label={t("Port")}>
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
                  {p.id === mt.found ? ` ← ${t("device")}` : ""}
                  {p.id === mt.own ? ` ← ${thisDevice()}` : ""}
                  {p.disabled
                    ? ` [${t("disabled")}]`
                    : p.running
                      ? ""
                      : ` [${t("no link")}]`}
                </option>
              ))}
            </select>
          </Field>
          {mt ? (
            <span className="muted small-text">
              {mt.identity}
              {mt.found
                ? " · " +
                  t("{host} ({mac}) is on {port}", {
                    host: cleanHost(host),
                    mac: mt.mac ?? "",
                    port: portName(mt.found),
                  })
                : ""}
            </span>
          ) : null}
        </div>
      ) : null}
      {isLink ? (
        <div className="error">
          {t(
            "Port off/on disconnects the device on {port} during the “off” steps. Every step lasts at least 3 s; the port is switched back on when you press Stop.",
            { port: mtPort ? portName(mtPort) : t("that port") },
          )}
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
          aria-label={led ? t("LED on") : t("LED off")}
        />
        <div className="led-info">
          <div className="led-state">
            {!running
              ? t("Stopped")
              : method === "mt-blink"
                ? t("The router is blinking the port LED")
                : isLink
                  ? led
                    ? t("Port ON: link LED should be lit")
                    : t("Port OFF: link LED should be dark")
                  : led
                    ? t("Traffic: LED should be ON")
                    : t("Silence: LED should be OFF")}
          </div>
          <div className="muted mono">
            {target
              ? `→ ${target}`
              : host
                ? `→ ${host}`
                : t("Pick a device on the switch port")}
          </div>
          <div
            className="led-strip"
            title={t("One cycle: {s} s", { s: (total / 1000).toFixed(1) })}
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
            {t("One cycle: {s} s", { s: (total / 1000).toFixed(1) })}
          </div>
        </div>
      </div>

      <div className="stats">
        {mtMode ? null : (
          <>
            <Stat label={t("Sent")} value={sent} />
            <Stat
              label={t("Replies")}
              value={recv ?? "—"}
              tone={recv == null || !sent ? "" : lossy ? "bad" : "good"}
            />
          </>
        )}
        <Stat label={t("Cycles")} value={cycle} />
      </div>
      {lossy ? (
        <div className="error">
          {t(
            "Few replies: the device may be off, block ICMP, or rate-limit it. The LED still blinks while packets reach the port; try UDP mode.",
          )}
        </div>
      ) : null}

      <div className="card help-card">
        <div className="card-title">{t("How it works")}</div>
        <ul>
          <li>
            {t('The app sends packets to the device only while the pattern is "on".')}{" "}
            <b>{t("The activity (ACT) LED")}</b>{" "}
            {t(
              "of the switch port the device is plugged into flickers or lights during traffic and goes dark in the pauses, so it blinks your pattern.",
            )}
          </li>
          <li>
            {t("The device must be")}{" "}
            <b>{t("on, connected and recently seen")}</b>{" "}
            {t(
              "(ping it once). If the switch does not know its MAC, the traffic is flooded and every port blinks.",
            )}
          </li>
          <li>
            {t(
              "Your own uplink port blinks too. Background traffic (Wi-Fi APs, cameras, PCs) adds noise: use",
            )}{" "}
            <b>{t("Count N")}</b> {t("or")} <b>{t("Slow")}</b>{" "}
            {t("and a higher rate to make it stand out.")}
          </li>
          <li>
            {t("Managed switches:")} <b>SNMP</b>{" "}
            {t(
              "finds the port in the switch's MAC table and switches it off/on with the write community (most brands; turn SNMP on in the switch's web UI).",
            )}{" "}
            <b>MikroTik</b>
            {t(
              ": the methods log in to the router and find the port by the device's MAC. “LED blink” flashes the port LED without cutting the link; “port off/on” switches the link itself, which every LED shows.",
            )}
          </li>
          <li>
            {t(
              "Some managed switches show link speed, PoE or nothing on the LEDs; switch the LED mode to activity first. A port with nothing plugged in cannot be found this way.",
            )}
          </li>
        </ul>
      </div>
    </div>
  );
}
