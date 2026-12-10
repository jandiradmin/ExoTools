# ExoTools — Exo Network Tools

Cross-platform (macOS / Windows / Linux) desktop app with network utilities in one window.
Built with Tauri 2 (Rust backend) + React/TypeScript UI.

| Tool | What it does | Backend |
|---|---|---|
| My IP | Public IPv4/IPv6, geolocation, ISP/ASN, map, local interfaces, lookup any IP | ipify + ip-api.com, `if-addrs` |
| IP Config | Host name, interfaces (IP/mask, MAC, MTU, state, traffic), default gateway, DNS servers — like `ipconfig /all` | `netdev`, system resolver config |
| Ping | ICMP or TCP-connect ping, live RTT chart, loss/jitter/stddev | `surge-ping`, tokio |
| Traceroute | Route to host (ICMP/UDP/TCP), 3 probes per hop | `trippy-core` |
| MTR | Continuous traceroute with per-hop loss and latency stats | `trippy-core` |
| Geo MTR | MTR + city/country/ASN per hop + route map | `trippy-core` + ip-api.com + Leaflet |
| NSLookup | Name → all IPv4/IPv6 + CNAME chain, or IP → name | `hickory-resolver` |
| DNS (dig) | Any record type, system/Cloudflare/Google/Quad9/custom resolver, UDP/TCP, PTR | `hickory-resolver` |
| Whois | Domains, IPs, ASNs; follows referrals IANA → registry → registrar / RIR | raw TCP/43 |
| Port scan | nmap-style TCP connect scan: top-100 / common / 1–1024 / all / custom, open/closed/filtered, service names, banners | tokio |
| LAN scan | Every device on the local network: IP, name (DNS/mDNS/NetBIOS), MAC, vendor (IEEE OUI), ping — like arp-scan / Angry IP Scanner, no admin rights. Keeps watching until Stop: devices that join are marked NEW with the time since they appeared | ARP table (`sysctl`) + UDP sweep on macOS/Linux, `SendARP` on Windows |
| Net monitor | Which apps use the network right now: per-app traffic split into Internet / LAN / loopback, live connections (macOS) | `nettop` |
| Speed test | Ping, jitter, download, upload (4 streams, 10 s each) | speed.cloudflare.com |

On macOS, LAN scan needs the Local Network permission (System Settings → Privacy & Security → Local Network); macOS asks on the first scan.

No root needed on macOS and most Linux distros (unprivileged ICMP sockets).
On Windows, ICMP ping and traceroute need "Run as administrator"; TCP ping works without it.

## Develop

Requirements: Rust (stable), Node.js 20+.

```bash
npm install
npm run tauri dev        # run with hot reload
```

Backend network tests (need internet):

```bash
cd src-tauri && cargo test --lib -- --nocapture --test-threads 1
```

## Build installers

```bash
npm run tauri build
```

Output goes to `src-tauri/target/release/bundle/` (`.app`/`.dmg` on macOS, `.msi`/`.exe` on Windows,
`.deb`/`.rpm`/`.AppImage` on Linux). Each platform must be built on that platform.

## Layout

```
src/                 React UI
  App.tsx            sidebar + tool panels
  lib/api.ts         typed wrappers around Tauri commands / streaming channels
  lib/GeoMap.tsx     Leaflet map
  tools/*.tsx        one component per tool
src-tauri/src/       Rust backend
  lib.rs             command registration, job cancellation, host resolution
  ping.rs trace.rs dns.rs whois.rs speedtest.rs myip.rs geo.rs ipconfig.rs portscan.rs
```
