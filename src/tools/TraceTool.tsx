import { FormEvent, useMemo, useState } from "react";
import { api, cleanHost, errText, Family, flag, HopView, MOBILE, ms, place, TraceEvent } from "../lib/api";
import { t } from "../lib/i18n";
import { esc, GeoMap, MapPoint } from "../lib/GeoMap";
import { CopyButton, ErrorBox, Field, LossBadge, RunButton, useJob, NumInput, HistoryBar, useHistory, ClearableInput, DnsServerField, useDnsServer, Copyable } from "../lib/ui";

export type TraceMode = "traceroute" | "mtr" | "geomtr";

const PRESETS: Record<TraceMode, { count: number; geo: boolean; map: boolean; title: string }> = {
  traceroute: { count: 3, geo: false, map: false, title: "Traceroute" },
  mtr: { count: 0, geo: false, map: false, title: "MTR" },
  geomtr: { count: 0, geo: true, map: true, title: "Geo MTR" },
};

export function TraceTool({ mode }: { mode: TraceMode }) {
  const preset = PRESETS[mode];
  const [host, setHost] = useState("");
  const history = useHistory("trace-" + mode);
  const [protocol, setProtocol] = useState<"icmp" | "udp" | "tcp">("icmp");
  const [port, setPort] = useState(443);
  const [count, setCount] = useState(preset.count);
  const [interval, setIntervalMs] = useState(1000);
  const [maxHops, setMaxHops] = useState(30);
  const [family, setFamily] = useState<Family>("any");
  const dns = useDnsServer();
  const [rdns, setRdns] = useState(true);
  const [geo, setGeo] = useState(preset.geo);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<{ ip: string; privileged: boolean } | null>(null);
  const [hops, setHops] = useState<HopView[]>([]);
  const [round, setRound] = useState(0);
  const [reached, setReached] = useState(false);
  const [job, clear] = useJob();

  const start = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const target = cleanHost(override ?? host);
    if (!target) return;
    setHost(target);
    history.add(target);
    if (!(await clear())) return;
    setError(null);
    setHops([]);
    setRound(0);
    setInfo(null);
    setReached(false);
    setRunning(true);
    const onEvent = (ev: TraceEvent) => {
      if (ev.kind === "start") setInfo({ ip: ev.ip, privileged: ev.privileged });
      else if (ev.kind === "update") {
        setHops(ev.hops);
        setRound(ev.round);
        setReached(ev.reached);
      }
    };
    const j = api.trace(
      { host: target, family, dns: dns.take(), maxHops, count, intervalMs: interval, timeoutMs: 2000, protocol, port, geo, rdns },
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

  const points: MapPoint[] = useMemo(
    () =>
      hops
        .filter((h) => h.geo?.lat != null && h.geo?.lon != null)
        .map((h) => ({
          lat: h.geo!.lat!,
          lon: h.geo!.lon!,
          tag: String(h.ttl),
          label: `<b>${h.ttl}. ${esc(h.host ?? h.ip ?? "")}</b><br>${esc(place(h.geo))}<br>${esc(h.geo!.asn ?? "")}`,
          final: h.ip === info?.ip,
        })),
    [hops, info],
  );

  const report = () => {
    const rows = hops.map((h) =>
      [
        String(h.ttl).padStart(2),
        (h.host ? `${h.host} (${h.ip})` : h.ip ?? "???").padEnd(48),
        h.sent ? h.loss.toFixed(1).padStart(5) + "%" : "     -",
        String(h.sent).padStart(4),
        ms(h.last).padStart(7),
        ms(h.avg).padStart(7),
        ms(h.best).padStart(7),
        ms(h.worst).padStart(7),
        ms(h.stdev).padStart(7),
        geo ? "  " + [place(h.geo), h.geo?.asn].filter(Boolean).join(" | ") : "",
      ].join(" "),
    );
    return [
      `${preset.title} to ${host} (${info?.ip ?? ""}), ${round} rounds, ${protocol.toUpperCase()}`,
      ` # ${"Host".padEnd(48)}  Loss%  Snt    Last     Avg    Best    Wrst   StDev`,
      ...rows,
    ].join("\n");
  };

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={start}>
        <Field label={t("Host")} grow>
          <ClearableInput value={host} onValue={setHost} placeholder={t("e.g. google.com or 8.8.8.8")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label={t("Protocol")}>
          <select value={protocol} onChange={(e) => setProtocol(e.target.value as "icmp" | "udp" | "tcp")}>
            <option value="icmp">ICMP</option>
            {MOBILE ? null : (
              <>
                <option value="udp">UDP</option>
                <option value="tcp">TCP</option>
              </>
            )}
          </select>
        </Field>
        {protocol === "tcp" ? (
          <Field label={t("Port")}>
            <NumInput value={port} onChange={setPort} min={1} max={65535} />
          </Field>
        ) : null}
        <Field label={mode === "traceroute" ? t("Probes") : t("Rounds (0 = ∞)")}>
          <NumInput value={count} onChange={setCount} min={0} />
        </Field>
        <Field label={t("Interval ms")}>
          <NumInput value={interval} onChange={setIntervalMs} min={200} step={100} />
        </Field>
        <Field label={t("Max hops")}>
          <NumInput value={maxHops} onChange={setMaxHops} min={1} max={64} />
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
            <input type="checkbox" checked={rdns} onChange={(e) => setRdns(e.target.checked)} /> {t("DNS names")}
          </label>
          <label>
            <input type="checkbox" checked={geo} onChange={(e) => setGeo(e.target.checked)} /> {t("Geo / ASN")}
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} onStop={() => job.current?.cancel()} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setHost(q); start(undefined, q); }} />
      <ErrorBox error={error} />

      <div className="statusline">
        {info ? (
          <>
            <span>
              → <b className="mono"><Copyable value={info.ip} /></b>
            </span>
            <span>{t("round {n}", { n: round })}</span>
            <span className={reached ? "good" : "muted"}>{reached ? t("destination reached") : t("destination not reached yet")}</span>
            {!info.privileged && !MOBILE ? <span className="muted">{t("unprivileged sockets")}</span> : null}
          </>
        ) : running ? (
          <span className="muted">{t("Resolving and sending first probes…")}</span>
        ) : (
          <span className="muted">
            {mode === "traceroute"
              ? t("Traces the route hop by hop.")
              : mode === "mtr"
                ? t("Continuous traceroute with per-hop loss and latency statistics.")
                : t("MTR with city, country and AS for every hop, plus a route map.")}
          </span>
        )}
        <span className="spacer" />
        {hops.length ? <CopyButton text={report} label={t("Copy report")} /> : null}
      </div>

      <div className="card table-wrap">
        <table className="table hops">
          <thead>
            <tr>
              <th>#</th>
              <th>{t("Host")}</th>
              <th>IP</th>
              {geo ? <th>{t("Location")}</th> : null}
              {geo ? <th>{t("AS / ISP")}</th> : null}
              <th className="r">{t("Loss")}</th>
              <th className="r">{t("Snt")}</th>
              <th className="r">{t("Last")}</th>
              <th className="r">{t("Avg")}</th>
              <th className="r">{t("Best")}</th>
              <th className="r">{t("Wrst")}</th>
              <th className="r">{t("StDev")}</th>
            </tr>
          </thead>
          <tbody>
            {hops.map((h) => {
              const full = h.geo ? place(h.geo) : "";
              const short = h.geo?.special ? t(h.geo.special) : [h.geo?.city, h.geo?.countryCode].filter(Boolean).join(", ");
              const asNum = h.geo?.asn?.split(" ")[0] ?? "";
              return (
                <tr key={h.ttl} className={h.ip ? "" : "muted"}>
                  <td className="mono h-n">{h.ttl}</td>
                  <td className="h-host">
                    <Copyable value={h.ip ? h.host : null}>
                      <div className="ellip host" title={[h.host, ...h.alt.map((a) => t("also: {ip}", { ip: a }))].filter(Boolean).join("\n")}>
                        {h.ip ? h.host ?? <span className="muted">—</span> : "* * *"}
                        {h.alt.length ? <span className="ecmp">+{h.alt.length}</span> : null}
                      </div>
                    </Copyable>
                  </td>
                  <td className="mono ip">
                    <Copyable value={h.ip} />
                  </td>
                  {geo ? (
                    <td className="h-loc">
                      <div className="ellip loc" title={full}>
                        {h.geo ? (
                          <>
                            <span className="flag">{flag(h.geo.countryCode)}</span> {short}
                          </>
                        ) : h.ip ? (
                          <span className="muted">…</span>
                        ) : null}
                      </div>
                    </td>
                  ) : null}
                  {geo ? (
                    <td className="h-isp">
                      <div className="ellip isp" title={h.geo ? `${h.geo.asn}\n${h.geo.isp}` : ""}>
                        {asNum ? <span className="mono">{asNum}</span> : null} {h.geo?.isp ?? ""}
                      </div>
                    </td>
                  ) : null}
                  <td className="r h-loss">
                    <LossBadge loss={h.loss} sent={h.sent} />
                  </td>
                  <td className="r mono h-more">{h.sent}</td>
                  <td className="r mono h-more">{ms(h.last)}</td>
                  <td className="r mono b h-avg">
                    {ms(h.avg)}
                    {h.avg != null ? <span className="unit"> ms</span> : null}
                  </td>
                  <td className="r mono h-more">{ms(h.best)}</td>
                  <td className="r mono h-more">{ms(h.worst)}</td>
                  <td className="r mono h-more">{ms(h.stdev)}</td>
                </tr>
              );
            })}
            {hops.length === 0 ? (
              <tr>
                <td colSpan={geo ? 12 : 10} className="empty">
                  {running ? t("Waiting for the first round…") : t("Enter a host and press Start.")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {preset.map && geo ? <GeoMap points={points} height={420} /> : null}
    </div>
  );
}
