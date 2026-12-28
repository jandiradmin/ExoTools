/* LAN Chat: which parts of a message are links and addresses. No lookbehind in the patterns: old WebKit does not know it. */

export type Part =
  | { kind: "text"; text: string }
  /** Opens in the browser. */
  | { kind: "url"; text: string; url: string }
  /** An IP address or a host name: a menu of tools. `web` is what "Open in browser" opens. */
  | { kind: "addr"; text: string; addr: string; web: string }
  /** A network such as 192.168.1.0/24. */
  | { kind: "net"; text: string; net: string };

// Bare names only with a well-known ending: "report.txt", "main.rs" and "ExoIPtools.app" are not sites.
const ENDINGS =
  "com|net|org|info|biz|io|dev|top|xyz|online|site|shop|cloud|tech|pro|tv|me|eu|ua|укр|ru|рф|by|kz|pl|cz|sk|de|at|ch|fr|be|nl|lu|it|es|pt|uk|ie|se|no|fi|dk|ee|lv|lt|ro|bg|hu|gr|tr|il|us|ca|au|nz|jp|cn|kr|in|br|local|lan|home|arpa";
const HOST = new RegExp(`^((?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?\\.)+(?:${ENDINGS}))(:\\d{1,5})?([/?#].*)?$`, "iu");
const IP4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d{1,5})?([/?#].*)?$/;

const ip4 = (s: string) => s.split(".").every((n) => Number(n) <= 255 && String(Number(n)) === n);
function ip6(s: string): boolean {
  const a = s.replace(/%\w+$/, "");
  if (!/^[0-9a-f:]+$/i.test(a) || !/\d/.test(a) || a.includes(":::")) return false;
  const halves = a.split("::");
  if (halves.length > 2) return false;
  const groups = halves.flatMap((h) => (h ? h.split(":") : []));
  return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) && (halves.length === 2 ? groups.length > 0 && groups.length < 8 : groups.length === 8);
}
const scheme = (port?: string) => (port === ":443" || port === ":8443" ? "https" : "http");

function address(s: string): Part | null {
  let m = IP4.exec(s);
  if (m && ip4(m[1])) {
    const bits = /^\/(\d{1,2})$/.exec(m[3] ?? "");
    if (bits && !m[2] && Number(bits[1]) <= 32) return { kind: "net", text: s, net: s };
    return { kind: "addr", text: s, addr: m[1], web: `${scheme(m[2])}://${s}` };
  }
  m = /^([0-9a-f:]+)\/(\d{1,3})$/i.exec(s);
  if (m && ip6(m[1]) && Number(m[2]) <= 128) return { kind: "net", text: s, net: s };
  if (ip6(s)) return { kind: "addr", text: s, addr: s, web: `http://[${s.replace(/%.*/, "")}]/` };
  m = HOST.exec(s);
  if (!m) return null;
  const local = /\.(local|lan|home|arpa)$/i.test(m[1]);
  const web = `${local || (m[2] && scheme(m[2]) === "http") ? "http" : "https"}://${s}`;
  if (/^www\./i.test(s)) return { kind: "url", text: s, url: web };
  // The tools want the name as DNS knows it: пример.укр → xn--….
  return { kind: "addr", text: s, addr: /^[\x00-\x7f]*$/.test(m[1]) ? m[1] : new URL(`http://${m[1]}`).hostname, web };
}

/** Punctuation that ends the sentence and not the link. A closing bracket stays if it was opened inside. */
function trimEnd(s: string): string {
  for (;;) {
    const c = s[s.length - 1];
    if (c === ")" ? s.split("(").length < s.split(")").length : /[.,;:!?'…\]}*]/.test(c ?? "") && !s.endsWith("::")) s = s.slice(0, -1);
    else return s;
  }
}

/** Splits a message; the texts of the parts put together are the message, unchanged. */
export function linkify(text: string): Part[] {
  const out: Part[] = [];
  const plain = (s: string) => {
    const last = out[out.length - 1];
    if (!s) return;
    if (last?.kind === "text") last.text += s;
    else out.push({ kind: "text", text: s });
  };
  for (const word of text.match(/[\s<>"«»“”„|`]+|[^\s<>"«»“”„|`]+/g) ?? []) {
    const at = word.search(/https?:\/\/[^\s/]/i);
    const before = at < 0 ? word : word.slice(0, at);
    for (const piece of before.match(/[,;=()[\]{}'*]+|[^,;=()[\]{}'*]+/g) ?? []) {
      // "ip=10.0.0.1" and "1.1.1.1,8.8.8.8": each address on its own.
      const s = trimEnd(piece);
      const a = s ? address(s) : null;
      if (a) {
        out.push(a);
        plain(piece.slice(s.length));
      } else plain(piece);
    }
    if (at < 0) continue;
    const url = trimEnd(word.slice(at));
    let ok = false;
    try {
      ok = /^https?:$/.test(new URL(url).protocol);
    } catch {
      /* not a link */
    }
    if (ok) out.push({ kind: "url", text: url, url });
    else plain(url);
    plain(word.slice(at + url.length));
  }
  return out;
}
