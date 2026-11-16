import { Channel, invoke } from "@tauri-apps/api/core";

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

export interface WhoisStep {
  server: string;
  response: string;
}

export type SpeedEvent =
  | { kind: "server"; colo: string; city: string; clientIp: string; isp: string }
  | { kind: "latency"; sampleMs: number }
  | { kind: "latencyDone"; pingMs: number; jitterMs: number }
  | { kind: "progress"; phase: "download" | "upload"; mbps: number; bytes: number; elapsed: number }
  | { kind: "phaseDone"; phase: "download" | "upload"; mbps: number }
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

export const api = {
  myIp: () => invoke<MyIp>("my_ip"),
  geo: (host: string) => invoke<Geo>("geo_lookup", { host }),
  dns: (name: string, recordType: string, server: string, tcp: boolean) =>
    invoke<DnsResult>("dns_lookup", { opts: { name, recordType, server, tcp } }),
  whois: (target: string) => invoke<WhoisStep[]>("whois", { target }),
  ping: (opts: PingOpts, on: (e: PingEvent) => void) => stream("ping", { opts }, on),
  trace: (opts: TraceOpts, on: (e: TraceEvent) => void) => stream("trace", { opts }, on),
  speedtest: (on: (e: SpeedEvent) => void) => stream("speedtest", {}, on),
  ipConfig: () => invoke<IpConfig>("ip_config"),
  portScan: (opts: ScanOpts, on: (e: ScanEvent) => void) => stream("port_scan", { opts }, on),
};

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
  if (g.special) return g.special;
  if (g.status !== "success") return "";
  return [g.city, g.regionName !== g.city ? g.regionName : "", g.country].filter(Boolean).join(", ");
}

export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard unavailable */
  }
}

/** Same rules as the backend's clean_host: strip scheme, credentials, port, path. */
export function cleanHost(input: string): string {
  let s = input.trim();
  const i = s.indexOf("://");
  if (i >= 0) s = s.slice(i + 3);
  s = s.split(/[/?#]/)[0];
  const at = s.lastIndexOf("@");
  if (at >= 0) s = s.slice(at + 1);
  if (s.startsWith("[")) s = s.slice(1).split("]")[0];
  else if ((s.match(/:/g) ?? []).length === 1) s = s.split(":")[0];
  return s
    .trim()
    .replace(/\.$/, "")
    .toLowerCase()
    .replace(/^as(\d+)$/, "AS$1");
}
