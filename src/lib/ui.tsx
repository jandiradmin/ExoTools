import { Fragment, InputHTMLAttributes, KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { addrKind, cleanDnsServer, cleanHost, copy, HAS_CHAT, HIDDEN_ON_MOBILE, Job, MOBILE, isLocalAddr, openLink, openSsh, openTool, shareBox, webUrl } from "./api";
import { t } from "./i18n";
import { linkify } from "./linkify";

/** What the app calls the device it runs on. */
export const thisDevice = () => (MOBILE ? t("this device") : t("this computer"));

export function Field({ label, children, grow, hint }: { label: string; children: ReactNode; grow?: boolean; hint?: string }) {
  return (
    <label className={"field" + (grow ? " grow" : "")} title={hint}>
      <span>
        {label}
        {hint ? <span className="hint-mark">?</span> : null}
      </span>
      {children}
    </label>
  );
}

export function ErrorBox({ error }: { error?: string | null }) {
  if (!error) return null;
  return <div className="error">{error}</div>;
}

export function RunButton({
  running,
  onRun,
  onStop,
  label = t("Start"),
  disabled,
}: {
  running: boolean;
  onRun: () => void;
  onStop?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  if (running && onStop)
    return (
      <>
        <StopButton onStop={onStop} />
        {/* Enter in a field needs a submit button that is laid out: it starts over with what is typed. */}
        <button type="submit" className="enter" aria-hidden="true" tabIndex={-1} />
      </>
    );
  return (
    <button type="submit" className="btn primary" disabled={running || disabled} onClick={running ? undefined : onRun}>
      {running ? <span className="spinner" /> : null}
      {label}
    </button>
  );
}

/** One job at a time: `await clear()` stops the running one. False = yet another start came meanwhile. */
export function useJob() {
  const job = useRef<Job | null>(null);
  const turn = useRef(0);
  const clear = async () => {
    const mine = ++turn.current;
    const old = job.current;
    if (old) {
      old.cancel().catch(() => {});
      await old.done.catch(() => {});
      // Its own "finally" comes first.
      await new Promise((r) => setTimeout(r));
    }
    return mine === turn.current;
  };
  return [job, clear] as const;
}

/** Stop button that also reacts to Esc while its tool is the visible one. */
export function StopButton({ onStop }: { onStop: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const cb = useRef(onStop);
  cb.current = onStop;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Hidden tool panels have no layout box (offsetParent === null) — ignore them.
      if (e.key === "Escape" && ref.current?.offsetParent) {
        e.preventDefault();
        cb.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <button ref={ref} type="button" className="btn stop" onClick={onStop} title={t("Stop (Esc)")}>
      {t("Stop")}
    </button>
  );
}

/** Text input with a × button that clears it and keeps focus in the field. */
export function ClearableInput({
  value,
  onValue,
  ...rest
}: { value: string; onValue: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <span className="clearable">
      <input ref={ref} value={value} onChange={(e) => onValue(e.target.value)} {...rest} />
      {value ? (
        <button
          type="button"
          className="clear-x"
          tabIndex={-1}
          title={t("Clear")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onValue("");
            ref.current?.focus();
          }}
        >
          ×
        </button>
      ) : null}
    </span>
  );
}

/** DNS servers used lately, offered after the well-known ones. */
const DNS_KEY = "exotools.dnsServers";
const KNOWN_DNS: [string, string][] = [
  ["1.1.1.1", "Cloudflare"],
  ["8.8.8.8", "Google"],
  ["9.9.9.9", "Quad9"],
];
const recentDns = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(DNS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** The DNS server a tool asks; empty (always at start) = the one of the system. */
export function useDnsServer() {
  const [value, set] = useState("");
  return {
    value,
    set,
    /** The server for this run, tidied up and remembered for the suggestions. */
    take: () => {
      const s = cleanDnsServer(value);
      if (s !== value) set(s);
      if (s && !KNOWN_DNS.some(([ip]) => ip === s)) {
        try {
          localStorage.setItem(DNS_KEY, JSON.stringify([s, ...recentDns().filter((x) => x !== s)].slice(0, 8)));
        } catch {
          /* storage unavailable */
        }
      }
      return s;
    },
  };
}

export function DnsServerField({ dns, disabled }: { dns: ReturnType<typeof useDnsServer>; disabled?: boolean }) {
  const id = useId();
  return (
    <Field label={t("DNS server")} hint={t("Empty: the DNS server of the system. Or an IP or name, optional :port, e.g. 1.1.1.1 or the name server of your registrar.")}>
      <ClearableInput
        value={dns.value}
        onValue={dns.set}
        placeholder={t("system")}
        className="mono dns-server"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        disabled={disabled}
        list={id}
      />
      <datalist id={id}>
        {KNOWN_DNS.map(([ip, who]) => (
          <option key={ip} value={ip} label={who} />
        ))}
        {recentDns().map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </Field>
  );
}

/** Copies `text`. With a `label` of its own it is a whole report, which can also go to LAN Chat. */
export function CopyButton({ text, label }: { text: () => string; label?: string }) {
  const [done, setDone] = useState(false);
  const button = (
    <button
      type="button"
      className="btn ghost small"
      onClick={async () => {
        await copy(text());
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? t("Copied") : (label ?? t("Copy"))}
    </button>
  );
  if (!label || !HAS_CHAT) return button;
  return (
    <span className="btn-pair">
      {button}
      <button type="button" className="btn ghost small" onClick={() => shareBox.put(text())}>
        {t("Send to chat")}
      </button>
    </span>
  );
}

/** Tools an address can be sent to, by kind of address. */
function actionsFor(v: string): { tool: string; label: string }[] {
  // "web" is not a tool: it opens http://<address>/ in the default browser.
  const k = addrKind(v);
  if (!k) return [];
  const local = isLocalAddr(v);
  const all: { tool: string; label: string; when: boolean }[] = [
    { tool: "web", label: t("Open in browser"), when: k !== "asn" },
    { tool: "ping", label: "Ping", when: k !== "asn" },
    { tool: "ledping", label: t("LED Ping (blink switch port)"), when: (k === "ip4" || k === "ip6") && local },
    { tool: "traceroute", label: "Traceroute", when: k !== "asn" },
    { tool: "mtr", label: "MTR", when: k !== "asn" },
    { tool: "geomtr", label: "Geo MTR", when: k !== "asn" && !local },
    { tool: "portscan", label: t("Port scan"), when: k !== "asn" },
    { tool: "nslookup", label: k === "host" ? t("NSLookup (addresses)") : t("NSLookup (name)"), when: k !== "asn" },
    { tool: "dns", label: t("DNS records"), when: k === "host" && !local },
    { tool: "whois", label: "Whois", when: !local },
    { tool: "myip", label: t("Geolocate"), when: k !== "asn" && !local },
  ];
  return all.filter((a) => a.when && !(MOBILE && HIDDEN_ON_MOBILE.includes(a.tool)));
}

export interface MenuItem {
  label: string;
  run: () => void;
  bad?: boolean;
  /** A green dot: the device answers on this port. */
  on?: boolean;
}
/** A small menu at a point of the window; closes by Esc, a click elsewhere or scrolling. */
export function PopMenu({ at, head, items, children, onClose }: { at: { x: number; y: number }; head?: ReactNode; items: MenuItem[]; children?: ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  const shut = useRef(onClose);
  shut.current = onClose;
  // Inside the window, whatever its size.
  useLayoutEffect(() => {
    const r = box.current!.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8)) });
  }, [at.x, at.y]);
  useEffect(() => {
    const close = (e: Event) => {
      if (e.type === "keydown" && (e as globalThis.KeyboardEvent).key !== "Escape") return;
      if (e.type !== "keydown" && e.type !== "resize" && box.current?.contains(e.target as Node)) return;
      shut.current();
    };
    const types = ["mousedown", "touchstart", "keydown", "scroll", "resize"];
    types.forEach((n) => window.addEventListener(n, close, true));
    return () => types.forEach((n) => window.removeEventListener(n, close, true));
  }, []);
  // In the body: inside a table cell it would be cut off, or lie under the next cells.
  return createPortal(
    <div ref={box} className="act-menu" role="menu" style={{ left: pos.x, top: pos.y }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {head ? <div className="act-head mono">{head}</div> : null}
      {children}
      {items.map((a) => (
        <button
          key={a.label}
          type="button"
          role="menuitem"
          className={a.bad ? "bad" : undefined}
          onClick={() => {
            onClose();
            a.run();
          }}
        >
          {a.label}
          {a.on ? <i className="port-dot" /> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}

export const WEB_PORTS = [80, 443, 8080, 8443];

/** What can be done with an address: a list of tools at a point of the window. `web`: the page to open, if not just http://address/. */
function AddressMenu({ value, web, ports = [], copyFirst, at, onClose, children }: { value: string; web?: string; ports?: number[]; copyFirst?: () => void; at: { x: number; y: number }; onClose: () => void; children?: ReactNode }) {
  return (
    <PopMenu
      at={at}
      head={value}
      onClose={onClose}
      items={[
        ...(copyFirst ? [{ label: t("Copy"), run: copyFirst }] : []),
        ...actionsFor(value).flatMap((a) => {
          if (a.tool !== "web") return [{ label: a.label, run: () => openTool(a.tool, value) }];
          const page = { label: a.label, on: ports.some((p) => WEB_PORTS.includes(p)), run: () => void openLink(web ?? webUrl(value, ports)).catch(() => {}) };
          return ports.includes(22) ? [page, { label: "SSH", on: true, run: () => void openSsh(value) }] : [page];
        }),
      ]}
    >
      {children}
    </PopMenu>
  );
}

/** A click (or Enter) on a piece of text. Not a button: a long address has to wrap and be selectable as text. */
function TextLink({ text, title, menu, onOpen }: { text: string; title?: string; menu?: boolean; onOpen: (at: { x: number; y: number }) => void }) {
  const at = (el: Element) => {
    const r = el.getClientRects()[0];
    return { x: r.left, y: r.bottom + 4 };
  };
  return (
    <span
      className="text-link"
      role={menu ? "button" : "link"}
      aria-haspopup={menu ? "menu" : undefined}
      tabIndex={0}
      title={title}
      onClick={(e) => {
        // The end of a selection with the mouse is not a click.
        if (getSelection()?.toString()) return;
        onOpen(at(e.currentTarget));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(at(e.currentTarget));
      }}
    >
      {text}
    </span>
  );
}

/** An address that opens the menu of tools when clicked. */
export function AddressLink({ value, text, web }: { value: string; text?: string; web?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <TextLink text={text ?? value} menu title={t("Open {value} in another tool", { value })} onOpen={setAt} />
      {at ? <AddressMenu value={value} web={web} at={at} onClose={() => setAt(null)} /> : null}
    </>
  );
}

function NetLink({ net, text }: { net: string; text: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const items = [{ label: t("Subnet calculator"), run: () => openTool("subnet", net) }];
  if (!net.includes(":")) items.push({ label: t("LAN scan"), run: () => openTool("lanscan", net) });
  return (
    <>
      <TextLink text={text} menu title={t("Open {value} in another tool", { value: net })} onOpen={setAt} />
      {at ? <PopMenu at={at} head={net} items={items} onClose={() => setAt(null)} /> : null}
    </>
  );
}

/** Text with clickable links, addresses and networks. `show`: how to print it (LAN Chat hides offensive words). */
export function LinkedText({ text, show = (s) => s }: { text: string; show?: (s: string) => string }) {
  const parts = useMemo(() => linkify(text), [text]);
  return (
    <>
      {parts.map((p, i) =>
        p.kind === "text" ? (
          <Fragment key={i}>{show(p.text)}</Fragment>
        ) : p.kind === "url" ? (
          <TextLink key={i} text={show(p.text)} title={p.url} onOpen={() => openLink(p.url).catch(() => {})} />
        ) : p.kind === "net" ? (
          <NetLink key={i} net={p.net} text={p.text} />
        ) : (
          <AddressLink key={i} value={p.addr} text={show(p.text)} web={p.web} />
        ),
      )}
    </>
  );
}

/** "Open in…" menu: send an address to another tool and run it there. `dots`: a button that is always in sight. */
export function ActionMenu({ value, dots, ports, details }: { value: string; dots?: boolean; ports?: number[]; details?: (string | null | undefined)[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  if (!actionsFor(value).length) return null;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={(dots ? "act-dots" : "copy-ico act-ico") + (at ? " open" : "")}
        title={t("Open {value} in another tool", { value })}
        aria-label={t("Open {value} in another tool", { value })}
        aria-haspopup="menu"
        onMouseDown={(e) => at && e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const r = btn.current!.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        {dots ? (
          <>
            ⋯{ports?.some((p) => p === 22 || WEB_PORTS.includes(p)) ? <i className="port-dot" /> : null}
          </>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M9 3h4v4M13 3L7 9M11 9.5V12.5A1.5 1.5 0 0 1 9.5 14h-6A1.5 1.5 0 0 1 2 12.5v-6A1.5 1.5 0 0 1 3.5 5H6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      {at ? (
        <AddressMenu value={value} ports={ports} at={at} onClose={() => setAt(null)}>
          {details?.some(Boolean) ? (
            <div className="act-details">
              {details.filter(Boolean).map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>
          ) : null}
        </AddressMenu>
      ) : null}
    </>
  );
}

/**
 * A value that can be used with one click: an IP, host name or ASN opens a menu (copy, Ping, Port scan,
 * Whois…), anything else is copied. The icons next to it (shown on hover) do the same.
 */
export function Copyable({ value, children, className }: { value?: string | null; children?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (!value) return <>{children ?? null}</>;
  const copyIt = async () => {
    await copy(value);
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return (
    <span
      className={"copyable" + (className ? " " + className : "")}
      onClick={(e) => {
        e.stopPropagation();
        // The end of a selection with the mouse is not a click.
        if (getSelection()?.toString()) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (actionsFor(value).length) setAt({ x: r.left, y: r.bottom + 4 });
        else void copyIt();
      }}
    >
      {children ?? value}
      {at ? <AddressMenu value={value} copyFirst={copyIt} at={at} onClose={() => setAt(null)} /> : null}
      <ActionMenu value={value} />
      <button
        type="button"
        className={"copy-ico" + (done ? " done" : "")}
        title={done ? t("Copied") : t("Copy {value}", { value })}
        aria-label={t("Copy {value}", { value })}
        onClick={(e) => {
          e.stopPropagation();
          void copyIt();
        }}
      >
        {done ? (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <rect x="5" y="5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        )}
      </button>
    </span>
  );
}

export function Stat({ label, value, unit, tone }: { label: string; value: ReactNode; unit?: string; tone?: string }) {
  return (
    <div className={"stat" + (tone ? " " + tone : "")}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {value}
        {unit ? <small>{unit}</small> : null}
      </div>
    </div>
  );
}

/** Tiny bar chart of RTT samples; null = lost packet. */
export function RttChart({ samples, height = 90 }: { samples: (number | null)[]; height?: number }) {
  const data = samples.slice(-120);
  const max = Math.max(1, ...data.map((v) => v ?? 0)) * 1.15;
  const w = 600;
  const bw = w / Math.max(60, data.length);
  return (
    <div className="chart-box">
    <span className="chart-label">{data.length ? `${max.toFixed(0)} ms` : ""}</span>
    <svg className="chart" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" role="img" aria-label={t("RTT chart")}>
      {data.map((v, i) =>
        v == null ? (
          <rect key={i} x={i * bw} y={0} width={Math.max(1, bw - 1)} height={height} className="bar-loss" />
        ) : (
          <rect
            key={i}
            x={i * bw}
            y={height - (v / max) * height}
            width={Math.max(1, bw - 1)}
            height={(v / max) * height}
            className="bar"
          />
        ),
      )}
    </svg>
    </div>
  );
}

export function LossBadge({ loss, sent }: { loss: number; sent: number }) {
  const tone = sent === 0 ? "" : loss === 0 ? "good" : loss < 20 ? "warn" : "bad";
  return <span className={"loss " + tone}>{sent === 0 ? "—" : loss.toFixed(loss < 10 && loss > 0 ? 1 : 0) + "%"}</span>;
}

/**
 * Number input that can be cleared and retyped freely (no stuck leading zero,
 * no browser step validation). The value is clamped when the field loses focus;
 * Arrow Up/Down change it by `step`.
 */
export function NumInput({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  title,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  title?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const commit = (raw: string) => {
    const v = raw === "" ? min : clamp(parseInt(raw, 10));
    setText(String(v));
    onChange(v);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const base = text === "" ? value : parseInt(text, 10);
    commit(String(clamp(base + (e.key === "ArrowUp" ? step : -step))));
  };
  return (
    <input
      className="num mono"
      inputMode="numeric"
      value={text}
      title={title ?? `${min}–${max}`}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        setText(digits);
        if (digits !== "") {
          const v = parseInt(digits, 10);
          if (v >= min && v <= max) onChange(v);
        }
      }}
      onBlur={() => commit(text)}
      onKeyDown={onKey}
    />
  );
}

const HISTORY_MAX = 15;
const HISTORY_KEY = "exotools.history";

/** One query history shared by every tool (hosts, IPs, domains), persisted in localStorage. */
const historyStore = (() => {
  const load = (k: string): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(k) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  let items = load(HISTORY_KEY);
  // One-time merge of the old per-tool lists ("exotools.history.<tool>").
  try {
    const old = Object.keys(localStorage).filter((k) => k.startsWith(HISTORY_KEY + "."));
    if (old.length) {
      for (const k of old) {
        items = [...items, ...load(k).filter((x) => !items.includes(x))];
        localStorage.removeItem(k);
      }
      items = items.slice(0, HISTORY_MAX);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
    }
  } catch {
    /* storage unavailable */
  }
  const subs = new Set<() => void>();
  return {
    get: () => items,
    subscribe: (f: () => void) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    set: (next: string[]) => {
      items = next.slice(0, HISTORY_MAX);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(items));
      } catch {
        /* storage unavailable */
      }
      subs.forEach((f) => f());
    },
  };
})();

/** Starred queries: shown first in every tool, survive "Clear". */
const FAV_KEY = "exotools.favorites";
const favStore = (() => {
  let items: string[] = [];
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) ?? "[]");
    if (Array.isArray(v)) items = v.filter((x) => typeof x === "string");
  } catch {
    /* storage unavailable */
  }
  const subs = new Set<() => void>();
  return {
    get: () => items,
    subscribe: (f: () => void) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    set: (next: string[]) => {
      items = next;
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify(items));
      } catch {
        /* storage unavailable */
      }
      subs.forEach((f) => f());
    },
  };
})();

export function useHistory(_tool?: string) {
  const items = useSyncExternalStore(historyStore.subscribe, historyStore.get);
  const favorites = useSyncExternalStore(favStore.subscribe, favStore.get);
  return {
    items,
    favorites,
    /** The same address saved with stray characters ("example.com\\") goes away; a network ("10.0.0.0/24") stays. */
    add: (q: string) => q && historyStore.set([q, ...historyStore.get().filter((x) => x !== q && (x.includes("/") || cleanHost(x) !== q))]),
    remove: (q: string) => historyStore.set(historyStore.get().filter((x) => x !== q)),
    /** Clears the recent list; favorites stay. */
    clear: () => historyStore.set([]),
    toggleFavorite: (q: string) => {
      const f = favStore.get();
      if (f.includes(q)) {
        favStore.set(f.filter((x) => x !== q));
        // Un-starred item goes back to the top of the recent list.
        historyStore.set([q, ...historyStore.get().filter((x) => x !== q)]);
      } else favStore.set([...f, q]);
    },
    listId: "hist-shared",
  };
}

export function HistoryBar({ history, onPick }: { history: ReturnType<typeof useHistory>; onPick: (q: string) => void }) {
  const favs = history.favorites;
  const recent = history.items.filter((q) => !favs.includes(q));
  if ((!favs.length && !recent.length) || import.meta.env.VITE_SHOTS) return null;
  const chip = (q: string, fav: boolean) => (
    <span key={q} className={"chip" + (fav ? " fav" : "")}>
      <button
        type="button"
        className="chip-star"
        onClick={() => history.toggleFavorite(q)}
        title={fav ? t("Remove from favorites") : t("Add to favorites (kept when history is cleared)")}
      >
        {fav ? "★" : "☆"}
      </button>
      <button type="button" className="chip-main mono" onClick={() => onPick(q)} title={t("Run again")}>
        {q}
      </button>
      {fav ? null : (
        <button type="button" className="chip-x" onClick={() => history.remove(q)} title={t("Remove from history")}>
          ×
        </button>
      )}
    </span>
  );
  return (
    <div className="history">
      {favs.length ? (
        <>
          <span className="muted">{t("Favorites:")}</span>
          {favs.map((q) => chip(q, true))}
          {recent.length ? <span className="history-sep" /> : null}
        </>
      ) : null}
      {recent.length ? (
        <>
          <span className="muted">{t("Recent:")}</span>
          {recent.map((q) => chip(q, false))}
          <button type="button" className="btn ghost small" onClick={history.clear} title={t("Clear recent (favorites stay)")}>
            {t("Clear")}
          </button>
        </>
      ) : null}
      <datalist id={history.listId}>
        {[...favs, ...recent].map((q) => (
          <option key={q} value={q} />
        ))}
      </datalist>
    </div>
  );
}

/** Columns whose width the user drags. Kept per table; a double click gives a column its own width back.
 *  `n` counts from 1; `from` is the window width below which the table has another layout. */
export function useColumns(table: string, from: number) {
  const key = `exotools.columns.${table}`;
  const [widths, setWidths] = useState<Record<number, number>>(() => {
    try {
      const saved = Object.entries(JSON.parse(localStorage.getItem(key) ?? "{}") ?? {});
      return Object.fromEntries(saved.filter(([n, w]) => /^\d+$/.test(n) && typeof w === "number" && w >= COL_MIN && w <= COL_MAX)) as Record<number, number>;
    } catch {
      return {};
    }
  });
  const change = (n: number, w: number | null) =>
    setWidths((old) => {
      const next = { ...old };
      if (w == null) delete next[n];
      else next[n] = Math.round(Math.min(COL_MAX, Math.max(COL_MIN, w)));
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Not kept, that is all.
      }
      return next;
    });
  const drag = useRef<{ x: number; w: number } | null>(null);

  const grip = (n: number) => (
    <span
      className="col-grip"
      title={t("Drag to change the width, double-click to reset")}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        change(n, null);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: e.currentTarget.closest("th")!.getBoundingClientRect().width };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d && e.clientX !== d.x) change(n, d.w + e.clientX - d.x);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
    />
  );
  const rules = Object.entries(widths)
    .map(([n, w]) => `[data-cols="${table}"] tr > :nth-child(${n}):not([colspan]){width:${w}px;min-width:${w}px;max-width:${w}px;overflow:hidden;text-overflow:ellipsis;--col-max:none}`)
    .join("\n");
  const style = rules ? <style>{`@media (min-width:${from}px){\n${rules}\n}`}</style> : null;
  return { grip, style };
}
const COL_MIN = 48;
const COL_MAX = 900;
