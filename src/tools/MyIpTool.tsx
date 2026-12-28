import { FormEvent, useEffect, useState } from "react";
import { api, cleanHost, errText, flag, Geo, MyIp, place } from "../lib/api";
import { esc, GeoMap, MapPoint } from "../lib/GeoMap";
import { t } from "../lib/i18n";
import { CopyButton, ErrorBox, Field, RunButton, HistoryBar, useHistory, ClearableInput, Copyable } from "../lib/ui";

function GeoCard({ title, ip, geo }: { title: string; ip?: string | null; geo?: Geo | null }) {
  return (
    <div className="card ip-card">
      <div className="card-title">
        {title}
        {ip ? <CopyButton text={() => ip} /> : null}
      </div>
      <div className="ip-big mono">{ip ?? <span className="muted">{t("not available")}</span>}</div>
      {geo ? (
        <dl className="kv">
          <dt>{t("Location")}</dt>
          <dd>
            {flag(geo.countryCode)} {place(geo) || "—"}
          </dd>
          <dt>{t("ISP")}</dt>
          <dd>{geo.isp || "—"}</dd>
          <dt>{t("Org")}</dt>
          <dd>{geo.org || "—"}</dd>
          <dt>AS</dt>
          <dd className="mono">{geo.asn ? <Copyable value={geo.asn.split(" ")[0]}>{geo.asn}</Copyable> : "—"}</dd>
          <dt>{t("Timezone")}</dt>
          <dd>{geo.timezone || "—"}</dd>
          {geo.lat != null ? (
            <>
              <dt>{t("Coordinates")}</dt>
              <dd className="mono">
                {geo.lat.toFixed(4)}, {geo.lon?.toFixed(4)}
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

export function MyIpTool() {
  const [data, setData] = useState<MyIp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const history = useHistory("geo");
  const [lookup, setLookup] = useState<Geo | null>(null);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.myIp());
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    refresh();
  }, []);

  const doLookup = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const q = cleanHost(override ?? query);
    if (!q) return;
    setQuery(q);
    history.add(q);
    setLooking(true);
    setLookupErr(null);
    try {
      setLookup(await api.geo(q));
    } catch (err) {
      setLookupErr(errText(err));
    } finally {
      setLooking(false);
    }
  };

  const points: MapPoint[] = [];
  const g = lookup ?? data?.geo ?? data?.geo6;
  if (g?.lat != null && g.lon != null) points.push({ lat: g.lat, lon: g.lon, label: `${esc(g.query)}<br>${esc(place(g))}`, final: true });

  return (
    <div className="tool">
      <div className="toolbar">
        <h2>{t("My IP")}</h2>
        <button className="btn ghost" onClick={refresh} disabled={loading}>
          {loading ? <span className="spinner" /> : null} {t("Refresh")}
        </button>
      </div>
      <ErrorBox error={error} />
      <div className="grid2">
        <GeoCard title={t("Public IPv4")} ip={data?.ipv4} geo={data?.geo} />
        <GeoCard title={t("Public IPv6")} ip={data?.ipv6} geo={data?.geo6} />
      </div>

      <form className="toolbar form" onSubmit={doLookup}>
        <Field label={t("Look up any IP or host")} grow>
          <ClearableInput value={query} onValue={setQuery} placeholder={t("e.g. 8.8.8.8 or example.com")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <RunButton running={looking} onRun={() => {}} label={t("Geolocate")} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setQuery(q); doLookup(undefined, q); }} />
      <ErrorBox error={lookupErr} />
      {lookup ? <GeoCard title={t("Lookup: {query}", { query })} ip={lookup.query} geo={lookup} /> : null}

      <GeoMap points={points} path={false} height={260} />

      <div className="card">
        <div className="card-title">{t("Local interfaces")}</div>
        <table className="table">
          <thead>
            <tr>
              <th>{t("Interface")}</th>
              <th>{t("Family")}</th>
              <th>{t("Address")}</th>
              <th>{t("Netmask")}</th>
            </tr>
          </thead>
          <tbody>
            {data?.interfaces.map((i, n) => (
              <tr key={n} className={i.loopback ? "muted" : ""}>
                <td>{i.name}</td>
                <td>{i.family}</td>
                <td className="mono">
                  <Copyable value={i.ip} />
                </td>
                <td className="mono">{i.netmask}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
