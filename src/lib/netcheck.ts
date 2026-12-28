/**
 * Internet check: turns the facts from src-tauri/src/check.rs into a list of steps and an answer in plain words.
 * No imports, so that scripts/test-netcheck.mjs can run it. Texts are English keys for t().
 */

export interface Probe {
  ip: string;
  sent: number;
  got: number;
  ms?: number | null;
  error?: string | null;
}

export type CheckEvent =
  | { kind: "link"; iface?: string | null; dev: string; media: string; ip?: string | null; gateway?: string | null }
  | { kind: "router"; probe?: Probe | null }
  | { kind: "internet"; probes: Probe[]; tcp: boolean }
  | { kind: "dns"; ok: boolean; ms: number; error?: string | null; direct?: boolean | null }
  | { kind: "web"; open?: boolean | null; secure: boolean; error?: string | null; date?: string | null }
  | { kind: "ipv6"; have: boolean; works: boolean }
  | { kind: "done" };

type Fact<K extends CheckEvent["kind"]> = Extract<CheckEvent, { kind: K }>;
export interface Facts {
  link?: Fact<"link">;
  router?: Fact<"router">;
  internet?: Fact<"internet">;
  dns?: Fact<"dns">;
  web?: Fact<"web">;
  ipv6?: Fact<"ipv6">;
  /** Signal of the Wi-Fi network this device is on, dBm. */
  rssi?: number | null;
  /** How far this device's clock is off, minutes. */
  clock?: number | null;
}

export type Tone = "good" | "warn" | "bad" | "off";
export interface Say {
  text: string;
  vars?: Record<string, string | number>;
}
export interface Step {
  id: "link" | "wifi" | "router" | "internet" | "dns" | "web" | "ipv6";
  label: string;
  tone: Tone;
  /** Parts of the line, shown with dots between them. */
  say: Say[];
}
export interface Finding extends Say {
  tone: "warn" | "bad";
  advice: Say;
  /** Open a web page to reach the sign-in page. */
  signIn?: boolean;
}

/** Lost pings that mean trouble, percent. One lost out of twenty may be chance. */
const LOSSY = 10;
const lossOf = (p: Probe) => Math.round((1 - p.got / p.sent) * 100);
const plain = (text: string): Say => ({ text });
const vpn = (dev?: string) => /^(utun|tun|tap|ppp|wg|ipsec)\d/i.test(dev ?? "");
const cellular = (dev?: string) => /^(pdp_ip|rmnet|ccmni)/i.test(dev ?? "");

/** The better of the two addresses: one server may be busy, the line itself is not worse than that. */
function best(f: Facts): Probe | undefined {
  return f.internet?.probes.filter((p) => p.got > 0).sort((a, b) => b.got - a.got || (a.ms ?? 0) - (b.ms ?? 0))[0];
}

/** Undefined: not known yet. */
export function online(f: Facts): boolean | undefined {
  if (best(f) || f.internet?.tcp || f.web?.secure || f.web?.open) return true;
  return f.internet ? false : undefined;
}

/**
 * Most pings are gone, yet names and secure pages come at once: the network cuts pings down, the data arrives.
 * With such a real loss no page would open in time.
 */
function pingCut(f: Facts): boolean {
  const p = best(f);
  return !!p && lossOf(p) >= 50 && !!f.web?.secure && !!f.dns?.ok && f.dns.ms < 500;
}

const signIn = (f: Facts) => f.web?.open === false && !f.web.secure;

function pingSay(p: Probe): Say[] {
  const out = [{ text: "{n} ms", vars: { n: p.ms == null ? "?" : p.ms < 10 ? p.ms.toFixed(1) : Math.round(p.ms) } }];
  return lossOf(p) ? [...out, { text: "lost {n}%", vars: { n: lossOf(p) } }] : out;
}

