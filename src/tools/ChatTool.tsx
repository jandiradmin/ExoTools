import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ANDROID, api, ChatEvent, ChatPerson, copy, errText, MOBILE, openFeedback, shareBox, STORE } from "../lib/api";
import { BlockedPerson, clean, deviceId, loadBlocked, loadFilter, reportText, saveBlocked, saveFilter } from "../lib/chatguard";
import { plural, t, currentLang } from "../lib/i18n";
import { AddressLink, CopyButton, ErrorBox, Field, LinkedText } from "../lib/ui";

type FileState = "preparing" | "offered" | "shared" | "receiving" | "saved" | "failed";
type Item =
  | { key: number; type: "note"; text: string }
  | { key: number; type: "text"; mine: boolean; from: string; name: string; ip: string; text: string; at: number }
  | {
      key: number;
      type: "file";
      mine: boolean;
      from: string;
      name: string;
      ip: string;
      at: number;
      file: string;
      fileName: string;
      size: number;
      done: number;
      state: FileState;
      path?: string;
      error?: string;
      to: string[];
    };
type FileItem = Extract<Item, { type: "file" }>;

const IOS = MOBILE && !ANDROID;
const MAC = /Mac/.test(navigator.userAgent);
const NAME_KEY = "exotools.chat.name";
const MAX_FILE = 1024 ** 3;
const PART = 768 * 1024; // a multiple of 3, so every piece is whole base64

