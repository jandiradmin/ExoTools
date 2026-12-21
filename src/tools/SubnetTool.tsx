import { FormEvent, ReactNode, useEffect, useMemo, useState } from "react";
import { api, openTool } from "../lib/api";
import { t } from "../lib/i18n";
import { ClearableInput, Copyable, CopyButton, Field, HistoryBar, useHistory } from "../lib/ui";
import { bits4, cidr, contains, facts, Facts, fmt, join, maskOf, Net, parseAddr, parseInput, Parsed, size, split, vlsm } from "../lib/subnet";

type Tab = "calc" | "split" | "vlsm" | "join";
const KEY = "exotools.subnet";

const load = (): { input: string; tab: Tab; vlsm: string; join: string } => {
  const d = { input: "", tab: "calc" as Tab, vlsm: "Office 100\nStore 50\nCameras 20\nRouter link 2", join: "192.168.0.0/24\n192.168.1.0/24" };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return d;
  }
};

/** Big numbers with thin spaces between thousands; IPv6 sizes as powers of two. */
function count(n: bigint, family: 4 | 6): string {
  if (family === 6 && n > 2n ** 40n) return `2^${n.toString(2).length - 1}`;
  return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

const ERRORS: Record<string, string> = {
  address: "Not an IP address. Examples: 192.168.1.10/24, 10.0.0.1 255.255.255.0, 2001:db8::/48",
  prefix: "The prefix after / is too big: up to /32 for IPv4 and /128 for IPv6.",
  mask: "Not a valid mask: the ones must all be on the left, like 255.255.255.192.",
  range: "Not a valid range. Example: 10.0.0.5 - 10.0.0.20",
};

/** IPv4/IPv6 subnet calculator: mask, network, broadcast, hosts; splitting, VLSM and joining networks. */
export function SubnetTool() {
  const saved = useMemo(load, []);
  const [input, setInput] = useState(saved.input);
  const [tab, setTab] = useState<Tab>(saved.tab);
  const [vlsmText, setVlsmText] = useState(saved.vlsm);
  const [joinText, setJoinText] = useState(saved.join);
  const [check, setCheck] = useState("");
  const [here, setHere] = useState<string | null>(null);
  const [splitTo, setSplitTo] = useState<number | null>(null);
  const history = useHistory("subnet");

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ input, tab, vlsm: vlsmText, join: joinText }));
    } catch {
      /* storage unavailable */
    }
  }, [input, tab, vlsmText, joinText]);

  // The network this device is on, the same one LAN scan uses.
  useEffect(() => {
    api
      .lanNetwork()
      .then((h) => setHere(h.network))
      .catch(() => setHere(null));
  }, []);

  const shown = input.trim() || here || "";
  const parsed: Parsed = useMemo(() => parseInput(shown), [shown]);
  const net = parsed.kind === "net" ? parsed.net : null;

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (input.trim() && parsed.kind !== "error") history.add(input.trim());
  };

  const tabs: [Tab, string][] = [
    ["calc", t("Calculate")],
    ["split", t("Split")],
    ["vlsm", "VLSM"],
    ["join", t("Merge")],
  ];

  return (
    <div className="tool">
      <form className="toolbar form" onSubmit={submit}>
        <Field label={t("Address and mask")} grow hint={t("An address with /prefix, a mask or a wildcard, or a range from – to. IPv4 and IPv6. Leave empty for the network this device is on.")}>
          <ClearableInput
            value={input}
            onValue={setInput}
            onBlur={() => submit()}
            placeholder={here ? t("auto ({network})", { network: here }) : "192.168.1.10/24"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="mono"
            data-main
            list={history.listId}
          />
        </Field>
        {here ? (
          <button type="button" className="btn ghost" onClick={() => setInput(here)} title={t("The network this device is on, the same as in LAN scan")}>
            {t("My network")}
          </button>
        ) : null}
      </form>
      <HistoryBar history={history} onPick={setInput} />

      <div className="tabs">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" className={"tab" + (tab === id ? " active" : "")} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab !== "join" && parsed.kind === "error" && parsed.error !== "empty" ? <div className="error">{t(ERRORS[parsed.error])}</div> : null}
      {tab !== "join" && parsed.kind === "error" && parsed.error === "empty" ? <div className="card muted">{t("Type an address with a mask, e.g. 192.168.1.10/24.")}</div> : null}

      {tab === "calc" && parsed.kind === "range" ? <RangeCard p={parsed} /> : null}
      {tab === "calc" && net && parsed.kind === "net" ? (
        <>
          {parsed.guessed ? (
            <div className="muted subnet-note">
              {net.family === 4 ? t("No mask given: took /{p}, the old class {cls} of this address.", { p: net.prefix, cls: facts(net).cls ?? "" }) : t("No prefix given: took /64, the usual size of an IPv6 network.")}
            </div>
          ) : null}
          <FactsCard net={net} addr={parsed.addr} />
          {net.family === 4 ? <BinaryCard net={net} addr={parsed.addr} /> : null}
          <CheckCard net={net} value={check} onValue={setCheck} />
        </>
      ) : null}
      {tab === "split" && net ? <SplitCard net={net} to={splitTo} setTo={setSplitTo} /> : null}
      {tab === "split" && parsed.kind === "range" ? <div className="card muted">{t("Splitting needs one network, not a range.")}</div> : null}
      {tab === "vlsm" && net ? <VlsmCard net={net} text={vlsmText} setText={setVlsmText} /> : null}
      {tab === "vlsm" && parsed.kind === "range" ? <div className="card muted">{t("VLSM needs one network, not a range.")}</div> : null}
      {tab === "join" ? <JoinCard text={joinText} setText={setJoinText} /> : null}
    </div>
  );
}

