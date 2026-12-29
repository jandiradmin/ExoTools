import { FormEvent, useState } from "react";
import { api, cleanHost, CommonNames, DnsRecord, DnsResult, errText } from "../lib/api";
import { t, plural } from "../lib/i18n";
import { CopyButton, ErrorBox, Field, RunButton, HistoryBar, useHistory, ClearableInput, DnsServerField, useDnsServer, Copyable } from "../lib/ui";

const TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "SRV", "CAA", "PTR", "HTTPS", "DS", "DNSKEY"];
const ALL = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA"];

function Records({ records }: { records: DnsRecord[] }) {
  return (
    <table className="table records">
      <thead>
        <tr>
          <th>{t("Name")}</th>
          <th className="r">TTL</th>
          <th>{t("Type")}</th>
          <th>{t("Data")}</th>
        </tr>
      </thead>
      <tbody>
        {records.map((x, i) => (
          <tr key={i}>
            <td className="mono">
              <Copyable value={x.name} />
            </td>
            <td className="r mono ttl">{x.ttl}</td>
            <td className="rtype">{x.recordType}</td>
            <td className="mono wrap data">
              <Copyable value={x.data} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DnsTool() {
  const [name, setName] = useState("");
  const history = useHistory("dns");
  const [type, setType] = useState("A");
  const dns = useDnsServer();
  const [tcp, setTcp] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<DnsResult[]>([]);
  const [common, setCommon] = useState(false);
  const [found, setFound] = useState<CommonNames | null>(null);

  const run = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const q = cleanHost(override ?? name);
    if (!q) return;
    setName(q);
    history.add(q);
    setRunning(true);
    setError(null);
    setResults([]);
    setFound(null);
    const srv = dns.take();
    try {
      // Reverse lookups are what people want when they type an IP.
      const looksLikeIp = /^[\d.]+$|:/.test(q);
      const types = type === "ALL" ? ALL : [looksLikeIp && type === "A" ? "PTR" : type];
      const names = common && !looksLikeIp ? api.dnsCommonNames(q, srv, tcp) : null;
      names?.catch(() => {}); // handled below, after the domain's own records are on the screen
      const settled = await Promise.allSettled(types.map((rt) => api.dns(q, rt, srv, tcp)));
      const ok = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      const failed = settled.flatMap((s, i) => (s.status === "rejected" ? [`${types[i]}: ${errText(s.reason)}`] : []));
      setResults(ok);
      if (failed.length) setError(failed.join("\n"));
      try {
        if (names) setFound(await names);
      } catch (e) {
        setError([...failed, `${t("Common names")}: ${errText(e)}`].join("\n"));
      }
    } finally {
      setRunning(false);
    }
  };

  const line = (x: DnsRecord) => `${x.name}\t${x.ttl}\tIN\t${x.recordType}\t${x.data}`;
  const digText = () =>
    results
      .map(
        (r) =>
          `;; QUESTION: ${r.query}. IN ${r.recordType}\n;; SERVER: ${r.server}  Query time: ${r.elapsedMs.toFixed(0)} msec\n` +
          (r.records.length
            ? r.records.map(line).join("\n")
            : ";; no records"),
      )
      .concat(found?.records.length ? [`;; COMMON NAMES (${found.checked} checked)\n${found.records.map(line).join("\n")}`] : [])
      .join("\n\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={run}>
        <Field label={t("Name")} grow>
          <ClearableInput value={name} onValue={setName} placeholder={t("e.g. example.com, or an IP for PTR")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label={t("Type")}>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="ALL">{t("All common")}</option>
            {TYPES.map((rt) => (
              <option key={rt}>{rt}</option>
            ))}
          </select>
        </Field>
        <DnsServerField dns={dns} />
        <div className="checks">
          <label>
            <input type="checkbox" checked={tcp} onChange={(e) => setTcp(e.target.checked)} /> TCP
          </label>
          <label title={t("Also asks about www, mail, _dmarc, usual DKIM keys and other names that domains often have. DNS gives no full list.")}>
            <input
              type="checkbox"
              checked={common}
              onChange={(e) => {
                setCommon(e.target.checked);
                if (e.target.checked && type === "A") setType("ALL");
              }}
            />{" "}
            {t("Check common names")}
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} label={t("Lookup")} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setName(q); run(undefined, q); }} />
      <ErrorBox error={error} />

      {results.length ? (
        <div className="statusline">
          <span>
            {t("Server")} <b className="mono">{results[0].server}</b>
          </span>
          <span className="spacer" />
          <CopyButton text={digText} label={t("Copy as dig")} />
        </div>
      ) : null}

      {results.map((r) => (
        <div className="card" key={r.recordType}>
          <div className="card-title">
            <span className="pill">{r.recordType}</span>
            <span className="muted">
              {r.records.length} {plural(r.records.length, ["record", "records"], ["запис", "записи", "записів"], ["запись", "записи", "записей"], ["enregistrement", "enregistrements"])} · {r.elapsedMs.toFixed(0)} {t("ms")}
            </span>
          </div>
          {r.records.length ? (
            <Records records={r.records} />
          ) : (
            <div className="muted pad">{t("No records of this type.")}</div>
          )}
        </div>
      ))}

      {running && common && results.length ? <div className="muted pad">{t("Checking common names…")}</div> : null}
      {found ? (
        <div className="card">
          <div className="card-title">
            <span className="pill">{t("Common names")}</span>
            <span className="muted">
              {t("{found} found, {checked} checked", { found: new Set(found.records.map((x) => x.name)).size, checked: found.checked })} · {found.elapsedMs.toFixed(0)} {t("ms")}
            </span>
          </div>
          {found.records.length ? <Records records={found.records} /> : <div className="muted pad">{t("None of the common names exist.")}</div>}
          <div className="muted pad">
            {found.wildcard ? t("This domain answers for any name (a * record); names that only repeat that answer are not shown.") + " " : ""}
            {found.failed ? t("No answer for {n} names: try again.", { n: found.failed }) + " " : ""}
            {t("Other names may exist too: only the DNS provider's panel has the full list.")}
          </div>
        </div>
      ) : null}
    </div>
  );
}