export function stepsOf(f: Facts): Step[] {
  const out: Step[] = [];
  const add = (id: Step["id"], label: string, tone: Tone, ...say: Say[]) => out.push({ id, label, tone, say });
  const { link, router, internet, dns, web, ipv6 } = f;
  if (link) {
    const own = link.ip?.startsWith("169.254.");
    if (!link.iface) add("link", "Network", "bad", plain("not connected"));
    else {
      const kind = vpn(link.dev) ? [plain("VPN")] : cellular(link.dev) ? [plain("mobile data")] : [];
      add("link", "Network", own ? "bad" : "good", plain(link.iface), ...kind, ...(link.ip ? [plain(link.ip)] : []));
    }
  }
  if (f.rssi) add("wifi", "Wi-Fi signal", f.rssi < -75 ? "warn" : "good", { text: "{n} dBm", vars: { n: f.rssi } });
  if (router && link?.iface) {
    const p = router.probe;
    const addr = link.gateway ? [plain(link.gateway)] : [];
    if (!p) add("router", "Router", "off", plain("address not known, skipped"));
    else if (p.got) add("router", "Router", routerSick(f) ? "warn" : "good", ...addr, ...pingSay(p));
    // Many routers keep quiet; that is a fault only when nothing works behind them.
    else add("router", "Router", online(f) === false ? "bad" : "off", ...addr, plain("does not answer ping"));
  }
  if (internet) {
    const p = best(f);
    if (p && !pingCut(f)) add("internet", "Internet", lossOf(p) >= LOSSY || (p.ms ?? 0) > 150 ? "warn" : "good", ...pingSay(p));
    else if (online(f)) add("internet", "Internet", "good", plain("works, ping is blocked"));
    else add("internet", "Internet", "bad", plain("no connection"));
  }
  if (dns && online(f)) {
    if (dns.ok) add("dns", "DNS (names of sites)", dns.ms > 1000 ? "warn" : "good", { text: "{n} ms", vars: { n: Math.round(dns.ms) } });
    else add("dns", "DNS (names of sites)", "bad", plain("does not work"));
  }
  if (web && ((online(f) && dns?.ok) || signIn(f))) {
    if (signIn(f)) add("web", "Web pages", "warn", plain("a sign-in page answers instead"));
    else if (web.secure) add("web", "Web pages", "good", plain("open"));
    else add("web", "Web pages", "bad", plain("do not open"), ...(web.error ? [plain(web.error)] : []));
  }
  if (ipv6 && online(f)) {
    if (ipv6.works) add("ipv6", "IPv6", "good", plain("works"));
    else if (ipv6.have) add("ipv6", "IPv6", "warn", plain("does not work"));
    else add("ipv6", "IPv6", "off", plain("not provided, that is fine"));
  }
  return out;
}

/** The trouble starts before the router: lost or slow pings there, and behind it as well. */
function routerSick(f: Facts): boolean {
  const [r, i] = [f.router?.probe, best(f)];
  if (!r?.got || !i || pingCut(f)) return false;
  return (lossOf(r) >= LOSSY && lossOf(i) >= LOSSY) || ((r.ms ?? 0) > 80 && (i.ms ?? 0) > 80);
}

