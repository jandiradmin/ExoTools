import { FormEvent, useState } from "react";
import { api, cleanHost, DnsResult, errText } from "../lib/api";
import { t, tx } from "../lib/i18n";
import { CopyButton, ErrorBox, Field, RunButton, HistoryBar, useHistory, ClearableInput, Copyable } from "../lib/ui";

interface Answer {
  query: string;
  server: string;
  elapsedMs: number;
  reverse: boolean;
  names: string[];
  aliases: string[];
  v4: string[];
  v6: string[];
}

const isIp = (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || s.includes(":");

/** Simple "name → addresses" lookup, like nslookup on Windows/macOS. */
export function NslookupTool() {
  const [name, setName] = useState("");
  const history = useHistory("nslookup");
  const [server, setServer] = useState("system");
  const [custom, setCustom] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answer[]>([]);

  const run = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const q = cleanHost(override ?? name);
    if (!q) return;
    setName(q);
    history.add(q);
    setRunning(true);
    setError(null);
    const srv = server === "custom" ? custom : server;
    try {
      let a: Answer;
      if (isIp(q)) {
        const r = await api.dns(q, "PTR", srv, false);
        a = { query: q, server: r.server, elapsedMs: r.elapsedMs, reverse: true, names: r.records.map((x) => x.data.replace(/\.$/, "")), aliases: [], v4: [], v6: [] };
      } else {
        const settled = await Promise.allSettled(["A", "AAAA", "CNAME"].map((rt) => api.dns(q, rt, srv, false)));
        const ok = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : [])) as DnsResult[];
        if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
        const all = ok.flatMap((r) => r.records);
        a = {
          query: q,
          server: ok[0].server,
          elapsedMs: Math.max(...ok.map((r) => r.elapsedMs)),
          reverse: false,
          names: [],
          aliases: [...new Set(all.filter((r) => r.recordType === "CNAME").map((r) => `${r.name.replace(/\.$/, "")} → ${r.data.replace(/\.$/, "")}`))],
          v4: [...new Set(all.filter((r) => r.recordType === "A").map((r) => r.data))],
          v6: [...new Set(all.filter((r) => r.recordType === "AAAA").map((r) => r.data))],
        };
      }
      setAnswers((prev) => [a, ...prev].slice(0, 20));
    } catch (err) {
      setError(errText(err));
    } finally {
      setRunning(false);
    }
  };

  const text = (a: Answer) =>
    [
      `Server:  ${a.server}`,
      "",
      a.reverse ? `${a.query}\tname = ${a.names.join(", ") || "(none)"}` : `Name:    ${a.query}`,
      ...a.aliases.map((x) => `Alias:   ${x}`),
      ...[...a.v4, ...a.v6].map((x) => `Address: ${x}`),
    ].join("\n");

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={run}>
        <Field label={t("Name or IP")} grow>
          <ClearableInput value={name} onValue={setName} placeholder={t("e.g. google.com or 8.8.8.8")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <Field label={t("Server")}>
          <select value={server} onChange={(e) => setServer(e.target.value)}>
            <option value="system">{t("System resolver")}</option>
            <option value="cloudflare">Cloudflare 1.1.1.1</option>
            <option value="google">Google 8.8.8.8</option>
            <option value="quad9">Quad9 9.9.9.9</option>
            <option value="custom">{tx("resolver", "Custom…")}</option>
          </select>
        </Field>
        {server === "custom" ? (
          <Field label={t("Server")} hint={t("IP or name, optional :port — e.g. hydrogen.ns.hetzner.com")}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t("IP or ns1.example.com")} className="mono" />
          </Field>
        ) : null}
        <RunButton running={running} onRun={() => {}} label={t("Lookup")} />
      </form>
      <HistoryBar history={history} onPick={(q) => { setName(q); run(undefined, q); }} />
      <ErrorBox error={error} />

      {answers.map((a, i) => (
        <div className={"card" + (i > 0 ? " faded" : "")} key={answers.length - i}>
          <div className="card-title">
            <span className="mono">{a.query}</span>
            <span className="muted">
              {t("via {server}", { server: a.server })} · {a.elapsedMs.toFixed(0)} {t("ms")}
            </span>
            <CopyButton text={() => text(a)} />
          </div>
          <dl className="kv">
            {a.reverse ? (
              <>
                <dt>{t("Name")}</dt>
                <dd className="mono">{a.names.length ? a.names.map((x) => <div key={x}><Copyable value={x} /></div>) : <span className="muted">{t("no PTR record")}</span>}</dd>
              </>
            ) : (
              <>
                {a.aliases.length ? (
                  <>
                    <dt>{t("Aliases")}</dt>
                    <dd className="mono">
                      {a.aliases.map((x) => (
                        <div key={x}>
                          <Copyable value={x} />
                        </div>
                      ))}
                    </dd>
                  </>
                ) : null}
                <dt>IPv4</dt>
                <dd className="mono">{a.v4.length ? a.v4.map((x) => <div key={x}><Copyable value={x} /></div>) : <span className="muted">{t("none")}</span>}</dd>
                <dt>IPv6</dt>
                <dd className="mono">{a.v6.length ? a.v6.map((x) => <div key={x}><Copyable value={x} /></div>) : <span className="muted">{t("none")}</span>}</dd>
              </>
            )}
          </dl>
        </div>
      ))}
    </div>
  );
}