/** Open LAN scan or the network map on this network (IPv4, /20 to /30, as LAN scan allows). */
function Actions({ net }: { net: Net }) {
  if (net.family !== 4 || net.prefix < 20 || net.prefix > 30) return null;
  return (
    <>
      <button type="button" className="btn ghost small" onClick={() => openTool("lanscan", cidr(net))} title={t("Find the devices in this network")}>
        {t("LAN scan")}
      </button>
      <button type="button" className="btn ghost small" onClick={() => openTool("netmap", cidr(net))}>
        {t("Network map")}
      </button>
    </>
  );
}

function report(f: Facts, net: Net): string {
  const rows: [string, string | undefined][] = [
    ["Network", f.network],
    ["Mask", f.mask],
    ["Wildcard", f.wildcard],
    ["Broadcast", f.broadcast],
    ["First", f.first],
    ["Last", f.last],
    ["Hosts", count(f.hosts, net.family)],
    ["Addresses", count(f.total, net.family)],
    ["Type", f.kind],
    ["Class", f.cls],
    ["Full form", f.full],
    ["Reverse zone", f.reverse],
  ];
  return rows.filter(([, v]) => v).map(([k, v]) => `${(k + ":").padEnd(14)}${v}`).join("\n");
}

function FactsCard({ net, addr }: { net: Net; addr: bigint }) {
  const f = facts(net, addr);
  const v4 = net.family === 4;
  const row = (label: string, value: ReactNode, copyText?: string) => (
    <>
      <dt>{label}</dt>
      <dd className="mono">{copyText ? <Copyable value={copyText}>{value}</Copyable> : value}</dd>
    </>
  );
  return (
    <div className="card">
      <div className="card-title">
        <span className="mono">{f.network}</span>
        <span className="muted">{t(f.kind)}</span>
        <span className="subnet-actions">
          <Actions net={net} />
          <CopyButton text={() => report(f, net)} />
        </span>
      </div>
      <div className="subnet-stats">
        <div>
          <div className="stat-label">{v4 ? t("Devices") : t("Addresses")}</div>
          <div className="subnet-big">{count(f.hosts, net.family)}</div>
        </div>
        <div>
          <div className="stat-label">{t("Prefix")}</div>
          <div className="subnet-big">/{net.prefix}</div>
        </div>
        {v4 ? (
          <div>
            <div className="stat-label">{t("Mask")}</div>
            <div className="subnet-big mono">{f.mask}</div>
          </div>
        ) : null}
      </div>
      <dl className="kv wide">
        {row(t("Network"), fmt(net.family, net.base), fmt(net.family, net.base))}
        {v4 ? row(t("Mask"), f.mask, f.mask) : null}
        {v4 ? row(t("Wildcard"), f.wildcard, f.wildcard) : null}
        {f.broadcast ? row(t("Broadcast"), f.broadcast, f.broadcast) : null}
        {row(t("Devices from – to"), `${f.first} – ${f.last}`, `${f.first} - ${f.last}`)}
        {v4 ? row(t("All addresses"), count(f.total, 4)) : null}
        {v4 && net.prefix >= 31 ? row("", <span className="muted">{net.prefix === 31 ? t("/31: a link between two routers, both addresses are usable.") : t("/32: one single address.")}</span>) : null}
        {v4 ? row(t("Class"), f.cls) : null}
        {f.full ? row(t("Full form"), f.full, f.full) : null}
        {row(t("Reverse zone"), f.reverse, f.reverse)}
      </dl>
    </div>
  );
}