function sizeText(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

function base64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(currentLang(), { hour: "2-digit", minute: "2-digit" });

/** A colour per name, readable on both themes. */
function hue(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
}

export function ChatTool() {
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? "");
  const [password, setPassword] = useState("");
  const [joined, setJoined] = useState<null | { name: string; secret: boolean }>(null);
  const [joining, setJoining] = useState(false);
  const [people, setPeople] = useState<ChatPerson[]>([]);
  const [locked, setLocked] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [banned, setBanned] = useState(loadBlocked);
  const [filter, setFilter] = useState(loadFilter);
  /** Whose menu is open, and for which message. */
  const [menu, setMenu] = useState<null | { id: string; name: string; item?: Exclude<Item, { type: "note" }> }>(null);
  const [notice, setNotice] = useState("");
  // Apple wants the filter in its stores always on.
  const hide = filter || STORE;
  const show = (s: string) => (hide ? clean(s) : s);
  const nextKey = useRef(1);
  const known = useRef(new Map<string, string>());
  const session = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  type NewItem = Item extends infer I ? (I extends Item ? Omit<I, "key"> : never) : never;
  const add = useCallback((i: NewItem) => setItems((l) => [...l.slice(-999), { ...i, key: nextKey.current++ } as Item]), []);
  const patchFile = useCallback(
    (file: string, p: Partial<FileItem> | ((f: FileItem) => Partial<FileItem>)) =>
      setItems((l) => l.map((i) => (i.type === "file" && i.file === file ? { ...i, ...(typeof p === "function" ? p(i) : p) } : i))),
    [],
  );

  // Text sent here from another tool ("Send to chat") lands in the message box, to be checked and sent by hand.
  useEffect(() => {
    const take = () => {
      const s = shareBox.take();
      if (!s) return;
      setDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n${s}` : s));
      setTimeout(() => box.current?.focus(), 50);
    };
    take();
    window.addEventListener("exotools:share", take);
    return () => window.removeEventListener("exotools:share", take);
  }, []);

  useEffect(() => () => void api.chatLeave().catch(() => {}), []);

  // iOS takes the connections of a suspended app away.
  useEffect(() => {
    if (!IOS || !joined) return;
    let left = 0;
    const on = () => {
      if (document.hidden) left = Date.now();
      else if (left && Date.now() - left > 3000) api.chatWake().catch(() => {});
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [joined]);

  // iOS lays its keyboard over the page and pushes the page up: fit the chat into what is left instead.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!IOS || !joined || !vv) return;
    const fit = () => {
      const el = root.current;
      if (!el) return;
      // innerHeight shrinks together with the visible part here; the document does not.
      const keyboard = document.documentElement.clientHeight - vv.height > 120 && el.contains(document.activeElement);
      if (!keyboard) {
        el.style.height = el.style.minHeight = "";
        return;
      }
      // Set straight to the new height: clearing it first would make the list jump to its top.
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.minHeight = "0";
      el.style.height = `${Math.max(180, vv.height - top - 12)}px`;
      window.scrollTo(0, 0);
    };
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    fit();
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
    };
  }, [joined]);

  // Follow new messages unless the reader has scrolled up.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  // The list gets shorter when a phone's keyboard opens or the message box grows: keep the last message in view.
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const o = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    o.observe(el);
    return () => o.disconnect();
  }, [joined]);

  // The message box grows with its text.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight + 2, 180) + "px";
  }, [draft, joined]);

  const onEvent = (e: ChatEvent) => {
    const unread = () => window.dispatchEvent(new Event("exotools:unread"));
    switch (e.kind) {
      case "people": {
        const now = new Map(e.people.map((p) => [p.id, p.name]));
        for (const [id, n] of now) if (!known.current.has(id)) add({ type: "note", text: t("{name} joined", { name: n }) });
        for (const [id, n] of known.current) if (!now.has(id)) add({ type: "note", text: t("{name} left", { name: n }) });
        known.current = now;
        setPeople(e.people);
        setLocked(e.locked);
        if (e.people.length) setBlocked(false);
        break;
      }
      case "message":
        add({ type: "text", mine: false, from: e.from, name: e.name, ip: e.ip, text: e.text, at: e.atMs });
        unread();
        break;
      case "file":
        add({ type: "file", mine: false, from: e.from, name: e.name, ip: e.ip, at: e.atMs, file: e.file, fileName: e.fileName, size: e.size, done: 0, state: "offered", to: [] });
        unread();
        break;
      case "progress":
        patchFile(e.file, { done: e.done });
        break;
      case "saved":
        patchFile(e.file, { state: "saved", path: e.path });
        break;
      case "failed":
        patchFile(e.file, e.message === "Cancelled" ? { state: "offered", done: 0 } : { state: "failed", error: e.message });
        break;
      case "delivered":
        patchFile(e.file, (f) => ({ to: f.to.includes(e.name) ? f.to : [...f.to, e.name] }));
        break;
      case "blocked":
        setBlocked(true);
        break;
    }
  };

  const join = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || joining) return;
    setError(null);
    setJoining(true);
    setBlocked(false);
    known.current = new Map();
    const mine = ++session.current;
    try {
      // Events of a room we have already left are dropped.
      await api.chatJoin(n, password, deviceId(), banned, (ev) => mine === session.current && onEvent(ev));
      localStorage.setItem(NAME_KEY, n);
      setJoined({ name: n, secret: !!password });
      setPassword("");
      // On a phone this would open the keyboard over the list.
      if (!MOBILE) setTimeout(() => box.current?.focus(), 50);
    } catch (err) {
      setError(errText(err));
    } finally {
      setJoining(false);
    }
  };

  const leave = async () => {
    session.current++;
    await api.chatLeave().catch(() => {});
    setJoined(null);
    setPeople([]);
    setLocked(0);
    setItems([]);
    setError(null);
    setMenu(null);
    setNotice("");
  };

  const ban = async (id: string) => {
    setMenu(null);
    try {
      const p = await api.chatBlock(id);
      known.current.delete(id); // no "left" note
      const l = [...banned.filter((b) => !(b.device ? b.device === p.device : b.ip === p.ip)), p];
      setBanned(l);
      saveBlocked(l);
      setItems((all) => all.filter((i) => i.type === "note" || i.from !== id));
    } catch (err) {
      setError(t(errText(err)));
    }
  };
  const unban = (p: BlockedPerson) => {
    const l = banned.filter((b) => b !== p);
    setBanned(l);
    saveBlocked(l);
    api.chatSetBlocked(l).catch(() => {});
  };
  const report = async () => {
    if (!menu) return;
    const i = menu.item;
    await copy(reportText(__APP_VERSION__, menu.name, i?.at ?? null, i ? (i.type === "text" ? i.text : i.fileName) : null));
    if (i) setItems((all) => all.filter((x) => x.key !== i.key));
    setMenu(null);
    setNotice(t("The report is copied. Paste it on the page that opened: the developer reads every message. If nothing opened: exokey.top/feedback"));
    openFeedback().catch(() => {});
  };
  const bans = banned.length ? (
    <details className="chat-bans">
      <summary>{t("Blocked people: {n}", { n: String(banned.length) })}</summary>
      {banned.map((b, i) => (
        <span key={i} className="pill">
          {show(b.name)}{" "}
          <button type="button" className="btn ghost small" onClick={() => unban(b)}>
            {t("Unblock")}
          </button>
        </span>
      ))}
    </details>
  ) : null;

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = show(draft.trimEnd());
    if (!text.trim() || !people.length || !joined) return;
    setError(null);
    try {
      if ((await api.chatSend(text)) === 0) throw new Error(t("The message did not reach anyone."));
      atEnd.current = true;
      add({ type: "text", mine: true, from: "", name: joined.name, ip: "", text, at: Date.now() });
      setDraft("");
      box.current?.focus();
    } catch (err) {
      setError(t(errText(err)));
    }
  };

  const offer = async (files: File[]) => {
    if (!joined) return;
    setError(null);
    for (const f of files) {
      if (f.size > MAX_FILE) {
        setError(t("Files up to 1 GB can be sent."));
        continue;
      }
      let id = "";
      try {
        id = await api.chatFileBegin(f.name, f.size);
        atEnd.current = true;
        add({ type: "file", mine: true, from: "", name: joined.name, ip: "", at: Date.now(), file: id, fileName: f.name, size: f.size, done: 0, state: "preparing", to: [] });
        for (let at = 0; at < f.size; at += PART) {
          await api.chatFileChunk(id, await base64(f.slice(at, at + PART)));
          patchFile(id, { done: Math.min(at + PART, f.size) });
        }
        if ((await api.chatFileOffer(id)) === 0) throw new Error(t("The file did not reach anyone."));
        patchFile(id, { state: "shared" });
      } catch (err) {
        if (id) patchFile(id, { state: "failed", error: t(errText(err)) });
        else setError(t(errText(err)));
      }
    }
  };

  const accept = (f: FileItem) => {
    patchFile(f.file, { state: "receiving", done: 0, error: undefined });
    api.chatFileAccept(f.file).catch((err) => patchFile(f.file, { state: "failed", error: errText(err) }));
  };

  if (!joined)
    return (
      <div className="tool">
        <form className="toolbar form" onSubmit={join}>
          <Field label={t("Your name")} grow>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t("How others will see you")} autoComplete="off" data-main />
          </Field>
          <Field label={t("Room password (optional)")} grow>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <button type="submit" className="btn primary" disabled={joining || !name.trim()}>
            {joining ? <span className="spinner" /> : null}
            {t("Join")}
          </button>
        </form>
        <ErrorBox error={error ? t(error) : null} />
        {draft ? <div className="statusline">{t("Your report is ready: join the chat to send it.")}</div> : null}
        <div className="card chat-about">
          <p>{t("Messages and files between copies of ExoIPtools on the same local network. No server and no internet needed.")}</p>
          <ul>
            <li>{t("Open LAN Chat on the other computers and press Join. They find each other by themselves.")}</li>
            <li>{t("Everyone with the same password is in one room. Without a password, anyone on this network can join.")}</li>
            <li>{t("Traffic between the computers is encrypted. History is kept only until you leave.")}</li>
            {IOS ? (
              <li>{t("Other devices need ExoIPtools 0.13.0 or newer. The chat pauses while the iPhone is locked or another app is open.")}</li>
            ) : (
              <li>{t("Windows may ask to allow ExoIPtools on private networks: allow it, or other Windows computers may not find this one.")}</li>
            )}
            <li>
              {t("By joining you agree to the rules: no insults, threats, sexual or illegal content. You can report or block anyone with the ⋯ button.")}{" "}
              <button type="button" className="linklike" onClick={() => openFeedback().catch(() => {})}>
                {t("Contact the developer")}
              </button>
            </li>
          </ul>
          {STORE ? null : (
            <label className="check">
              <input
                type="checkbox"
                checked={filter}
                onChange={(e) => {
                  setFilter(e.target.checked);
                  saveFilter(e.target.checked);
                }}
              />
              {t("Hide offensive words")}
            </label>
          )}
          {bans}
        </div>
      </div>
    );

  return (
    <div className="tool chat" ref={root}>
      <div className="chat-head">
        <span className="chat-dot" />
        <b>{joined.name}</b>
        <span className="muted">{joined.secret ? t("room with a password") : t("open room")}</span>
        {people.map((p) => (
          <button key={p.id} type="button" className="pill chat-person" title={p.ip} onClick={() => setMenu({ id: p.id, name: p.name })}>
            {show(p.name)}
          </button>
        ))}
        <span className="spacer" />
        <button type="button" className="btn small" onClick={leave}>
          {t("Leave")}
        </button>
      </div>
      {bans}
      {menu ? (
        <div className="card chat-menu" role="dialog" aria-label={show(menu.name)}>
          <b>{show(menu.name)}</b>
          <button type="button" className="btn small" onClick={report}>
            {t(menu.item ? "Report message" : "Report person")}
          </button>
          <button type="button" className="btn small" onClick={() => ban(menu.id)}>
            {t("Block")}
          </button>
          <button type="button" className="btn ghost small" onClick={() => setMenu(null)}>
            {t("Cancel")}
          </button>
        </div>
      ) : null}
      {notice ? <div className="statusline">{notice}</div> : null}
      {blocked ? (
        <div className="error">
          {IOS ? t("ExoIPtools may not use the local network. Turn it on in Settings → Privacy & Security → Local Network, then join again.") : t("macOS does not let ExoIPtools use the local network. Turn it on in System Settings → Privacy & Security → Local Network, then join again.")}
        </div>
      ) : null}
      {locked ? (
        <div className="statusline">
          {plural(
            locked,
            [`${locked} more device is in the chat with a different password.`, `${locked} more devices are in the chat with a different password.`],
            [`Ще ${locked} пристрій у чаті з іншим паролем.`, `Ще ${locked} пристрої в чаті з іншим паролем.`, `Ще ${locked} пристроїв у чаті з іншим паролем.`],
            [`Ещё ${locked} устройство в чате с другим паролем.`, `Ещё ${locked} устройства в чате с другим паролем.`, `Ещё ${locked} устройств в чате с другим паролем.`],
            [`${locked} autre appareil est dans le chat avec un mot de passe différent.`, `${locked} autres appareils sont dans le chat avec un mot de passe différent.`],
          )}
        </div>
      ) : null}
      <div
        className="card chat-list"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {items.map((i) =>
          i.type === "note" ? (
            <div key={i.key} className="chat-note">
              {i.text}
            </div>
          ) : (
            <div key={i.key} className={"chat-msg" + (i.mine ? " mine" : "")}>
              <div className="chat-by">
                {i.mine ? null : (
                  <b style={{ color: `hsl(${hue(i.name)} 65% 42%)` }}>{show(i.name)}</b>
                )}
                {i.ip ? <span className="chat-ip"><AddressLink value={i.ip} /></span> : null}
                <span>{clock(i.at)}</span>
                {i.type === "text" ? <CopyButton text={() => i.text} /> : null}
                {i.mine ? null : (
                  <button type="button" className="btn ghost small chat-more" aria-label={t("Report or block")} title={t("Report or block")} onClick={() => setMenu({ id: i.from, name: i.name, item: i })}>
                    ⋯
                  </button>
                )}
              </div>
              {i.type === "text" ? (
                <div className={"chat-text" + (/\n.* {3}/.test(i.text) ? " report" : "")}><LinkedText text={i.text} show={i.mine ? undefined : show} /></div>
              ) : (
                <FileCard f={i} fileName={i.mine ? i.fileName : show(i.fileName)} onAccept={() => accept(i)} onCancel={() => api.chatFileCancel(i.file).catch(() => {})} />
              )}
            </div>
          ),
        )}
        {!people.length ? (
          <div className="chat-note">{t("No one else is here yet. Open LAN Chat on another computer in this network.")}</div>
        ) : null}
      </div>
      <ErrorBox error={error} />
      <form className="chat-send" onSubmit={send}>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            offer(files);
          }}
        />
        <button type="button" className="btn" disabled={!people.length} onClick={() => picker.current?.click()} title={t("Send a file")} aria-label={t("Send a file")}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />
          </svg>
        </button>
        <textarea
          ref={box}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={MOBILE ? t("Message") : t(MAC ? "Message (⌘ or Ctrl+Enter: send)" : "Message (Ctrl+Enter: send)")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {/* Keeps the focus in the message box, and with it a phone's keyboard open. */}
        <button type="submit" className="btn primary" disabled={!draft.trim() || !people.length} onMouseDown={(e) => e.preventDefault()}>
          {t("Send")}
        </button>
      </form>
    </div>
  );
}

function FileCard({ f, fileName, onAccept, onCancel }: { f: FileItem; fileName: string; onAccept: () => void; onCancel: () => void }) {
  const moving = f.state === "preparing" || f.state === "receiving";
  const pct = f.size ? Math.round((100 * f.done) / f.size) : 100;
  return (
    <div className="chat-file">
      <div className="chat-file-name">{fileName}</div>
      <div className="muted chat-file-info">
        {sizeText(f.size)}
        {moving ? ` · ${pct}%` : null}
        {f.state === "shared" ? " · " + (f.to.length ? t("received by: {names}", { names: f.to.join(", ") }) : t("offered, waiting for someone to download it")) : null}
        {f.state === "saved" ? " · " + (IOS ? t("saved: Files → On My iPhone → ExoIPtools") : t("saved to Downloads")) : null}
      </div>
      {moving ? (
        <div className="upd-progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {f.state === "failed" ? <div className="bad chat-file-info">{t(f.error ?? "")}</div> : null}
      {!f.mine ? (
        <div className="chat-file-btns">
          {f.state === "offered" || f.state === "failed" ? (
            <button type="button" className="btn small primary" onClick={onAccept}>
              {f.state === "failed" ? t("Try again") : t("Download file")}
            </button>
          ) : null}
          {f.state === "receiving" ? (
            <button type="button" className="btn small" onClick={onCancel}>
              {t("Cancel")}
            </button>
          ) : null}
          {f.state === "saved" && !MOBILE ? (
            <button type="button" className="btn small" onClick={() => api.chatReveal(f.path!).catch(() => {})}>
              {t("Show in folder")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
