/**
 * What was typed or pasted -> a bare host or IP. Same rules as the backend's clean_host (lib.rs):
 * scheme, credentials, port and path go away, and so does everything that cannot be in a name:
 * spaces, quotes, brackets, slashes.
 */
export function cleanHost(input: string): string {
  const words = input
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "")
    .replace(/\s+\./g, ".")
    .trim()
    .split(/\s+/)
    .map(cleanWord)
    .filter(Boolean);
  if (words.length > 1 && /^as$/i.test(words[0]) && /^\d+$/.test(words[1])) return "AS" + words[1];
  // "IP: 1.2.3.4", "- example.com": the word that looks like an address.
  const s = words.find((w) => /[.:]/.test(w)) ?? words[0] ?? "";
  return s.toLowerCase().replace(/^as(\d+)$/, "AS$1");
}

function cleanWord(word: string): string {
  let s = lead(word).replace(/^[a-z][a-z0-9+.-]*:[/\\]{2,}/i, "");
  s = s.split(/[/\\?#]/)[0];
  s = lead(s.slice(s.lastIndexOf("@") + 1));
  if (s.startsWith("[")) s = s.slice(1).split("]")[0];
  s = s.split(/[;|<>"'`(){}[\]«»“”„]/)[0];
  // Number keypads have a comma instead of the dot.
  if (/^\d+([.,]\d+){3},?$/.test(s)) s = s.replace(/,$/, "").replace(/,/g, ".");
  s = s.split(",")[0];
  // An IPv6 or MAC address keeps its colons, "host:port" does not.
  if (/^[0-9a-f:.]*:[0-9a-f.]*:[0-9a-f:.]*(%[\w.-]+)?$/i.test(s)) return s.replace(/\.+$/, "");
  s = s.split(/[:%]/)[0].replace(/[^\p{L}\p{M}\p{N}._-]/gu, "");
  return s.replace(/^[.-]+|[.-]+$/g, "");
}

/** Without what cannot start an address. */
const lead = (s: string) => s.replace(/^[^\p{L}\p{N}_:[]+/u, "");

/** What was typed as a DNS server: "1,1,1,1" -> "1.1.1.1", "@ns1.example.com." -> "ns1.example.com"; a port stays. */
export function cleanDnsServer(input: string): string {
  const s = input.replace(/[^\p{L}\p{M}\p{N}.,:_[\]%-]/gu, "").replace(/,/g, ".").replace(/^[.-]+|[.-]+$/g, "").toLowerCase();
  // Brackets only as in "[2001:db8::1]:53".
  return /^\[[0-9a-f:.]+(%[\w.-]+)?\](:\d+)?$/.test(s) ? s : s.replace(/[[\]]/g, "");
}
