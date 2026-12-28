import { FormEvent, useState } from "react";
import { api, cleanHost, errText, Family, ScanEvent } from "../lib/api";
import { t } from "../lib/i18n";
import { CopyButton, ErrorBox, Field, RunButton, useJob, Stat, NumInput, HistoryBar, useHistory, ClearableInput, DnsServerField, useDnsServer, Copyable } from "../lib/ui";

interface OpenPort {
  port: number;
  service: string;
  banner?: string | null;
  rttMs: number;
}

const PRESETS: { value: string; label: string }[] = [
  { value: "top100", label: "Top 100 (nmap)" },
  { value: "common", label: "Common (~140)" },
  { value: "1-1024", label: "Well-known 1–1024" },
  { value: "all", label: "All 1–65535" },
  { value: "custom", label: "Custom…" },
];

export function PortScanTool() {
  const [host, setHost] = useState("");
  const history = useHistory("portscan");
  const [preset, setPreset] = useState("top100");
  const [custom, setCustom] = useState("22,80,443,8000-8100");
  const [timeout, setTimeoutMs] = useState(1000);
  const [concurrency, setConcurrency] = useState(300);
  const [banner, setBanner] = useState(true);
  const [family, setFamily] = useState<Family>("any");
  const dns = useDnsServer();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ip, setIp] = useState("");
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ done: 0, open: 0, closed: 0, filtered: 0 });
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [open, setOpen] = useState<OpenPort[]>([]);
  const [job, clear] = useJob();

  const start = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const target = cleanHost(override ?? host);
    if (!target) return;
    setHost(target);
    history.add(target);
    if (!(await clear())) return;
    setError(null);
    setOpen([]);
    setIp("");
    setTotal(0);
    setElapsed(null);
    setCounts({ done: 0, open: 0, closed: 0, filtered: 0 });
    setRunning(true);
    const onEvent = (ev: ScanEvent) => {
      if (ev.kind === "start") {
        setIp(ev.ip);
        setTotal(ev.total);
      } else if (ev.kind === "open") {
        setOpen((o) => [...o, ev].sort((a, b) => a.port - b.port));
      } else if (ev.kind === "progress") {
        setCounts(ev);
      } else if (ev.kind === "done") {
        setCounts(ev);
        setElapsed(ev.elapsedMs);
      }
    };
    const j = api.portScan(
      { host: target, family, dns: dns.take(), ports: preset === "custom" ? custom : preset, timeoutMs: timeout, concurrency, banner },
      onEvent,
    );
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

  const pct = total ? Math.round((100 * counts.done) / total) : 0;
  const report = () =>
    [
      `Scan report for ${host} (${ip})`,
      `${counts.done} ports scanned in ${((elapsed ?? 0) / 1000).toFixed(1)} s: ${counts.open} open, ${counts.closed} closed, ${counts.filtered} filtered`,
      "",
      "PORT      STATE  SERVICE          INFO",
      ...open.map((p) => `${(p.port + "/tcp").padEnd(9)} open   ${(p.service || "unknown").padEnd(16)} ${p.banner ?? ""}`),
    ].join("\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label={t("Host")} grow>
          <ClearableInput value={host} onValue={setHost} placeholder={t("e.g. 192.168.1.1 or scanme.nmap.org")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label={t("Ports")}>
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            {PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {t(p.label)}
              </option>
            ))}
          </select>
        </Field>
        {preset === "custom" ? (
          <Field label={t("Port list")}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="22,80,443,8000-8100" className="mono" />
          </Field>
        ) : null}
        <Field label={t("Timeout ms")} hint={t("How long to wait for each port before calling it filtered.")}>
          <NumInput value={timeout} onChange={setTimeoutMs} min={100} max={10000} step={100} />
        </Field>
        <Field label={t("Parallel")} hint={t("How many ports are checked at the same time (1–2000). Higher is faster; lower is gentler on the network and on firewalls.")}>
          <NumInput value={concurrency} onChange={setConcurrency} min={1} max={2000} step={50} title={t("Ports checked at the same time (1–2000)")} />
        </Field>
        <DnsServerField dns={dns} />
        <Field label="IP">
          <select value={family} onChange={(e) => setFamily(e.target.value as Family)}>
            <option value="any">{t("Auto")}</option>
            <option value="v4">IPv4</option>
            <option value="v6">IPv6</option>
          </select>
        </Field>
        <div className="checks">
          <label>
            <input type="checkbox" checked={banner} onChange={(e) => setBanner(e.target.checked)} /> {t("Grab banners")}
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} label={t("Scan")} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setHost(q); start(undefined, q); }} />
      <ErrorBox error={error} />

      <div className="stats">
        <Stat label={t("Scanned")} value={`${counts.done}/${total || "—"}`} />
        <Stat label={t("Open")} value={counts.open} tone={counts.open ? "good" : ""} />
        <Stat label={t("Closed")} value={counts.closed} />
        <Stat label={t("Filtered")} value={counts.filtered} />
        <Stat label={t("Time")} value={elapsed != null ? (elapsed / 1000).toFixed(1) : running ? "…" : "—"} unit={t("s")} />
      </div>
      {running || elapsed != null ? (
        <div className="progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      ) : null}

      <div className="statusline">
        {ip ? (
          <span>
            → <b className="mono"><Copyable value={ip} /></b>
          </span>
        ) : (
          <span className="muted">{t("TCP connect scan (like nmap -sT). Only scan hosts you own or are allowed to test.")}</span>
        )}
        <span className="spacer" />
        {open.length ? <CopyButton text={report} label={t("Copy report")} /> : null}
      </div>

      <div className="card table-wrap">
        <table className="table hops">
          <thead>
            <tr>
              <th className="r">{t("Port")}</th>
              <th>{t("State")}</th>
              <th>{t("Service")}</th>
              <th className="r">{t("Connect")}</th>
              <th>{t("Banner / version")}</th>
            </tr>
          </thead>
          <tbody>
            {open.map((p) => (
              <tr key={p.port}>
                <td className="r mono b">{p.port}/tcp</td>
                <td>
                  <span className="loss good">{t("open")}</span>
                </td>
                <td>{p.service || <span className="muted">{t("unknown")}</span>}</td>
                <td className="r mono">{p.rttMs.toFixed(1)} ms</td>
                <td>
                  <div className="ellip banner mono" title={p.banner ?? ""}>
                    {p.banner ?? (banner ? <span className="muted">—</span> : null)}
                  </div>
                </td>
              </tr>
            ))}
            {open.length === 0 ? (
              <tr>
                <td colSpan={5} className="empty">
                  {running ? t("Scanning… open ports appear here as they are found.") : elapsed != null ? t("No open ports found.") : t("Enter a host and press Scan.")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