/** The four numbers in bits, the network part colored. */
function BinaryCard({ net, addr }: { net: Net; addr: bigint }) {
  const f = facts(net, addr);
  const lines: [string, bigint][] = [
    [t("Address"), addr],
    [t("Mask"), maskOf(4, net.prefix)],
    [t("Network"), net.base],
  ];
  if (net.prefix < 31) lines.push([t("Broadcast"), net.base + size(net) - 1n]);
  return (
    <div className="card">
      <div className="card-title">
        <span>{t("In bits")}</span>
        <span className="muted">{t("network part: {n} bits, devices: {h} bits", { n: net.prefix, h: 32 - net.prefix })}</span>
      </div>
      <div className="subnet-bits mono">
        {lines.map(([label, v]) => {
          const b = bits4(v);
          return (
            <div key={label} className="subnet-bits-row">
              <span className="muted">{label}</span>
              <span>
                {[0, 1, 2, 3].map((o) => (
                  <span key={o} className="octet">
                    {b
                      .slice(o * 8, o * 8 + 8)
                      .split("")
                      .map((c, i) => (
                        <span key={i} className={o * 8 + i < net.prefix ? "nb" : "hb"}>
                          {c}
                        </span>
                      ))}
                  </span>
                ))}
              </span>
              <span className="subnet-dec">{label === t("Mask") ? f.mask : fmt(4, v)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CheckCard({ net, value, onValue }: { net: Net; value: string; onValue: (v: string) => void }) {
  const a = value.trim() ? parseAddr(value) : null;
  return (
    <div className="card">
      <div className="toolbar">
        <Field label={t("Is this address in the network?")} grow>
          <ClearableInput value={value} onValue={onValue} placeholder={net.family === 4 ? "192.168.1.200" : "2001:db8::1"} spellCheck={false} autoCapitalize="off" className="mono" />
        </Field>
      </div>
      {value.trim() ? (
        !a ? (
          <div className="bad subnet-check">{t("Not an IP address.")}</div>
        ) : contains(net, a.family, a.addr) ? (
          <div className="good subnet-check">✓ {t("Yes, {ip} is in {net}.", { ip: fmt(a.family, a.addr), net: cidr(net) })}</div>
        ) : (
          <div className="warn subnet-check">✗ {t("No, {ip} is outside {net}: they need a router to reach each other.", { ip: fmt(a.family, a.addr), net: cidr(net) })}</div>
        )
      ) : null}
    </div>
  );
}

function RangeCard({ p }: { p: Extract<Parsed, { kind: "range" }> }) {
  const list = p.nets.map(cidr);
  return (
    <div className="card">
      <div className="card-title">
        <span className="mono">
          {fmt(p.family, p.from)} – {fmt(p.family, p.to)}
        </span>
        <span className="muted">{t("{n} addresses", { n: count(p.to - p.from + 1n, p.family) })}</span>
        <span className="spacer" />
        <CopyButton text={() => list.join("\n")} />
      </div>
      <div className="muted subnet-note">{t("This range is exactly these networks:")}</div>
      <div className="subnet-list mono">
        {list.map((x) => (
          <div key={x}>
            <Copyable value={x} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SplitCard({ net, to, setTo }: { net: Net; to: number | null; setTo: (n: number) => void }) {
  const max = net.family === 4 ? 32 : 128;
  const options = Array.from({ length: Math.min(16, max - net.prefix) }, (_, i) => net.prefix + 1 + i);
  if (!options.length) return <div className="card muted">{t("/{p} cannot be split any further.", { p: net.prefix })}</div>;
  const target = to != null && options.includes(to) ? to : options[Math.min(1, options.length - 1)];
  const { nets, count: n } = split(net, target);
  const one = facts(nets[0]);
  const text = () => nets.map((x) => cidr(x)).join("\n");
  return (
    <div className="card table-wrap">
      <div className="card-title subnet-split-head">
        <span className="mono">{cidr(net)}</span>
        <span>→</span>
        <select value={target} onChange={(e) => setTo(Number(e.target.value))}>
          {options.map((p) => {
            const parts = 1n << BigInt(p - net.prefix);
            const per = facts({ family: net.family, base: net.base, prefix: p }).hosts;
            return (
              <option key={p} value={p}>
                /{p} — {t("{n} networks × {h} devices", { n: count(parts, net.family), h: count(per, net.family) })}
              </option>
            );
          })}
        </select>
        <span className="spacer" />
        <CopyButton text={text} />
      </div>
      <table className="table subnet-table">
        <thead>
          <tr>
            <th className="r">#</th>
            <th>{t("Network")}</th>
            <th>{t("Devices from – to")}</th>
            {net.family === 4 && target < 31 ? <th>{t("Broadcast")}</th> : null}
          </tr>
        </thead>
        <tbody>
          {nets.map((x, i) => {
            const f = facts(x);
            return (
              <tr key={cidr(x)}>
                <td className="r muted">{i + 1}</td>
                <td className="mono">
                  <Copyable value={cidr(x)} />
                </td>
                <td className="mono">
                  {f.first} – {f.last}
                </td>
                {f.broadcast ? <td className="mono">{f.broadcast}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {n > BigInt(nets.length) ? <div className="muted subnet-more">{t("…and {n} more. Copy gives the first {k}.", { n: count(n - BigInt(nets.length), net.family), k: nets.length })}</div> : null}
      {net.family === 4 ? <div className="muted subnet-more">{t("Each: mask {mask}, {h} devices.", { mask: one.mask ?? "", h: count(one.hosts, 4) })}</div> : null}
    </div>
  );
}

/** "Office 100" lines → name and number of devices. */
function readNeeds(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      const m = l.match(/^(.*?)[\s:=,]*(\d+)$/);
      return m ? { name: m[1].trim() || t("Network {n}", { n: i + 1 }), hosts: Number(m[2]) } : null;
    })
    .filter((x): x is { name: string; hosts: number } => !!x && x.hosts > 0);
}

function VlsmCard({ net, text, setText }: { net: Net; text: string; setText: (s: string) => void }) {
  const needs = readNeeds(text);
  const plan = vlsm(net, needs);
  const v4 = net.family === 4;
  const lines = () =>
    plan.rows.map((r) => `${r.name.padEnd(16)} ${String(r.need).padStart(6)}  ${r.net ? cidr(r.net) + (v4 ? `  ${facts(r.net).mask}` : "") : "does not fit"}`).join("\n");
  const pct = Number((plan.used * 1000n) / size(net)) / 10;
  return (
    <>
      <div className="card">
        <Field label={t("Networks you need: one per line, name and number of devices")}>
          <textarea className="mono subnet-area" value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(10, Math.max(3, text.split("\n").length))} spellCheck={false} />
        </Field>
        <div className="muted subnet-note">{t("The biggest are placed first, so nothing overlaps and little is wasted. {pct}% of {net} used.", { pct, net: cidr(net) })}</div>
      </div>
      {needs.length ? (
        <div className="card table-wrap">
          <div className="card-title">
            <span>{t("Plan")}</span>
            <span className="spacer" />
            <CopyButton text={lines} />
          </div>
          <table className="table subnet-table">
            <thead>
              <tr>
                <th>{t("Name")}</th>
                <th className="r">{t("Needed")}</th>
                <th>{t("Network")}</th>
                {v4 ? <th>{t("Mask")}</th> : null}
                <th>{t("Devices from – to")}</th>
                <th className="r">{t("Room")}</th>
              </tr>
            </thead>
            <tbody>
              {plan.rows.map((r, i) => {
                const f = r.net ? facts(r.net) : null;
                return (
                  <tr key={i}>
                    <td>{r.name}</td>
                    <td className="r">{r.need}</td>
                    {r.net && f ? (
                      <>
                        <td className="mono">
                          <Copyable value={cidr(r.net)} />
                        </td>
                        {v4 ? <td className="mono">{f.mask}</td> : null}
                        <td className="mono">
                          {f.first} – {f.last}
                        </td>
                        <td className="r muted">{count(f.hosts, net.family)}</td>
                      </>
                    ) : (
                      <td className="bad" colSpan={v4 ? 4 : 3}>
                        {t("Does not fit into {net}.", { net: cidr(net) })}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {plan.free.length ? (
            <div className="muted subnet-more">
              {t("Still free:")} <span className="mono">{plan.free.slice(0, 12).map(cidr).join(", ")}{plan.free.length > 12 ? " …" : ""}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function JoinCard({ text, setText }: { text: string; setText: (s: string) => void }) {
  const items = text
    .split(/[\n,;]+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => ({ l, p: parseInput(l) }));
  const bad = items.filter((x) => x.p.kind === "error").map((x) => x.l);
  const nets = items.flatMap((x) => (x.p.kind === "net" ? [x.p.net] : x.p.kind === "range" ? x.p.nets : []));
  const fams = new Set(nets.map((n) => n.family));
  const r = fams.size === 1 ? join(nets) : null;
  return (
    <>
      <div className="card">
        <Field label={t("Networks to join: one per line")}>
          <textarea className="mono subnet-area" value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(10, Math.max(3, text.split("\n").length))} spellCheck={false} />
        </Field>
        <div className="muted subnet-note">{t("Gives one route instead of many: the shortest exact list, and the one network that covers them all.")}</div>
      </div>
      {bad.length ? <div className="error">{t("Not understood: {list}", { list: bad.join(", ") })}</div> : null}
      {fams.size > 1 ? <div className="error">{t("IPv4 and IPv6 cannot be joined together.")}</div> : null}
      {r && r.cover ? (
        <div className="card">
          <dl className="kv wide">
            <dt>{t("Exactly")}</dt>
            <dd className="mono">
              {r.exact.map((x) => (
                <div key={cidr(x)}>
                  <Copyable value={cidr(x)} />
                </div>
              ))}
            </dd>
            <dt>{t("One network")}</dt>
            <dd className="mono">
              <Copyable value={cidr(r.cover)} />
              {r.exact.length > 1 || cidr(r.exact[0]) !== cidr(r.cover) ? (
                <div className="warn subnet-check">{t("Also covers addresses that were not in your list.")}</div>
              ) : null}
            </dd>
          </dl>
        </div>
      ) : null}
    </>
  );
}
