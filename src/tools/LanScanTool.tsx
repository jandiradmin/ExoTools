import { FormEvent, useEffect, useRef, useState } from "react";
import { api, errText, keepAwake, MOBILE, Job, HIDDEN_ON_MOBILE, LanEvent, LanHost, mapBox, openTool, openInBrowser } from "../lib/api";
import { t } from "../lib/i18n";
import { OsLogo } from "../lib/oslogo";
import { ClearableInput, CopyButton, ErrorBox, Field, NumInput, RunButton, Stat, Copyable } from "../lib/ui";

const ipNum = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);

/** 5 s → "0:05", 90 s → "1:30", an hour and more → "1:02:03". */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

function merge(a: LanHost | undefined, b: LanHost): LanHost {
  // A different first-seen time on the same address is another device: keep nothing of the old one.
  if (!a || a.firstSeenMs !== b.firstSeenMs) return b;
  return {
    ...a,
    mac: b.mac ?? a.mac,
    vendor: b.vendor ?? a.vendor,
    randomMac: b.mac ? b.randomMac : a.randomMac,
    hostname: b.hostname ?? a.hostname,
    friendly: b.friendly ?? a.friendly,
    model: b.model ?? a.model,
    services: b.services?.length ? b.services : a.services,
    rttMs: b.rttMs ?? a.rttMs,
    isSelf: a.isSelf || b.isSelf,
    isGateway: a.isGateway || b.isGateway,
    os: b.os ?? a.os,
  };
}

