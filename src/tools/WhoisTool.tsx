import { FormEvent, useState } from "react";
import { api, cleanHost, errText, WhoisStep } from "../lib/api";
import { t } from "../lib/i18n";
import { CopyButton, ErrorBox, Field, RunButton, HistoryBar, useHistory, ClearableInput } from "../lib/ui";

/** Pull the most useful fields out of a raw WHOIS response. */
function highlights(text: string): [string, string][] {
  const want = [
    ["Registrar", /^\s*registrar:\s*(.+)$/im],
    ["Created", /^\s*(?:creation date|created|registered on|regdate):\s*(.+)$/im],
    ["Updated", /^\s*(?:updated date|last-modified|changed|updated):\s*(.+)$/im],
    ["Expires", /^\s*(?:registry expiry date|expiration date|expires|paid-till|expire):\s*(.+)$/im],
    ["Status", /^\s*(?:domain status|status):\s*(\S+)/im],
    ["Name servers", /^\s*(?:name server|nserver):\s*(.+)$/im],
    ["Organization", /^\s*(?:orgname|org-name|organization|organisation|registrant organization|descr):\s*(.+)$/im],
    ["Network", /^\s*(?:netrange|inetnum|inet6num|cidr):\s*(.+)$/im],
    ["Net name", /^\s*(?:netname):\s*(.+)$/im],
    ["Country", /^\s*country:\s*(.+)$/im],
    ["AS name", /^\s*(?:asname|as-name):\s*(.+)$/im],
    ["Abuse", /^\s*(?:orgabuseemail|abuse-mailbox|registrar abuse contact email):\s*(.+)$/im],
  ] as const;
  const out: [string, string][] = [];
  for (const [label, re] of want) {
    if (label === "Name servers") {
      const all = [...text.matchAll(new RegExp(re.source, "gim"))].map((m) => m[1].trim().split(/\s+/)[0].replace(/\.$/, "").toLowerCase());
      if (all.length) out.push([label, [...new Set(all)].join(", ")]);
      continue;
    }
    const m = text.match(re);
    if (m) out.push([label, m[1].trim()]);
  }
  return out;
}

export function WhoisTool() {
  const [target, setTarget] = useState("");
  const history = useHistory("whois");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState<WhoisStep[]>([]);
  const [tab, setTab] = useState(0);

  const run = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    const q = cleanHost(override ?? target);
    if (!q) return;
    setTarget(q);
    history.add(q);
    setRunning(true);
    setError(null);
    setSteps([]);
    try {
      const s = await api.whois(q);
      setSteps(s);
      setTab(s.length - 1);
    } catch (err) {
      setError(errText(err));
    } finally {
      setRunning(false);
    }
  };

  const all = steps.map((s) => s.response).join("\n");
  // IANA's answer describes the whole zone (.com) or address block, not the target: it only refers further.
  const own = steps.length > 1 ? steps.filter((s) => s.server !== "whois.iana.org") : steps;
  const hl = highlights(own.slice().reverse().map((s) => s.response).join("\n"));

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={run}>
        <Field label={t("Domain, IP or ASN")} grow>
          <ClearableInput value={target} onValue={setTarget} placeholder={t("e.g. example.com, 8.8.8.8, AS13335")} spellCheck={false} data-main list={history.listId} />
        </Field>
        <RunButton running={running} onRun={() => {}} label="Whois" />
      </form>
      <HistoryBar history={history} onPick={(q) => { setTarget(q); run(undefined, q); }} />
      <ErrorBox error={error} />

      {hl.length ? (
        <div className="card">
          <div className="card-title">{t("Summary")}</div>
          <dl className="kv wide">
            {hl.map(([k, v]) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{t(k)}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {steps.length ? (
        <div className="card">
          <div className="tabs">
            {steps.map((s, i) => (
              <button key={i} className={"tab" + (i === tab ? " active" : "")} onClick={() => setTab(i)}>
                {i > 0 ? "→ " : ""}
                {s.server}
              </button>
            ))}
            <span className="spacer" />
            <CopyButton text={() => all} label={t("Copy all")} />
          </div>
          <pre className="raw mono">{steps[tab]?.response}</pre>
        </div>
      ) : null}
    </div>
  );
}
