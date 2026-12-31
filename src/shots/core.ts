/**
 * Screenshots only (a build with VITE_SHOTS): stands in for "@tauri-apps/api/core" and answers with an invented
 * home network, so that no picture shows real addresses, devices or neighbours. See driver.ts.
 */
import * as real from "../../node_modules/@tauri-apps/api/core.js";
import { LANGS, now } from "./plan";
export * from "../../node_modules/@tauri-apps/api/core.js";

/** Events come from the functions below, not from Tauri. */
export class Channel<T = unknown> {
  onmessage: (e: T) => void = () => {};
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Send = (e: unknown) => void;
type Args = { onEvent?: { onmessage: Send }; opts?: Record<string, string>; [k: string]: unknown };

const wave = (i: number, base: number, more: number) => +(base + more * (0.5 + 0.5 * Math.sin(i * 1.7) * Math.cos(i * 0.6)) + (i % 17 === 9 ? more * 2 : 0)).toFixed(2);

/** An iPhone or iPad: "this device" in the lists must be one too. */
const TOUCH = navigator.maxTouchPoints > 0;

export const DEVICE = !TOUCH ? "MacBook" : screen.width > 700 ? "iPad" : "iPhone";

/* ---- the network ---- */
const NET = "192.168.1.0/24";
const MAC = "3c:84:6a:10:20:01";
const HOSTS: [ip: string, name: string, vendor: string, logo: string, os: string, model: string, ms: number, services: string[], fresh?: boolean][] = [
  ["192.168.1.1", "Router", "MikroTik", "router", "RouterOS", "hAP ax³", 1.1, []],
  ["192.168.1.10", "Home NAS", "Synology", "nas", "DSM", "DS224+", 1.6, ["SMB", "HTTP"]],
  ["192.168.1.12", "Office printer", "Brother", "unknown", "", "HL-L2400DW", 6.2, ["IPP", "Printer"]],
  ["192.168.1.21", "Anna’s iPhone", "Apple", "apple", "iOS", "iPhone", 14.8, ["AirPlay"]],
  TOUCH ? ["192.168.1.23", `My ${DEVICE}`, "Apple", "apple", DEVICE === "iPad" ? "iPadOS" : "iOS", DEVICE, 0.2, ["AirPlay"]] : ["192.168.1.23", "MacBook Air", "Apple", "apple", "macOS", "MacBook Air", 0.2, ["AirPlay", "SSH"]],
  ["192.168.1.24", "Studio PC", "Intel", "windows", "Windows", "", 1.9, ["SMB"]],
  ["192.168.1.30", "Living room TV", "LG", "tv", "webOS", "OLED55", 8.3, ["Cast"]],
  ["192.168.1.40", "Front door camera", "Reolink", "linux", "Linux", "RLC-810A", 4.4, ["RTSP", "HTTP"]],
  ["192.168.1.41", "Garden camera", "Reolink", "linux", "Linux", "RLC-520A", 5.1, ["RTSP", "HTTP"]],
  ["192.168.1.52", "Raspberry Pi", "Raspberry Pi", "linux", "Linux", "Pi 5", 1.3, ["SSH", "HTTP"]],
  ["192.168.1.60", "Kitchen light", "Espressif", "linux", "", "", 22.5, []],
  ["192.168.1.77", "Guest tablet", "", "apple", "iPadOS", "iPad", 17.4, [], true],
];
const lanHost = ([ip, name, vendor, logo, os, model, ms, services, fresh]: (typeof HOSTS)[number], i: number) => ({
  kind: "host",
  ip,
  mac: i ? `3c:84:6a:5${i.toString(16)}:0${(i * 7) % 10}:1${i % 10}` : MAC,
  vendor: vendor || null,
  randomMac: !vendor,
  hostname: name.toLowerCase().replace(/’/g, "").replace(/ /g, "-") + ".local",
  friendly: name,
  model: model || null,
  services,
  ports: [...(services.includes("SSH") || !i ? [22] : []), ...(services.includes("HTTP") || !i ? [80] : [])],
  rttMs: ms,
  isSelf: ip.endsWith(".23"),
  isGateway: !i,
  firstSeenMs: Date.now() - (fresh ? 42_000 : 3_600_000),
  isNew: !!fresh,
  os: os ? { logo, name: os, sure: true, why: "Bonjour" } : null,
});

/* ---- a route over Europe; addresses from the ranges kept for examples ---- */
const place = (query: string, city: string, country: string, countryCode: string, lat: number, lon: number, isp: string, asn: string) => ({
  query, status: "success", country, countryCode, regionName: city, city, lat, lon, timezone: "", isp, org: isp, asn, asname: isp, special: null,
});
const HOPS: [ip: string, host: string | null, ms: number, loss: number, geo: unknown][] = [
  ["192.168.1.1", "router.lan", 1.1, 0, { query: "192.168.1.1", status: "fail", country: "", countryCode: "", regionName: "", city: "", timezone: "", isp: "", org: "", asn: "", asname: "", special: "Private network" }],
  ["203.0.113.1", "gw.isp.example", 4.2, 0, place("203.0.113.1", "Kyiv", "Ukraine", "UA", 50.45, 30.52, "Example ISP", "AS64500")],
  ["203.0.113.38", "lviv.isp.example", 11.6, 0, place("203.0.113.38", "Lviv", "Ukraine", "UA", 49.84, 24.03, "Example ISP", "AS64500")],
  ["198.51.100.5", "waw1.transit.example", 19.3, 0, place("198.51.100.5", "Warsaw", "Poland", "PL", 52.23, 21.01, "Example Transit", "AS64510")],
  ["198.51.100.41", "fra2.transit.example", 31.8, 2.5, place("198.51.100.41", "Frankfurt am Main", "Germany", "DE", 50.11, 8.68, "Example Transit", "AS64510")],
  ["198.51.100.77", "par1.transit.example", 39.4, 0, place("198.51.100.77", "Paris", "France", "FR", 48.86, 2.35, "Example Transit", "AS64510")],
  ["192.0.2.80", "www.example.net", 41.2, 0, place("192.0.2.80", "Lyon", "France", "FR", 45.76, 4.84, "Example Hosting", "AS64520")],
];
const hops = (geo: boolean) =>
  HOPS.map(([ip, host, ms, loss, g], i) => ({ ttl: i + 1, ip, host, alt: [], loss, sent: 40, recv: loss ? 39 : 40, last: ms + 0.7, avg: ms + 0.4, best: ms, worst: ms * 1.3 + 2, stdev: +(ms / 20 + 0.3).toFixed(1), geo: geo ? g : null }));

/* ---- Wi-Fi ---- */
const wifi = () => {
  const n = (ssid: string, b: string, band: number, channel: number, width: number, rssi: number, standard: string, vendor: string, load?: number) => ({ ssid, bssid: b, vendor, band, channel, width, center: null, rssi, security: "WPA2/WPA3", standard, stations: load ? 4 : null, load: load ?? null });
  const own = "3c:84:6a:10:20:0";
  return {
    interface: "en0",
    names: "granted",
    bands: [2, 5, 6],
    ageMs: 900,
    current: { ssid: "Home", bssid: own + "5", band: 5, channel: 36, width: 80, rssi: -52, noise: -93, rateMbps: 1201 },
    networks: [
      n("Home", own + "5", 5, 36, 80, -52, "Wi-Fi 6", "MikroTik", 18),
      n("Home", own + "2", 2, 6, 20, -47, "Wi-Fi 6", "MikroTik", 41),
      n("Cafe Aroma", "02:00:5e:11:00:01", 2, 1, 20, -66, "Wi-Fi 4", "TP-Link", 35),
      n("Green House", "02:00:5e:22:00:01", 2, 6, 20, -71, "Wi-Fi 5", "ASUS", 52),
      n("Library", "02:00:5e:33:00:01", 2, 11, 20, -78, "Wi-Fi 4", "Ubiquiti"),
      n("Green House 5G", "02:00:5e:22:00:02", 5, 44, 80, -74, "Wi-Fi 5", "ASUS", 22),
      n("Studio", "02:00:5e:44:00:01", 5, 100, 80, -69, "Wi-Fi 6", "NETGEAR", 9),
      n("Library 5G", "02:00:5e:33:00:02", 5, 149, 40, -80, "Wi-Fi 5", "Ubiquiti"),
      n("Studio 6E", "02:00:5e:44:00:03", 6, 37, 160, -72, "Wi-Fi 6E", "NETGEAR"),
    ],
  };
};

/* ---- chat ---- */
/** What the others write; the last line is one's own answer. */
export const TALK: Record<string, string[]> = {
  en: ["Hi! The camera at the door is back online", "Here it is: 192.168.1.40", "The router settings are here: https://192.168.1.1/", "Great, thank you!"],
  uk: ["Привіт! Камера біля дверей знову в мережі", "Ось вона: 192.168.1.40", "Налаштування роутера тут: https://192.168.1.1/", "Чудово, дякую!"],
  fr: ["Salut ! La caméra de l’entrée est de nouveau en ligne", "La voici : 192.168.1.40", "Les réglages du routeur sont ici : https://192.168.1.1/", "Super, merci !"],
  ru: ["Привет! Камера у двери снова в сети", "Вот она: 192.168.1.40", "Настройки роутера тут: https://192.168.1.1/", "Отлично, спасибо!"],
};

/* ---- answers ---- */
const jobs: Record<string, (send: Send, a: Args) => Promise<void> | void> = {
  net_check(send) {
    const probe = (ip: string, ms: number) => ({ ip, sent: 20, got: 20, ms });
    send({ kind: "link", iface: "Wi-Fi", dev: "en0", media: "Wireless", ip: "192.168.1.23", gateway: "192.168.1.1" });
    send({ kind: "router", probe: probe("192.168.1.1", 1.8) });
    send({ kind: "internet", probes: [probe("1.1.1.1", 11.7)], tcp: true });
    send({ kind: "dns", ok: true, ms: 16 });
    send({ kind: "web", open: true, secure: true, date: new Date().toUTCString() });
    send({ kind: "ipv6", have: true, works: true });
    send({ kind: "done" });
  },
  speedtest(send) {
    send({ kind: "server", colo: "WAW", clientIp: "203.0.113.24", isp: "Example ISP (AS64500)" });
    send({ kind: "latencyDone", pingMs: 11.8, jitterMs: 1.4, idleMs: 12 });
    for (const [phase, top, lagMs] of [["download", 941, 24], ["upload", 512, 31]] as const) {
      for (let i = 1; i <= 50; i++) send({ kind: "progress", phase, mbps: top * (1 - Math.exp(-i / 4)) * (0.97 + 0.03 * Math.sin(i)), bytes: i * 1e7, elapsed: i / 5, lagMs });
      send({ kind: "phaseDone", phase, mbps: top, lagMs });
    }
    send({ kind: "done" });
  },
  ping(send) {
    send({ kind: "start", ip: "192.0.2.80", mode: "icmp" });
    for (let i = 1; i <= 60; i++) send({ kind: "reply", seq: i, ip: "192.0.2.80", bytes: 64, ttl: 57, rttMs: wave(i, 10.6, 3.2) });
    send({ kind: "done" });
  },
  led_ping(send) {
    send({ kind: "start", ip: "192.168.1.40", mode: "icmp" });
    send({ kind: "stats", sent: 226, received: 225 });
    send({ kind: "led", on: true, step: 0, cycle: 9 });
    return new Promise(() => {});
  },
  trace(send, a) {
    send({ kind: "start", target: "www.example.net", ip: "192.0.2.80", privileged: false });
    send({ kind: "update", round: 40, reached: true, hops: hops(!!a.opts?.geo) });
    send({ kind: "done" });
  },
  port_scan(send) {
    send({ kind: "start", ip: "192.168.1.10", total: 1024 });
    for (const [port, service, banner, rttMs] of [[22, "ssh", "SSH-2.0-OpenSSH_9.7", 1.4], [80, "http", "HTTP/1.1 301 Moved Permanently", 1.6], [139, "netbios-ssn", null, 1.5], [443, "https", null, 1.7], [445, "microsoft-ds", null, 1.5], [548, "afp", null, 1.8], [631, "ipp", "HTTP/1.1 200 OK", 2.1]] as const)
      send({ kind: "open", port, service, banner, rttMs });
    send({ kind: "done", elapsedMs: 1840, done: 1024, open: 7, closed: 1009, filtered: 8 });
  },
  lan_scan(send) {
    send({ kind: "start", network: NET, interface: "en0", total: 254, method: "ARP", icmp: true });
    HOSTS.forEach((h, i) => send(lanHost(h, i)));
    send({ kind: "progress", done: 254, found: HOSTS.length });
    send({ kind: "done", elapsedMs: 5200, done: 254, found: HOSTS.length, blocked: false });
  },
  async net_monitor(send) {
    send({ kind: "start", source: "nettop" });
    const conn = (remote: string, cls: string, dRx: number, dTx: number) => ({ proto: "tcp4", local: "192.168.1.23:52344", remote, state: "Established", class: cls, rx: dRx * 40, tx: dTx * 40, dRx, dTx });
    const app = (name: string, rx: number, tx: number, lan: [number, number], remote: string) => ({ key: name, name, path: `/Applications/${name}.app`, procs: [name], pids: [400 + name.length], inet: [rx, tx], lan, lo: [0, 0], conns: [conn(remote, rx ? "inet" : "lan", rx || lan[0], tx || lan[1]), ...(name === "Safari" ? [conn("203.0.113.90:443", "inet", 5e3, 2e4), conn("198.51.100.20:443", "inet", 9e4, 1e3), conn("192.168.1.10:80", "lan", 0, 0)] : [])] });
    const PAST = 150; // five minutes of history at once, then live
    for (let i = 0; ; i++) {
      const k = 1 + 0.35 * Math.sin(i / 5) + 0.2 * Math.sin(i * 1.9);
      send({ kind: "tick", t: Date.now() - Math.max(0, PAST - i) * 2000, dtMs: 2000, apps: [app("Safari", 2.4e6 * k, 9e4, [0, 0], "192.0.2.80:443"), app("Backup", 0, 0, [2e5, 6.1e6 * k], "192.168.1.10:445"), app("Music", 3.1e5 * k, 8e3, [0, 0], "198.51.100.20:443"), app("Mail", 4.2e4, 6e3, [0, 0], "203.0.113.90:993"), app("Terminal", 0, 0, [5e3, 2e3], "192.168.1.52:22")] });
      if (i >= PAST) await sleep(2000);
    }
  },
  async chat_join(send) {
    const talk = TALK[LANGS[now().lang]];
    const ip = "192.168.1.21";
    await sleep(100);
    send({ kind: "people", locked: 0, people: [{ id: "a", name: "Anna", ip }, { id: "p", name: "Paul", ip: "192.168.1.24" }] });
    talk.slice(0, 3).forEach((text, i) => send({ kind: "message", from: i === 2 ? "p" : "a", name: i === 2 ? "Paul" : "Anna", ip: i === 2 ? "192.168.1.24" : ip, text, atMs: Date.now() - (4 - i) * 60_000 }));
    send({ kind: "file", file: "f1", from: "a", name: "Anna", ip, fileName: "door-camera.mp4", size: 24_800_000, atMs: Date.now() });
  },
};
const RECORDS: Record<string, [ttl: number, data: string][]> = {
  A: [[300, "192.0.2.80"], [300, "192.0.2.81"]],
  AAAA: [[300, "2001:db8:80::80"]],
  MX: [[3600, "10 mail.example.net."], [3600, "20 mail2.example.net."]],
  NS: [[86400, "ns1.example.net."], [86400, "ns2.example.net."]],
  TXT: [[3600, "v=spf1 mx -all"]],
  CAA: [[3600, '0 issue "letsencrypt.org"']],
  SOA: [[3600, "ns1.example.net. admin.example.net. 2026122701 7200 3600 1209600 300"]],
};
/** Invented owners of the addresses the apps in Net monitor talk to. */
const PEERS: Record<string, [Record<string, unknown>, string]> = {
  "192.0.2.80": [{ country: "Germany", countryCode: "DE", city: "Frankfurt", lat: 50.11, lon: 8.68, org: "Example Hosting", asn: "AS64510 Example Hosting" }, "www.example.net"],
  "198.51.100.20": [{ country: "Sweden", countryCode: "SE", city: "Stockholm", lat: 59.33, lon: 18.07, org: "Example Music", asn: "AS64511 Example Music" }, "stream.example.org"],
  "203.0.113.90": [{ country: "United States", countryCode: "US", city: "Ashburn", lat: 39.04, lon: -77.49, org: "Example Mail", asn: "AS64512 Example Mail" }, ""],
};
const answers: Record<string, (a: Args) => unknown> = {
  dns_lookup: (a) => {
    const { name, recordType, server } = a.opts!;
    const records = (RECORDS[recordType] ?? []).map(([ttl, data]) => ({ name: name + ".", ttl, recordType, data }));
    return { query: name, recordType, server: server || "192.168.1.1", elapsedMs: 9 + recordType.length * 2, records };
  },
  dns_common_names: (a) => {
    const domain = (a as unknown as { name: string }).name;
    const rec = (n: string, recordType: string, data: string) => ({ name: `${n}.${domain}.`, ttl: 3600, recordType, data });
    return { server: "192.168.1.1", elapsedMs: 412, checked: 140, failed: 0, wildcard: false, records: [rec("www", "CNAME", domain + "."), rec("_dmarc", "TXT", "v=DMARC1; p=none"), rec("dkim._domainkey", "TXT", "v=DKIM1; k=rsa; p=MIIBIjANBgkq")] };
  },
  cancel_job: () => null,
  keep_awake: () => null,
  lan_network: () => ({ network: NET, gatewayMac: MAC }),
  wifi_scan: wifi,
  wifi_now: () => wifi().current,
  app_signing: (a) => Object.fromEntries((a.paths as string[]).map((p) => [p, { kind: p.includes("Backup") ? "devid" : "apple", publisher: p.includes("Backup") ? "Example Software" : "Apple", authority: [], notarized: false, hardenedRuntime: false }])),
  geo_batch: (a) => Object.fromEntries((a.ips as string[]).filter((ip) => PEERS[ip]).map((ip) => [ip, { query: ip, status: "success", regionName: "", timezone: "", isp: "", asname: "", ...PEERS[ip][0] }])),
  reverse_names: (a) => Object.fromEntries((a.ips as string[]).filter((ip) => PEERS[ip]?.[1]).map((ip) => [ip, PEERS[ip][1]])),
  chat_send: () => 2,
  chat_wake: () => null,
  chat_leave: () => null,
  chat_set_blocked: () => null,
  my_ip: () => ({ ipv4: "203.0.113.24", ipv6: null, geo: HOPS[1][4], geo6: null, interfaces: [] }),
  "plugin:updater|check": () => null,
};

export async function invoke<T>(cmd: string, args?: Record<string, unknown>, options?: unknown): Promise<T> {
  const a = (args ?? {}) as Args;
  if (jobs[cmd]) {
    await sleep(30);
    return (await jobs[cmd]((e) => a.onEvent!.onmessage(e), a)) as T;
  }
  if (answers[cmd]) return answers[cmd](a) as T;
  // Whois asks the real public servers about example.com; the window's own commands go to Tauri.
  return (real.invoke as (c: string, a?: unknown, o?: unknown) => Promise<T>)(cmd, args, options);
}