export function LanScanTool() {
  const [network, setNetwork] = useState("");
  const [timeout, setTimeoutMs] = useState(1000);
  const [names, setNames] = useState(true);
  const [watch, setWatch] = useState(true);
  const [now, setNow] = useState(0);
  const [filter, setFilter] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [info, setInfo] = useState<{ network: string; iface: string; method: string; icmp: boolean } | null>(null);
  const [total, setTotal] = useState(0);
  const [done, setDone] = useState(0);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [hosts, setHosts] = useState<Record<string, LanHost>>({});
  const job = useRef<Job | null>(null);

  // "x ago" ticks while the scan runs and freezes when it stops.
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (!running) return;
    keepAwake(true);
    return () => keepAwake(false);
  }, [running]);

  const start = async (e?: FormEvent) => {
    e?.preventDefault();
    if (running) return;
    setError(null);
    setBlocked(false);
    setHosts({});
    setInfo(null);
    setTotal(0);
    setDone(0);
    setElapsed(null);
    setNow(Date.now());
    setRunning(true);
    const onEvent = (ev: LanEvent) => {
      if (ev.kind === "start") {
        setInfo({ network: ev.network, iface: ev.interface, method: ev.method, icmp: ev.icmp });
        setTotal(ev.total);
      } else if (ev.kind === "host") {
        const { kind: _k, ...h } = ev;
        setHosts((m) => ({ ...m, [h.ip]: merge(m[h.ip], h) }));
      } else if (ev.kind === "progress") {
        setDone(ev.done);
      } else if (ev.kind === "done") {
        setDone(ev.done);
        setElapsed(ev.elapsedMs);
        setBlocked(ev.blocked);
      }
    };
    const j = api.lanScan({ network: network.trim(), timeoutMs: timeout, names, watch }, onEvent);
    job.current = j;
    try {
      await j.done;
    } catch (err) {
      setError(errText(err));
    } finally {
      setNow(Date.now());
      setRunning(false);
      job.current = null;
    }
  };

  const all = Object.values(hosts).sort(
    // New devices first, the latest on top; the rest by address.
    (a, b) => Number(b.isNew) - Number(a.isNew) || (a.isNew ? b.firstSeenMs - a.firstSeenMs : 0) || ipNum(a.ip) - ipNum(b.ip),
  );
  const fresh = all.filter((h) => h.isNew).length;
  const watching = running && watch && elapsed != null;
  const ago = (h: LanHost) => clock(now - h.firstSeenMs);
  const q = filter.trim().toLowerCase();
  const list = q
    ? all.filter((h) => [h.ip, h.mac, h.vendor, h.hostname, h.friendly, h.model, h.os?.name, ...(h.services ?? [])].some((v) => v?.toLowerCase().includes(q)))
    : all;
  const pct = total ? Math.round((100 * done) / total) : 0;
  const vendorText = (h: LanHost, ui = false) => h.vendor ?? (h.randomMac ? (ui ? t("private (random) MAC") : "private (random) MAC") : "");

  const report = () =>
    [
      `LAN scan of ${info?.network ?? network} (${info?.iface ?? ""}): ${all.length} devices`,
      "",
      "IP               SEEN           MAC                OS                   VENDOR                          NAME",
      ...all.map(
        (h) =>
          `${h.ip.padEnd(16)} ${`${ago(h)} ago${h.isNew ? " NEW" : ""}`.padEnd(14)} ${(h.mac ?? "—").padEnd(18)} ${(h.os ? h.os.name + (h.os.sure ? "" : "?") : "unknown").slice(0, 20).padEnd(20)} ${vendorText(h).slice(0, 30).padEnd(31)} ${[h.hostname, h.friendly, h.model].filter(Boolean).join(" · ")}${
            h.isSelf ? " (this computer)" : h.isGateway ? " (router)" : ""
          }`,
      ),
    ].join("\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label={t("Network")} grow hint={t("Leave empty to scan the network this computer is on. Or type a range like 192.168.1.0/24 (up to /20).")}>
          <ClearableInput
            value={network}
            onValue={setNetwork}
            placeholder={info?.network ? t("auto ({network})", { network: info.network }) : t("auto — e.g. 192.168.1.0/24")}
            spellCheck={false}
            data-main
          />
        </Field>
        <Field label={t("Timeout ms")} hint={t("How long to wait for each address to answer the ping.")}>
          <NumInput value={timeout} onChange={setTimeoutMs} min={200} max={5000} step={100} />
        </Field>
        <div className="checks">
          <label title={t("Look up device names and systems (DNS, mDNS/Bonjour, NetBIOS, UPnP, greetings of a few typical ports)")}>
            <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} /> {t("Names")}
          </label>
          <label title={t("Keep scanning until Stop and mark devices that join the network as NEW")}>
            <input type="checkbox" checked={watch} disabled={running} onChange={(e) => setWatch(e.target.checked)} /> {t("Watch for new")}
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} label={t("Scan")} />
      </form>
      <ErrorBox error={error} />
      {blocked ? (
        <div className="error">
          {t("macOS is blocking ExoIPtools from the local network, so only the router and this computer show up.")}{" "}
          {t("Turn on ExoIPtools in System Settings → Privacy & Security → Local Network, then scan again (restart ExoIPtools if it does not help).")}
        </div>
      ) : null}

      <div className="stats">
        <Stat label={t("Devices")} value={all.length || (running ? "…" : "—")} tone={all.length ? "good" : ""} />
        {watch ? <Stat label={t("New devices")} value={elapsed != null ? fresh : "—"} tone={fresh ? "good" : ""} /> : null}
        <Stat label={t("Scanned")} value={`${done}/${total || "—"}`} />
        <Stat label={t("With MAC")} value={all.filter((h) => h.mac).length} />
        <Stat label={t("Time")} value={elapsed != null ? (elapsed / 1000).toFixed(1) : running ? "…" : "—"} unit={t("s")} />
      </div>
      {running || elapsed != null ? (
        <div className="progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      ) : null}

      <div className="statusline">
        {info ? (
          <span>
            <b className="mono">{info.network}</b>
            {info.iface ? <span className="muted"> {t("on {iface}", { iface: info.iface })}</span> : null}
            <span className="muted">
              {" "}
              · {info.method}
              {info.icmp ? " + ping" : ""}
            </span>
            {watching ? <span className="good"> · {t("watching for new devices until Stop")}</span> : null}
          </span>
        ) : (
          <span className="muted">
            {MOBILE
              ? t("Finds the devices on your Wi-Fi network and asks each one who it is (Bonjour, UPnP, NetBIOS) — like Fing.")
              : t("Finds every device on your local network by ARP and asks each one who it is (Bonjour, UPnP, NetBIOS). No admin rights needed.")}
          </span>
        )}
        <span className="spacer" />
        {all.length > 5 ? (
          <input className="filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Filter…")} spellCheck={false} />
        ) : null}
        {all.length && info ? (
          <button type="button" className="btn ghost small" onClick={() => mapBox.put({ network: info.network, hosts: all, finished: elapsed != null && done >= total && !blocked && !watch })}>
            {t("Show as map")}
          </button>
        ) : null}
        {all.length ? <CopyButton text={report} label={t("Copy list")} /> : null}
      </div>

      <div className="card table-wrap">
        <table className="table hops lan">
          <thead>
            <tr>
              <th>{t("IP address")}</th>
              <th>{t("Appeared")}</th>
              <th>{t("Name")}</th>
              <th>{t("OS")}</th>
              <th>{t("MAC address · vendor")}</th>
              <th className="r">{t("Ping")}</th>
              <th className="r acts-col">{t("Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((h) => (
              <tr key={h.ip} className={h.isNew ? "fresh" : undefined}>
                <td className="mono b nowrap">
                  <Copyable value={h.ip} />
                  {h.isSelf || h.isGateway ? (
                    <div className="role">
                      <span className="pill">{h.isSelf ? t("this computer") : t("router")}</span>
                    </div>
                  ) : null}
                  <div className="acts-inline">
                    <RowActions ip={h.ip} />
                  </div>
                </td>
                <td className="nowrap tnum">
                  <span title={new Date(h.firstSeenMs).toLocaleTimeString()}>{t("{time} ago", { time: ago(h) })}</span>
                  {h.isNew ? <span className="pill new">{t("NEW")}</span> : null}
                </td>
                <td>
                  {h.hostname ? <Copyable value={h.hostname} /> : h.friendly ? null : <span className="muted">—</span>}
                  {h.friendly ? <div className={h.hostname ? "muted" : ""}>{h.friendly}</div> : null}
                  {h.model ? <div className="muted small-text">{h.model}</div> : null}
                  {h.services?.length ? (
                    <div className="svc-row">
                      {h.services.map((s) => (
                        <span key={s} className="svc">
                          {s}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </td>
                <td className="os-col">
                  <OsCell h={h} />
                </td>
                <td>
                  <div className="mono nowrap">{h.mac ? <Copyable value={h.mac} /> : <span className="muted">—</span>}</div>
                  {h.mac ? (
                    <div className="ellip vendor muted" title={vendorText(h, true)}>
                      {vendorText(h, true) || t("unknown vendor")}
                    </div>
                  ) : null}
                </td>
                <td className="r mono nowrap">
                  {h.isSelf ? <span className="muted">—</span> : h.rttMs != null ? `${h.rttMs.toFixed(1)} ms` : <span className="muted" title={t("Answers ARP but not ping")}>{t("no reply")}</span>}
                </td>
                <td className="r nowrap acts-col">
                  <RowActions ip={h.ip} />
                </td>
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">
                  {running
                    ? t("Scanning… devices appear here as they answer.")
                    : q && all.length
                      ? t("Nothing matches the filter.")
                      : elapsed != null
                        ? t("No devices found.")
                        : t("Press Scan to find the devices on your network.")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Logo and name of the system; a guess says so, and the tooltip tells what it is based on. */
function OsCell({ h }: { h: LanHost }) {
  const os = h.os;
  return (
    <div className={os ? "os" : "os muted"} title={os ? `${os.sure ? t("The device says so") : t("A guess")}: ${os.why}` : t("The device gives too few signs to tell its system")}>
      <OsLogo logo={os?.logo} />
      <span>
        {os ? os.name : t("unknown OS")}
        {os && !os.sure ? <span className="os-maybe">{t("probably")}</span> : null}
      </span>
    </div>
  );
}

/** Quick actions for one device: its web page, ping, traceroute, port scan. */
export function RowActions({ ip }: { ip: string }) {
  return (
    <div className="row-acts">
      <button type="button" title={t("Open http://{ip} in the browser", { ip })} onClick={() => openInBrowser(ip)}>
        Web
      </button>
      <button type="button" title={t("Ping {ip}", { ip })} onClick={() => openTool("ping", ip)}>
        Ping
      </button>
      <button type="button" title={t("Blink the switch port LED of {ip} (LED Ping)", { ip })} onClick={() => openTool("ledping", ip)}>
        LED
      </button>
      {MOBILE && HIDDEN_ON_MOBILE.includes("traceroute") ? null : (
        <button type="button" title={t("Traceroute to {ip}", { ip })} onClick={() => openTool("traceroute", ip)}>
          Trace
        </button>
      )}
      <button type="button" title={t("Scan TCP ports on {ip}", { ip })} onClick={() => openTool("portscan", ip)}>
        {t("Ports")}
      </button>
    </div>
  );
}
