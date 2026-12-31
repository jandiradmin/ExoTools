import type { BlockedPerson } from "./chatguard";
import type { CheckEvent } from "./netcheck";
import type { WifiCurrent, WifiNet, WifiScan } from "./wifi";
import { Channel, invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";

export type Family = "any" | "v4" | "v6";

export interface Geo {
  query: string;
  status: string;
  country: string;
  countryCode: string;
  regionName: string;
  city: string;
  lat?: number | null;
  lon?: number | null;
  timezone: string;
  isp: string;
  org: string;
  asn: string;
  asname: string;
  special?: string | null;
}

export interface Interface {
  name: string;
  ip: string;
  family: string;
  netmask?: string;
  loopback: boolean;
}

export interface MyIp {
  ipv4?: string | null;
  ipv6?: string | null;
  geo?: Geo | null;
  geo6?: Geo | null;
  interfaces: Interface[];
}

export type PingEvent =
  | { kind: "start"; ip: string; mode: string }
  | { kind: "reply"; seq: number; ip: string; bytes: number; ttl?: number | null; rttMs: number }
  | { kind: "timeout"; seq: number }
  | { kind: "error"; seq: number; message: string }
  | { kind: "done" };

export interface PingOpts {
  host: string;
  family: Family;
  /** DNS server to ask for the address; "" = the system's. */
  dns: string;
  count: number;
  intervalMs: number;
  timeoutMs: number;
  size: number;
  mode: "icmp" | "tcp";
  port: number;
}

export interface HopView {
  ttl: number;
  ip?: string | null;
  host?: string | null;
  alt: string[];
  loss: number;
  sent: number;
  recv: number;
  last?: number | null;
  avg?: number | null;
  best?: number | null;
  worst?: number | null;
  stdev?: number | null;
  geo?: Geo | null;
}

export type TraceEvent =
  | { kind: "start"; target: string; ip: string; privileged: boolean }
  | { kind: "update"; round: number; reached: boolean; hops: HopView[] }
  | { kind: "error"; message: string }
  | { kind: "done" };

export interface TraceOpts {
  host: string;
  family: Family;
  /** DNS server to ask for the address; "" = the system's. */
  dns: string;
  maxHops: number;
  count: number;
  intervalMs: number;
  timeoutMs: number;
  protocol: "icmp" | "udp" | "tcp";
  port?: number;
  geo: boolean;
  rdns: boolean;
}

export interface DnsRecord {
  name: string;
  ttl: number;
  recordType: string;
  data: string;
}
export interface DnsResult {
  query: string;
  recordType: string;
  server: string;
  elapsedMs: number;
  records: DnsRecord[];
}
/** What exists among the names that domains often have (www, mail, _dmarc, DKIM keys…). */
export interface CommonNames {
  server: string;
  elapsedMs: number;
  checked: number;
  failed: number;
  wildcard: boolean;
  records: DnsRecord[];
}
/** Android gives apps no system DNS settings to read: ask the phone, else a public server. */
function dnsServerFor(server: string): string {
  if (!ANDROID || (server && server !== "system")) return server;
  const phone = (window as { ExoScreen?: { dnsServers?(): string } }).ExoScreen?.dnsServers?.().split(",") ?? [];
  return phone.find((s) => s.includes(".")) || phone[0] || "cloudflare";
}

export interface WhoisStep {
  server: string;
  response: string;
}

export type SpeedEvent =
  | { kind: "server"; colo: string; clientIp: string; isp: string }
  | { kind: "latency"; sampleMs: number }
  | { kind: "latencyDone"; pingMs: number; jitterMs: number; idleMs: number }
  | { kind: "progress"; phase: "download" | "upload"; mbps: number; bytes: number; elapsed: number; lagMs?: number | null }
  | { kind: "phaseDone"; phase: "download" | "upload"; mbps: number; lagMs?: number | null }
  | { kind: "error"; message: string }
  | { kind: "done" };

export interface IfAddr {
  ip: string;
  prefix: number;
  netmask: string;
}
export interface Iface {
  index: number;
  name: string;
  friendlyName?: string | null;
  description?: string | null;
  kind: string;
  mac?: string | null;
  ipv4: IfAddr[];
  ipv6: IfAddr[];
  up: boolean;
  running: boolean;
  loopback: boolean;
  physical: boolean;
  state: string;
  mtu?: number | null;
  speedMbps?: number | null;
  dhcp?: boolean | null;
  gatewayIp: string[];
  gatewayMac?: string | null;
  dns: string[];
  rxBytes?: number | null;
  txBytes?: number | null;
  default: boolean;
}
export interface IpConfig {
  hostname: string;
  os: string;
  defaultInterface?: string | null;
  gateway: string[];
  dnsServers: string[];
  searchDomains: string[];
  interfaces: Iface[];
}

export interface ScanOpts {
  host: string;
  family: Family;
  /** DNS server to ask for the address; "" = the system's. */
  dns: string;
  ports: string;
  timeoutMs: number;
  concurrency: number;
  banner: boolean;
}
export type ScanEvent =
  | { kind: "start"; ip: string; total: number }
  | { kind: "open"; port: number; service: string; banner?: string | null; rttMs: number }
  | { kind: "progress"; done: number; open: number; closed: number; filtered: number }
  | { kind: "done"; elapsedMs: number; done: number; open: number; closed: number; filtered: number };

export interface LanOpts {
  network: string;
  timeoutMs: number;
  names: boolean;
  /** Keep scanning after the first result and flag devices that join, until cancelled. */
  watch: boolean;
}
export interface LanHost {
  ip: string;
  mac?: string | null;
  vendor?: string | null;
  randomMac: boolean;
  hostname?: string | null;
  friendly?: string | null;
  model?: string | null;
  services: string[];
  /** Open ones among a few usual TCP ports (22, 80, 443…). */
  ports?: number[];
  rttMs?: number | null;
  isSelf: boolean;
  isGateway: boolean;
  /** When this scan first saw the device (Unix time, ms). */
  firstSeenMs: number;
  /** Joined the network while the scan was watching. */
  isNew: boolean;
  /** Operating system; empty = unknown. `sure`: the device named it itself. `why`: the sign it was told by. */
  os?: { logo: string; name: string; sure: boolean; why: string } | null;
}
export type LanEvent =
  | { kind: "start"; network: string; interface: string; total: number; method: string; icmp: boolean }
  | ({ kind: "host" } & LanHost)
  | { kind: "progress"; done: number; found: number }
  | { kind: "done"; elapsedMs: number; done: number; found: number; blocked: boolean };

export type NetClass = "inet" | "lan" | "lo";
export interface NetConn {
  proto: string;
  local: string;
  remote: string;
  state: string;
  class: NetClass;
  rx: number;
  tx: number;
  dRx: number;
  dTx: number;
}
export interface NetApp {
  key: string;
  name: string;
  path?: string | null;
  procs: string[];
  pids: number[];
  /** Bytes during the tick, [rx, tx]. */
  inet: [number, number];
  lan: [number, number];
  lo: [number, number];
  conns: NetConn[];
}
export type NetMonEvent =
  | { kind: "start"; source: string }
  | { kind: "tick"; t: number; dtMs: number; apps: NetApp[] }
  | { kind: "error"; message: string };

export interface Signing {
  kind: "apple" | "appstore" | "devid" | "development" | "unknown" | "adhoc" | "unsigned" | "invalid";
  publisher: string;
  authority: string[];
  teamId?: string | null;
  identifier?: string | null;
  notarized: boolean;
  hardenedRuntime: boolean;
  timestamp?: string | null;
  error?: string | null;
}

let nextJob = 1;

/** A cancellable streaming job. */
export interface Job {
  id: number;
  done: Promise<void>;
  cancel: () => Promise<void>;
}

function stream<E>(cmd: string, args: Record<string, unknown>, onEvent: (e: E) => void): Job {
  const id = nextJob++;
  const ch = new Channel<E>();
  ch.onmessage = onEvent;
  const done = invoke<void>(cmd, { ...args, jobId: id, onEvent: ch });
  return { id, done, cancel: () => invoke("cancel_job", { jobId: id }) };
}

export interface LedOpts {
  host: string;
  family: Family;
  /** DNS server to ask for the address; "" = the system's. */
  dns: string;
  /** ms, alternating on, off, on… */
  steps: number[];
  rate: number;
  size: number;
  mode: "icmp" | "udp";
  port: number;
  repeat: boolean;
}
export type LedEvent =
  | { kind: "start"; ip: string; mode: string }
  | { kind: "led"; on: boolean; step: number; cycle: number }
  | { kind: "stats"; sent: number; received: number | null }
  | { kind: "done" };

export interface MtLogin {
  router: string;
  user: string;
  password: string;
  port?: number;
}
export interface MtPorts {
  identity: string;
  ports: { id: string; name: string; running: boolean; disabled: boolean; comment: string }[];
  found: string | null;
  mac: string | null;
  own: string | null;
}
export interface MtBlinkOpts {
  login: MtLogin;
  port: string;
  method: "blink" | "link";
  steps: number[];
  repeat: boolean;
  own: string | null;
}

export interface SnmpLogin {
  switch: string;
  community: string;
  version: "2c" | "1";
}
export interface SnmpBlinkOpts {
  login: SnmpLogin;
  port: string;
  portName: string;
  steps: number[];
  repeat: boolean;
  own: string | null;
}

export interface ChatPerson {
  id: string;
  name: string;
  ip: string;
}
export type ChatEvent =
  | { kind: "people"; people: ChatPerson[]; locked: number }
  | { kind: "message"; from: string; name: string; ip: string; text: string; atMs: number }
  | { kind: "file"; file: string; from: string; name: string; ip: string; fileName: string; size: number; atMs: number }
  | { kind: "progress"; file: string; done: number }
  | { kind: "saved"; file: string; path: string }
  | { kind: "failed"; file: string; message: string }
  | { kind: "delivered"; file: string; name: string }
  | { kind: "blocked" };

export const api = {
  chatJoin: (name: string, password: string, device: string, blocked: BlockedPerson[], on: (e: ChatEvent) => void) => {
    askLocalNetwork();
    const onEvent = new Channel<ChatEvent>();
    onEvent.onmessage = on;
    return invoke<void>("chat_join", { name, password, device, blocked, onEvent });
  },
  chatWake: () => invoke<void>("chat_wake"),
  chatBlock: (id: string) => invoke<BlockedPerson>("chat_block", { id }),
  chatSetBlocked: (list: BlockedPerson[]) => invoke<void>("chat_set_blocked", { list }),
  chatLeave: () => invoke<void>("chat_leave"),
  chatSend: (text: string) => invoke<number>("chat_send", { text }),
  chatFileBegin: (name: string, size: number) => invoke<string>("chat_file_begin", { name, size }),
  chatFileChunk: (file: string, data: string) => invoke<void>("chat_file_chunk", { file, data }),
  chatFileOffer: (file: string) => invoke<number>("chat_file_offer", { file }),
  chatFileAccept: (file: string) => invoke<void>("chat_file_accept", { file }),
  chatFileCancel: (file: string) => invoke<void>("chat_file_cancel", { file }),
  chatReveal: (path: string) => invoke<void>("chat_reveal", { path }),
  myIp: () => invoke<MyIp>("my_ip"),
  geo: (host: string) => invoke<Geo>("geo_lookup", { host }),
  dns: (name: string, recordType: string, server: string, tcp: boolean) =>
    invoke<DnsResult>("dns_lookup", { opts: { name, recordType, server: dnsServerFor(server), tcp } }),
  dnsCommonNames: (name: string, server: string, tcp: boolean) =>
    invoke<CommonNames>("dns_common_names", { name, server: dnsServerFor(server), tcp }),
  whois: (target: string) => invoke<WhoisStep[]>("whois", { target }),
  ping: (opts: PingOpts, on: (e: PingEvent) => void) => stream("ping", { opts }, on),
  ledPing: (opts: LedOpts, on: (e: LedEvent) => void) => stream("led_ping", { opts }, on),
  mtPorts: (login: MtLogin, target: string) => invoke<MtPorts>("mt_ports", { login, target }),
  mtBlink: (opts: MtBlinkOpts, on: (e: LedEvent) => void) => stream("mt_blink", { opts }, on),
  snmpPorts: (login: SnmpLogin, target: string) => invoke<MtPorts>("snmp_ports", { login, target }),
  snmpBlink: (opts: SnmpBlinkOpts, on: (e: LedEvent) => void) => stream("snmp_blink", { opts }, on),
  trace: (opts: TraceOpts, on: (e: TraceEvent) => void) => stream("trace", { opts }, on),
  netCheck: (on: (e: CheckEvent) => void) => {
    askLocalNetwork();
    return stream("net_check", {}, on);
  },
  speedtest: (on: (e: SpeedEvent) => void) => stream("speedtest", {}, on),
  ipConfig: () => invoke<IpConfig>("ip_config"),
  portScan: (opts: ScanOpts, on: (e: ScanEvent) => void) => stream("port_scan", { opts }, on),
  /** The network that LAN scan takes when no range is given; fails when there is none. */
  lanNetwork: () => invoke<{ network: string; gatewayMac: string | null }>("lan_network"),
  lanScan: (opts: LanOpts, on: (e: LanEvent) => void) => {
    askLocalNetwork();
    return stream("lan_scan", { opts }, on);
  },
  wifiScan: () => (ANDROID ? phoneWifi() : invoke<WifiScan>("wifi_scan")),
  /** The network this device is on, right now and without a scan; null when there is none. */
  wifiNow: async (): Promise<WifiCurrent | null> => (ANDROID ? JSON.parse(phone()?.wifiNow?.() ?? "null") : invoke<WifiCurrent | null>("wifi_now")),
  /** The system's question about the location permission, which names of networks need. */
  wifiAsk: async () => (ANDROID ? phone()?.wifiAsk?.() : invoke<void>("wifi_ask")),
  wifiSettings: async () => (ANDROID ? phone()?.wifiSettings?.() : invoke<void>("wifi_settings")),
  mapSave: (name: string, text: string) => invoke<string>("map_save", { name, text }),
  /** `data`: a PNG in base64. */
  mapSavePicture: (name: string, data: string) => invoke<string>("map_save_picture", { name, data }),
  /** Show a saved map in its folder, or open it (a web page) in the browser. */
  mapReveal: (path: string, open: boolean) => invoke<void>("map_reveal", { path, open }),
  appSigning: (paths: string[]) => invoke<Record<string, Signing>>("app_signing", { paths }),
  geoBatch: (ips: string[]) => invoke<Record<string, Geo>>("geo_batch", { ips }),
  reverseNames: (ips: string[]) => invoke<Record<string, string>>("reverse_names", { ips }),
  netMonitor: (intervalMs: number, on: (e: NetMonEvent) => void) => stream("net_monitor", { intervalMs }, on),
};

type Phone = { wifi?(): string; wifiNow?(): string; wifiAsk?(): void; wifiSettings?(): void };
const phone = () => (window as { ExoScreen?: Phone }).ExoScreen;

/** Android lists the networks in MainActivity.kt; the backend reads their beacons. */
async function phoneWifi(): Promise<WifiScan> {
  const r = JSON.parse(phone()?.wifi?.() ?? '{"error":"off"}');
  if (r.error) throw r.error === "off" ? "Wi-Fi is turned off" : r.error;
  const networks = (await invoke<WifiNet[]>("wifi_decode", { list: r.list ?? [] })).sort((a, b) => b.rssi - a.rssi);
  const on = r.current && networks.find((n) => n.bssid === r.current.bssid);
  return {
    interface: "",
    names: r.names,
    bands: r.bands,
    ageMs: r.ageMs ?? 0,
    networks,
    current: on ? { ssid: on.ssid ?? r.current.ssid, bssid: on.bssid, band: on.band, channel: on.channel, width: on.width, rssi: r.current.rssi, noise: 0, rateMbps: r.current.rate } : null,
  };
}

export function errText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
}