/** What is wrong, the main thing first; empty when all is well. Call it when the check is over. */
export function findings(f: Facts): Finding[] {
  const bad = (text: string, advice: string, more: Partial<Finding> = {}): Finding => ({ tone: "bad", text, advice: plain(advice), ...more });
  const { link, router, dns, web } = f;
  if (!link?.iface) return [bad("This device is not connected to any network.", "Turn on Wi-Fi and choose your network, or plug in the cable.")];
  if (signIn(f)) return [bad("This Wi-Fi wants you to sign in first.", "Open the sign-in page and accept the terms. Hotels, cafés and airports do this.", { signIn: true })];
  if (!online(f)) {
    if (link.ip?.startsWith("169.254."))
      return [bad("The router did not give this device an address.", "Turn Wi-Fi off and on, or replug the cable. If it does not help, restart the router.")];
    if (vpn(link.dev)) return [bad("There is no internet through the VPN.", "Turn the VPN off and check again.")];
    if (cellular(link.dev)) return [bad("There is no internet over mobile data.", "Turn airplane mode on and off. Check that mobile data is allowed and paid for.")];
    if (router?.probe?.got)
      return [bad("The router works, but there is no internet behind it.", "Turn the router and the modem off for a minute. If it does not help, call your provider: the trouble is on their side or in the cable to them.")];
    if (router?.probe) return [bad("The router does not answer, and there is no internet.", "Restart the router. If other devices are online, turn Wi-Fi off and on here.")];
    return [bad("There is no internet.", "Restart the router. If it does not help, call your provider.")];
  }
  if (dns && !dns.ok)
    return [
      dns.direct
        ? bad("The internet works, but DNS does not: names of sites are not found.", "Set the DNS server 1.1.1.1 in the network settings of this device or in the router. It answers from here.")
        : bad("The internet works, but DNS does not: names of sites are not found.", "Restart the router. If you use a VPN, a filter or an antivirus, turn it off and check again."),
    ];

  const out: Finding[] = [];
  const warn = (text: string, advice: string, vars?: Say["vars"]) => out.push({ tone: "warn", text, vars, advice: plain(advice) });
  const off = Math.abs(f.clock ?? 0) >= 5;
  if (web && !web.secure)
    out.push(bad("The internet works, but secure pages do not open.", "Check the date and time of this device. A filter, an antivirus or a VPN can also block pages: turn it off and check again."));
  if (off) warn("The clock of this device is wrong.", "Turn on the automatic date and time: with a wrong clock sites and apps refuse to connect.");
  const i = pingCut(f) ? undefined : best(f);
  const lossy = i && lossOf(i) >= LOSSY;
  const slow = i && (i.ms ?? 0) > 150;
  if ((lossy || slow) && routerSick(f))
    warn("The connection between this device and the router is poor.", "Move closer to the router, choose the 5 GHz network or use a cable.");
  else if (lossy)
    warn("Some data gets lost on the way: {n}%.", "Calls and games suffer from it. If the same happens over a cable, tell your provider.", { n: lossOf(i) });
  else if (slow) warn("The internet answers slowly: {n} ms.", "Something may be loading the line right now, or a VPN takes a long way. Satellite and mobile internet are always slower.", { n: Math.round(i.ms!) });
  if (f.rssi && f.rssi < -75) warn("The Wi-Fi signal is weak here: {n} dBm.", "Move closer to the router or add an access point.", { n: f.rssi });
  if (dns && dns.ms > 1000) warn("DNS answers slowly, so sites start to open with a delay.", "Try the DNS server 1.1.1.1 or 8.8.8.8 in the network settings.");
  if (f.ipv6?.have && !f.ipv6.works) warn("IPv6 is turned on, but does not work.", "Some sites may open with a delay. Restart the router, or turn IPv6 off in it.");
  return out;
}

/** Minutes this device's clock is ahead (+) or behind (−) of the server's; null when unknown. */
export function clockOff(date: string | null | undefined, now: number): number | null {
  const at = Date.parse(date ?? "");
  return Number.isNaN(at) ? null : Math.round((now - at) / 60000);
}

/** Speed test: what the ping under load says about calls and games. Null: not measured. */
export function lagHint(idle: number | null, down: number | null, up: number | null): { tone: "good" | "warn" | "bad"; text: string } | null {
  if (idle == null || (down == null && up == null)) return null;
  const more = Math.max(down ?? 0, up ?? 0) - idle;
  if (more < 60) return { tone: "good", text: "Good: calls and games keep working while something is downloading." };
  const which = (up ?? 0) > (down ?? 0) ? "up" : "down";
  if (more < 200) return { tone: "warn", text: "So-so: during big downloads calls and games may stutter." };
  return {
    tone: "bad",
    text:
      which === "up"
        ? "Bad: while something is being sent, calls break up and pages open slowly. Turn on SQM or QoS in the router, or limit the upload speed of cloud backups."
        : "Bad: while something is downloading, calls break up and pages open slowly. Turn on SQM or QoS in the router, or limit the speed of big downloads.",
  };
}
