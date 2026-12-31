import { FormEvent, useEffect, useState } from "react";
import { api, errText, keepAwake, MOBILE, HIDDEN_ON_MOBILE, LanEvent, LanHost, MAC, mapBox, openLink, openSsh, openTool, webUrl } from "../lib/api";
import { t } from "../lib/i18n";
import { OsLogo } from "../lib/oslogo";
import { learn, Names, recall, sortHosts, SortKey } from "../lib/lanlist";
import { ActionMenu, ClearableInput, CopyButton, ErrorBox, Field, NumInput, RunButton, useColumns, useJob, Stat, Copyable, thisDevice, WEB_PORTS } from "../lib/ui";

const NAMES_KEY = "exotools.lan.names";
const savedNames = (): Names => {
  try {
    const v = JSON.parse(localStorage.getItem(NAMES_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};
/** Columns of the list, for the phone's "Sort by" as well. */
const COLUMNS: [SortKey, string][] = [
  ["ip", "IP address"],
  ["seen", "Appeared"],
  ["name", "Name"],
  ["os", "OS"],
  ["mac", "MAC address"],
  ["vendor", "Vendor"],
  ["ping", "Ping"],
];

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
    ports: b.ports?.length ? b.ports : a.ports,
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
  const [known, setKnown] = useState(savedNames);
  /** Null: new devices first, then by address. */
  const [sort, setSort] = useState<{ key: SortKey; down: boolean } | null>(null);
  const [job, clear] = useJob();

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
    if (!(await clear())) return;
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
      setError(t(errText(err)));
    } finally {
      setNow(Date.now());
      setRunning(false);
      job.current = null;
    }
  };

  // Names from this scan are kept, and stand in for devices that sleep through the next one.
  useEffect(() => {
    const next = learn(known, Object.values(hosts), Date.now());
    if (next === known) return;
    setKnown(next);
    try {
      localStorage.setItem(NAMES_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, [hosts, known]);

  const all = sortHosts(
    Object.values(hosts).map((h) => recall(known, h)),
    sort?.key ?? null,
    sort?.down,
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
            h.isSelf ? (MOBILE ? " (this device)" : " (this computer)") : h.isGateway ? " (router)" : ""
          }`,
      ),
    ].join("\n");

  const alone = elapsed != null && !blocked && total > 2 && done >= total && all.every((h) => h.isSelf || h.isGateway);
  const by = (key: SortKey) => setSort(sort?.key !== key ? { key, down: false } : { key, down: !sort.down });
  const arrow = (key: SortKey) => (sort?.key === key ? (sort.down ? " ↓" : " ↑") : "");
  const cols = useColumns("lan", 1300);
  const head = (key: SortKey, label: string) => (
    <button type="button" className={"th-sort" + (sort?.key === key ? " sorted" : "")} onClick={() => by(key)}>
      {label}
      {arrow(key)}
    </button>
  );
  const sorted = (...keys: SortKey[]) => (sort && keys.includes(sort.key) ? (sort.down ? "descending" : "ascending") : undefined);

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label={t("Network")} grow hint={t("Leave empty to scan the network this device is on. Or type a range like 192.168.1.0/24 (up to /20).")}>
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

      {alone ? (
        <div className="muted">
          {t("Nobody else answered, though the network was asked several times. A guest Wi-Fi keeps its devices apart, and a VPN can hide them.")}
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
        {all.length > 1 ? (
          <select
            className="lan-sort"
            aria-label={t("Sort by")}
            value={sort ? `${sort.key}${sort.down ? "-" : ""}` : ""}
            onChange={(e) => setSort(e.target.value ? { key: e.target.value.replace("-", "") as SortKey, down: e.target.value.endsWith("-") } : null)}
          >
            <option value="">{t("Sort by")}…</option>
            {COLUMNS.flatMap(([key, label]) =>
              ["", "-"].map((d) => (
                <option key={key + d} value={key + d}>
                  {t(label)} {d ? "↓" : "↑"}
                </option>
              )),
            )}
          </select>
        ) : null}
        {all.length && info ? (
          <button type="button" className="btn ghost small" onClick={() => mapBox.put({ network: info.network, hosts: all, finished: elapsed != null && done >= total && !blocked && !watch })}>
            {t("Show as map")}
          </button>
        ) : null}
        {all.length ? <CopyButton text={report} label={t("Copy list")} /> : null}
      </div>

      <div className="card table-wrap">
        {cols.style}
        <table className="table hops lan snug" data-cols="lan">
          <thead>
            <tr>
              <th aria-sort={sorted("ip")}>{head("ip", t("IP address"))}{cols.grip(1)}</th>
              <th aria-sort={sorted("seen")}>{head("seen", t("Appeared"))}{cols.grip(2)}</th>
              <th aria-sort={sorted("name")}>{head("name", t("Name"))}{cols.grip(3)}</th>
              <th aria-sort={sorted("os")}>{head("os", t("OS"))}{cols.grip(4)}</th>
              <th aria-sort={sorted("mac", "vendor")}>
                <span className="lan-mac">
                  <span className="mono-col">{head("mac", t("MAC address"))}</span>
                  {head("vendor", t("Vendor"))}
                </span>
                {cols.grip(5)}
              </th>
              <th aria-sort={sorted("ping")}>{head("ping", t("Ping"))}{cols.grip(6)}</th>
              <th className="acts-col">{t("Actions")}</th>
              <th className="fill" aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {list.map((h) => (
              <tr key={h.ip} className={h.isNew ? "fresh" : undefined}>
                <td className="mono b nowrap lan-ip">
                  <Copyable value={h.ip} />
                </td>
                <td className="nowrap tnum lan-seen">
                  <span title={new Date(h.firstSeenMs).toLocaleTimeString()}>{t("{time} ago", { time: ago(h) })}</span>
                  {h.isNew ? <span className="pill new">{t("NEW")}</span> : null}
                </td>
                <td className="lan-who">
                  <div className="lan-name" title={[[h.hostname, h.friendly, h.model].filter(Boolean).join(" · "), h.recalled ? t("The name is from an earlier scan: the device did not say it now.") : "", ...(h.services ?? [])].filter(Boolean).join("\n")}>
                    {h.isSelf || h.isGateway ? <span className="pill">{h.isSelf ? thisDevice() : t("router")}</span> : null}
                    {h.hostname ? <Copyable value={h.hostname} className={h.recalled ? "muted" : undefined} /> : h.friendly || h.isSelf || h.isGateway ? null : <span className="muted">—</span>}
                    {h.friendly ? <span className={h.hostname || h.recalled ? "muted" : ""}>{h.friendly}</span> : null}
                    {h.model ? <span className="muted small-text">{h.model}</span> : null}
                    {h.services?.length ? (
                      <span className="svc-row">
                        {h.services.map((s) => (
                          <span key={s} className="svc">
                            {s}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="os-col">
                  <OsCell h={h} />
                </td>
                <td className="lan-hw">
                  <div className="lan-mac">
                    <span className="mono nowrap mono-col">{h.mac ? <Copyable value={h.mac} /> : <span className="muted">—</span>}</span>
                    {h.mac ? (
                      <span className="ellip vendor muted" title={vendorText(h, true)}>
                        {vendorText(h, true) || t("unknown vendor")}
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="mono nowrap lan-ping">
                  {h.isSelf ? <span className="muted">—</span> : h.rttMs != null ? `${h.rttMs.toFixed(1)} ms` : <span className="muted" title={t("Answers ARP but not ping")}>{t("no reply")}</span>}
                </td>
                <td className="nowrap acts-col">
                  <RowActions ip={h.ip} ports={h.ports} />
                  <ActionMenu
                    value={h.ip}
                    dots
                    ports={h.ports}
                    details={[h.hostname, h.friendly, h.model, (h.services ?? []).join(", "), h.ports?.length ? `${t("Open ports")}: ${h.ports.join(", ")}` : "", h.os ? h.os.name + (h.os.sure ? "" : ` (${t("probably")})`) : "", [h.mac, vendorText(h, true)].filter(Boolean).join(" · ")]}
                  />
                </td>
                <td className="fill" aria-hidden="true" />
              </tr>
            ))}
            {list.length === 0 ? (
              <tr>
                <td colSpan={8} className="empty">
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

/** Quick actions for one device: its web page, SSH, ping, traceroute, port scan. A green dot: that port is open. */
export function RowActions({ ip, ports = [] }: { ip: string; ports?: number[] }) {
  const [copied, setCopied] = useState(false);
  const url = webUrl(ip, ports);
  const web = ports.filter((p) => WEB_PORTS.includes(p));
  const found = (list: number[]) => (list.length ? `\n${t("Open ports")}: ${list.join(", ")}` : "");
  const ssh = async () => {
    if (!(await openSsh(ip))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div className="row-acts">
      <button type="button" title={t("Open {url} in the browser", { url }) + found(web)} onClick={() => void openLink(url).catch(() => {})}>
        Web{web.length ? <i className="port-dot" /> : null}
      </button>
      <button type="button" title={(MAC ? t("Connect to {ip} by SSH in Terminal", { ip }) : t("Copy {value}", { value: `ssh ${ip}` })) + found(ports.filter((p) => p === 22))} onClick={ssh}>
        {copied ? t("Copied") : "SSH"}
        {ports.includes(22) ? <i className="port-dot" /> : null}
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