export function ms(v?: number | null, digits = 1): string {
  return v == null ? "—" : v.toFixed(digits);
}

export function flag(cc?: string): string {
  if (!cc || cc.length !== 2) return "";
  return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

export function place(g?: Geo | null): string {
  if (!g) return "";
  if (g.special) return t(g.special);
  if (g.status !== "success") return "";
  return [g.city, g.regionName !== g.city ? g.regionName : "", g.country].filter(Boolean).join(", ");
}

/** Phones: keep the screen on while a long job runs (the system suspends the app when it locks). */
export function keepAwake(on: boolean) {
  if (!MOBILE) return;
  const android = (window as { ExoScreen?: { keepOn(on: boolean): void } }).ExoScreen;
  if (android) android.keepOn(on);
  else invoke("keep_awake", { on }).catch(() => {});
}

/** Android 17 and later ask the user before an app may talk to the local network (a no-op once allowed). */
export function askLocalNetwork() {
  (window as { ExoScreen?: { localNetwork?(): void } }).ExoScreen?.localNetwork?.();
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard unavailable */
  }
}

export { cleanDnsServer, cleanHost } from "./cleanhost";

/** Where people reach the developer. */
export async function openFeedback() {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl("https://exokey.top/feedback/?product=exotools");
}

/** Switch to another tool and run it on `query` (handled by App). */
/** Open a device's web page (router, printer, camera…) in the default browser. */
export async function openInBrowser(addr: string) {
  const host = addr.includes(":") && !addr.startsWith("[") ? `[${addr}]` : addr;
  await openLink(`http://${host}/`);
}
/** The web page of a device with these open ports: http if it has one, else https. */
export function webUrl(addr: string, ports: number[] = []): string {
  const host = addr.includes(":") && !addr.startsWith("[") ? `[${addr}]` : addr;
  const port = [80, 443, 8080, 8443].find((p) => ports.includes(p)) ?? 80;
  return `http${port % 1000 === 443 ? "s" : ""}://${host}${port > 1000 ? ":" + port : ""}/`;
}
/** Mac: opens Terminal with an SSH connection. Elsewhere nothing may be set up for that: the command is copied. Returns true when copied. */
export async function openSsh(ip: string): Promise<boolean> {
  if (MAC && addrKind(ip) === "ip4") {
    try {
      await openLink(`ssh://${ip}`);
      return false;
    } catch {
      /* no program for ssh:// */
    }
  }
  await copy(`ssh ${ip}`);
  return true;
}
export async function openLink(url: string) {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export function openTool(tool: string, query: string) {
  window.dispatchEvent(new CustomEvent("exotools:open", { detail: { tool, query } }));
}

/** Phones and tablets (iOS, Android): no per-app traffic monitor (macOS only), no in-app updater. */
export const MOBILE =
  /iPhone|iPad|iPod|Android/.test(navigator.userAgent) ||
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
export const ANDROID = /Android/.test(navigator.userAgent);
/** iPhone/iPad trace over ICMP only (no raw sockets); Android has no traceroute engine yet. */
export const HIDDEN_ON_MOBILE = ANDROID ? ["traceroute", "mtr", "geomtr", "netmon"] : ["netmon"];
/** Wi-Fi channels: iOS gives apps no list of networks. Not in the Mac App Store build: its sandbox needs its own check. */
export const HAS_WIFI = (ANDROID || (!MOBILE && /Macintosh|Windows/.test(navigator.userAgent))) && !import.meta.env.VITE_APPSTORE;
export const MAC = !MOBILE && /Macintosh/.test(navigator.userAgent);
export const WINDOWS = /Windows/.test(navigator.userAgent);
/** A build for Apple's stores: iPhone/iPad, and Mac via VITE_APPSTORE. */
export const STORE = (MOBILE && !ANDROID) || !!import.meta.env.VITE_APPSTORE;
/** Not in the Mac App Store build yet: its encryption is not the system's there, which France wants declared. */
export const HAS_CHAT = !import.meta.env.VITE_APPSTORE;

/** Text on its way from another tool to the chat's message box. */
let shared = "";
export const shareBox = {
  put(text: string) {
    shared = text;
    window.dispatchEvent(new CustomEvent("exotools:show", { detail: "lanchat" }));
    window.dispatchEvent(new Event("exotools:share"));
  },
  take() {
    const s = shared;
    shared = "";
    return s;
  },
};

/** Result of a LAN scan on its way to the network map. */
let scanned: { network: string; hosts: LanHost[]; finished: boolean } | null = null;
export const mapBox = {
  put(s: { network: string; hosts: LanHost[]; finished: boolean }) {
    scanned = s;
    window.dispatchEvent(new CustomEvent("exotools:show", { detail: "netmap" }));
    window.dispatchEvent(new Event("exotools:map"));
  },
  take() {
    const s = scanned;
    scanned = null;
    return s;
  },
};

export type AddrKind = "ip4" | "ip6" | "host" | "asn";
/** What kind of address a string is, for the "open in another tool" menu (MACs and other text: null). */
export function addrKind(v: string): AddrKind | null {
  const s = v.trim();
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s)) return "ip4";
  if (s.includes(":") && /^[0-9a-f:.]+(%\w+)?$/i.test(s) && !/^([0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2}$/i.test(s)) return "ip6";
  if (/^as\d+$/i.test(s)) return "asn";
  if (/^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}\.?$/i.test(s)) return "host";
  return null;
}
/** Private / local addresses: no point in whois or geolocation. */
export function isLocalAddr(v: string): boolean {
  const s = v.trim().toLowerCase();
  return (
    /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s) ||
    /^(fe80|fc|fd|::1$)/.test(s) ||
    s.endsWith(".local") ||
    s.endsWith(".lan") ||
    s.endsWith(".home")
  );
}
