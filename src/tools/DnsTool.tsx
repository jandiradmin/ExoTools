import { FormEvent, useState } from "react";
import { api, cleanHost, DnsResult, errText } from "../lib/api";
import { CopyButton, ErrorBox, Field, RunButton, HistoryBar, useHistory, ClearableInput, Copyable } from "../lib/ui";

const TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "SRV", "CAA", "PTR", "HTTPS", "DS", "DNSKEY"];
const ALL = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA"];

export function DnsTool() {
  const [name, setName] = useState("");
  const history = useHistory("dns");
  const [type, setType] = useState("A");
  const [server, setServer] = useState("system");
  const [custom, setCustom] = useState("");
  const [tcp, setTcp] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<DnsResult[]>([]);

  const run = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const q = cleanHost(override ?? name);
    if (!q) return;
    setName(q);
    history.add(q);
    setRunning(true);
    setError(null);
    setResults([]);
    const srv = server === "custom" ? custom : server;
    try {
      // Reverse lookups are what people want when they type an IP.
      const looksLikeIp = /^[\d.]+$|:/.test(q);
      const types = type === "ALL" ? ALL : [looksLikeIp && type === "A" ? "PTR" : type];
      const settled = await Promise.allSettled(types.map((t) => api.dns(q, t, srv, tcp)));
      const ok = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      const failed = settled.flatMap((s, i) => (s.status === "rejected" ? [`${types[i]}: ${errText(s.reason)}`] : []));
      setResults(ok);
      if (failed.length) setError(failed.join("\n"));
    } finally {
      setRunning(false);
    }
  };

  const digText = () =>
    results
      .map(
        (r) =>
          `;; QUESTION: ${r.query}. IN ${r.recordType}\n;; SERVER: ${r.server}  Query time: ${r.elapsedMs.toFixed(0)} msec\n` +
          (r.records.length
            ? r.records.map((x) => `${x.name}\t${x.ttl}\tIN\t${x.recordType}\t${x.data}`).join("\n")
            : ";; no records"),
      )
      .join("\n\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={run}>
        <Field label="Name" grow>
          <ClearableInput value={name} onValue={setName} placeholder="e.g. example.com, or an IP for PTR" spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label="Type">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="ALL">All common</option>
            {TYPES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </Field>
        <Field label="Server">
          <select value={server} onChange={(e) => setServer(e.target.value)}>
            <option value="system">System resolver</option>
            <option value="cloudflare">Cloudflare 1.1.1.1</option>
            <option value="google">Google 8.8.8.8</option>
            <option value="quad9">Quad9 9.9.9.9</option>
            <option value="custom">Custom…</option>
          </select>
        </Field>
        {server === "custom" ? (
          <Field label="Server" hint="IP or name, optional :port — e.g. hydrogen.ns.hetzner.com">
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="IP or ns1.example.com" className="mono" />
          </Field>
        ) : null}
        <div className="checks">
          <label>
            <input type="checkbox" checked={tcp} onChange={(e) => setTcp(e.target.checked)} /> TCP
          </label>
        </div>
        <RunButton running={running} onRun={() => {}} label="Lookup" />
      </form>
      <HistoryBar history={history} onPick={(q) => { setName(q); run(undefined, q); }} />
      <ErrorBox error={error} />

      {results.length ? (
        <div className="statusline">
          <span>
            Server <b className="mono">{results[0].server}</b>
          </span>
          <span className="spacer" />
          <CopyButton text={digText} label="Copy as dig" />
        </div>
      ) : null}

      {results.map((r) => (
        <div className="card" key={r.recordType}>
          <div className="card-title">
            <span className="pill">{r.recordType}</span>
            <span className="muted">
              {r.records.length} record{r.records.length === 1 ? "" : "s"} · {r.elapsedMs.toFixed(0)} ms
            </span>
          </div>
          {r.records.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="r">TTL</th>
                  <th>Type</th>
                  <th>Data</th>
                </tr>
              </thead>
              <tbody>
                {r.records.map((x, i) => (
                  <tr key={i}>
                    <td className="mono">
                      <Copyable value={x.name} />
                    </td>
                    <td className="r mono">{x.ttl}</td>
                    <td>{x.recordType}</td>
                    <td className="mono wrap">
                      <Copyable value={x.data} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="muted pad">No records of this type.</div>
          )}
        </div>
      ))}
    </div>
  );
}
