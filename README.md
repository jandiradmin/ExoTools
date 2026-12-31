# ExoIPtools — Exo Network Tools

Network utilities in one window for macOS, Windows, Android and iPhone. Free and open source.
Built with Tauri 2 (Rust backend) + React/TypeScript UI.

**Download:** [latest release](https://github.com/jandiradmin/ExoTools/releases/latest) (macOS `.dmg`, Windows `.exe`, Android `.apk`)
or `brew install --cask jandiradmin/tap/exotools`. **iPhone and iPad:** [App Store](https://apps.apple.com/app/exoiptools/id6843517289). **Guide and screenshots:** https://exokey.top/exotools/

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=000)](https://buymeacoffee.com/exokey) If ExoIPtools is useful to you, you can support its development.

**All Exo products:** [exokey.top](https://exokey.top)

## What's new

**1.22.0**
- **Click an address** (IP, host name, AS number) in any table to copy it or open it in another tool; other values, such as a MAC, are copied at once. The small buttons are bigger and no longer vanish on the way to them.
- **LAN scan: SSH button and green dots.** A dot next to Web or SSH means that the port is open (80, 443, 8080, 8443; 22). Web opens the port that answers. On a Mac, SSH opens Terminal; elsewhere it copies the command.

**1.21.1**
- **Stray characters are removed from addresses**: spaces, quotes, brackets, slashes and other signs that cannot be in a name (`"example.com\\` becomes `example.com`), in every tool that asks for a host and in the DNS server field.
- iPhone and iPad: DNS (dig), NSLookup and the names in traceroute work with an empty DNS server field; the DNS server of the system was not found before.

**1.21.0**
- **DNS (dig): Check common names** asks about 141 names that domains often have (www, mail, autodiscover, _dmarc, usual DKIM keys, SIP and others) and shows only those that exist. DNS itself gives no full list of a domain's records.
- Fixed: long DNS records (a DKIM key, for example) timed out behind some home routers. Records that a router lists twice are shown once.

**1.20.0**
- **Your own DNS server** in Ping, Traceroute, MTR, Geo MTR, Port scan, LED Ping, NSLookup and DNS: type 1.1.1.1 or the name server of your registrar. Empty means the DNS server of the system.
- DNS (dig) says when a server refuses to answer for a domain (it said "No records of this type"), and shows the alias (CNAME) when its target is on another server.
- French: four wording fixes.

**1.19.1**
- **Net monitor** (macOS): every column sorts, now also Signing and Where. The connections of an app and the list of countries next to the map sort too. Click a heading once for the biggest first, again to reverse; the order is remembered.

**1.19.0**
- **Net monitor** (macOS) shows where your apps connect: names of the addresses where DNS has them, a **world map** with traffic per country, and the apps with the most traffic in the last hour and day.
- **Watch for new** (off by default) marks an app that connects to a country or a company it never used before.
- Net monitor stays compact at the left on wide windows; in narrow ones the table scrolls instead of hiding the names of the apps.
- Fixed: the network number (AS) was missing in Geo MTR, My IP and Net monitor.
- Phones and tablets: lists say "this device", not "this computer".

**1.18.0**
- New tool: **Internet check**. One button goes from your network through the router to the internet, DNS and web pages, and says in plain words what is wrong and what to do about it. It recognises hotel sign-in pages, lost packets, a weak Wi-Fi signal and a wrong clock.
- **Speed test**: ping under load shows whether calls and games keep working while something is downloading or uploading.
- **LAN Chat**: links open in the browser; a click on an IP address, host name or network opens a menu of tools.
- Interface in **French**.
- New icon.
- On phones, long lists no longer go beyond the edge of the screen.

**1.17.0**
- **LAN scan**: names no longer disappear in networks with many devices, silent devices are asked again, and names are remembered between scans. If nobody answers, the network is swept again.
- **LAN scan list**: one line per device in a wide window, two in a narrow one and on phones. Sort by every column.
- **Columns** of the LAN scan and Wi-Fi tables can be made wider or narrower: drag the line to the right of the heading, double-click it to reset. The width is remembered.
- **Coverage map**: choose which Wi-Fi network to map; click a point or the router for a menu (measure again, move, delete, name the place), right-click or long press for rooms. The picture shows the network, frequency, IP address, date and time; the file name has the network, date and time.
- Enter, or "Ping" from another tool, stops what is running and starts with the new address. The clear button is now on the left of the field.

**1.16.0**
- **Wi-Fi coverage map** (second tab of Wi-Fi channels; macOS, Windows, Android). Load a picture of the floor plan or draw the rooms, stand at a place and tap it on the plan: the signal is measured there, and the plan is coloured from red to green. Mark the router, move it, walk a second round and compare the two in colour. Advice in plain words; save the map as a file or a picture.
- Every tenth start a small card asks to support the project (Buy me a coffee, GitHub Sponsors). "Do not ask again" turns it off for good. Not in the App Store versions.

**1.15.0**
- New tool: **Wi-Fi channels** (macOS, Windows, Android). The networks around on separate charts for 2.4, 5 and 6 GHz: channel, width, signal, protection, Wi-Fi generation, channel load. It names the quietest channel, tells in plain words what to improve in your own network, and draws the signal over time. The list is refreshed every 5 seconds, or as often as you set. The systems show Wi-Fi networks only to apps with the location permission; ExoIPtools does not read where you are.
- Bigger text in the input fields of all tools.
- Link to all Exo products, exokey.top, at the bottom of the menu.

**0.14.0**
- Subnet calculator: mask, network, broadcast, first and last address, number of devices, wildcard and the bits of an IPv4 or IPv6 network. Ranges become networks; a network can be split, planned with VLSM, or merged with others. Works without internet, on every platform.

**0.13.2**
- Network map: an empty field means the network the device is on now, the same as in LAN scan. Every network keeps its own map with your names and notes.

**0.13.1**
- LAN Chat shows the IP address of the sender next to the name.

**0.13.0**
- LAN Chat on iPhone and iPad. Computers and Android phones need 0.13.0 too to talk to them.
- LAN Chat: the ⋯ button next to a message reports or blocks its author. Blocked people stay blocked after a restart. Offensive words are hidden (can be turned off, except in the App Store version).

**0.12.0**
- **Network map**: the router in the middle, the devices around it with the logo of their system, name and address. Click a device for its details and quick actions: web page, Ping, LED Ping, Traceroute, port scan. Give it your own name and a note.
- The map can be saved as a file and opened later or on another device. "Check" compares it with the network: who is online, who does not answer, who is new, whose address has changed. "Check every 30 s" keeps doing it while the map is open.
- macOS and Windows: "Save as web page" makes one HTML file with the clickable map. It opens in any browser without ExoIPtools, and ExoIPtools can open it as a map again.
- LAN scan: "Show as map".
- iPhone and iPad: LAN scan has the Trace button.

**0.11.0**
- LAN scan shows the operating system of every device with its logo: Windows, macOS, iOS, Android, Linux, RouterOS, NAS and TV systems. "Probably" marks a guess; point at it to see what it is based on. When a device gives too few signs, it says "unknown OS".
- LAN scan: the model of a device lines up with its name.

**0.10.0**
- **LAN Chat** (macOS, Windows, Android): messages and files between copies of ExoIPtools on the same network. No server and no internet needed; traffic is encrypted, a room password is optional.
- "Send to chat" next to the copy buttons of reports: puts the report into the chat's message box.
- Android: DNS and NSLookup with the system resolver work (they failed with "No such file or directory").
- Phones: the menu slides in with a swipe from the left side of the screen; close it with a swipe left, the cross, or a tap beside it. On Android, Back closes it too.
- Backspace in a text field only deletes text; it no longer jumps to the previous tool when the field is empty.
- Android: the keyboard no longer covers the bottom of the page.

**0.9.3**
- Windows: the installer has the ExoIPtools icon.

**0.9.2**
- Windows: Traceroute, MTR, Geo MTR, Ping, LED Ping and the ping in LAN scan work without administrator rights (ICMP, through the same system API as `tracert`).

**0.9.1**
- "Buy me a coffee" link at the bottom of the menu (macOS, Windows, Android), if you would like to support the app.

**0.9.0**
- iPhone and iPad: Traceroute, MTR and Geo MTR with the route map (ICMP), on a new engine that needs no special access.
- On phones the hop list fits the screen: host, loss and average on one line; IP, place and provider below.

**0.8.3**
- DNS on phones: every record takes two lines, so long addresses and TXT records are readable on any screen size.

**0.8.2**
- Speed test shows your IP address and provider again (Cloudflare had closed the address this came from).
- Speed test: one stalled answer from the server no longer turns jitter into thousands of milliseconds.
- Whois: the summary of a domain lists only its own name servers, not those of the whole .com zone.

**0.8.1**
- macOS: the app is signed with a Developer ID and notarized by Apple, so it opens without "Open Anyway".
- iPhone and Android: the screen stays on while LAN scan is running.
- LAN scan opens fresh sockets for every sweep, so watching can continue after the phone was locked or the computer slept.

**0.8.0**
- LAN scan keeps running until Stop. Devices that join the network are marked **NEW** and move to the top; every device shows how long ago it appeared (`0:05 ago`, `1:30 ago`).

**0.7.1**
- LED Ping switches the port back on if the app quits in the middle of "port off/on".
- LAN scan is first in the sidebar; the Light theme works when macOS is in dark mode.

All versions: [releases](https://github.com/jandiradmin/ExoTools/releases).

## Tools

| Tool | What it does | Backend |
|---|---|---|
| Internet check | One button: goes from your network through the router to the internet, DNS, web pages and IPv6, and says in plain words where it stops and what to do. Recognises sign-in pages of hotel Wi-Fi, lost packets, weak signal, a wrong clock | ICMP, TCP and HTTP to 1.1.1.1, 8.8.8.8, Cloudflare, Google, Apple, Wikipedia; conclusions in `lib/netcheck.ts` |
| My IP | Public IPv4/IPv6, geolocation, ISP/ASN, map, local interfaces, lookup any IP | ipify + ip-api.com, `if-addrs` |
| IP Config | Host name, interfaces (IP/mask, MAC, MTU, state, traffic), default gateway, DNS servers — like `ipconfig /all` | `netdev`, system resolver config |
| Ping | ICMP or TCP-connect ping, live RTT chart, loss/jitter/stddev | `surge-ping`, tokio |
| LED Ping | Blinks the LED of a switch port in your pattern (blink, N flashes, Morse) to find which port a device is plugged into. On managed switches it finds the port by MAC | traffic bursts (any switch), MikroTik RouterOS API, SNMP v1/v2c |
| Traceroute | Route to host (ICMP/UDP/TCP; iPhone/iPad: ICMP), 3 probes per hop | `trippy-core`; iOS: own ICMP engine (`icmptrace.rs`) |
| MTR | Continuous traceroute with per-hop loss and latency stats | `trippy-core` |
| Geo MTR | MTR + city/country/ASN per hop + route map | `trippy-core` + ip-api.com + Leaflet |
| NSLookup | Name → all IPv4/IPv6 + CNAME chain, or IP → name | `hickory-resolver` |
| DNS (dig) | Any record type, any DNS server (empty = the system's), UDP/TCP, PTR, a check of common names (www, mail, _dmarc, DKIM keys…) | `hickory-resolver` |
| Whois | Domains, IPs, ASNs; follows referrals IANA → registry → registrar / RIR | raw TCP/43 |
| Port scan | nmap-style TCP connect scan: top-100 / common / 1–1024 / all / custom, open/closed/filtered, service names, banners | tokio |
| LAN scan | Every device on the local network: IP, name (DNS/mDNS/NetBIOS), MAC, vendor (IEEE OUI), operating system, ping — like arp-scan / Angry IP Scanner, no admin rights. Keeps watching until Stop: devices that join are marked **NEW**, and each device shows how long ago it appeared | ARP table (`sysctl`) + UDP sweep on macOS/Linux, `SendARP` on Windows |
| Network map | Devices of the local network around the router, with system logos, names and state. Saved to a file (`.json`), opened again and checked against the network. A ray means "in this network", not a real cable | Results of LAN scan; devices are recognised by MAC, then by address |
| Subnet calculator | Network, mask, wildcard, broadcast, first/last address, number of devices, class, address type, reverse zone, bits; "is this address inside?"; range → networks; split into subnets; VLSM plan; merge (supernet). IPv4 and IPv6 | Own code (`lib/subnet.ts`), no network needed |
| Wi-Fi channels | Networks around by channel on 2.4, 5 and 6 GHz charts: signal, width, security, standard, load; quietest channel, advice for your own network, signal over time; coverage map on a floor plan with before/after comparison. macOS, Windows, Android | CoreWLAN, WLAN API, WifiManager |
| Net monitor | Which apps use the network right now: per-app traffic split into Internet / LAN / loopback, live connections with names and owners, a world map, marks for a new country or company, the apps with the most traffic (macOS) | `nettop` |
| Speed test | Ping, jitter, download, upload (4 streams, 10 s each); ping under load, which shows whether calls and games survive a big download | speed.cloudflare.com, provider name from Team Cymru DNS |
| LAN Chat | Messages and files (up to 1 GB) between copies of ExoIPtools on one network, with an optional room password. Links open in the browser, IP addresses and host names open a menu of tools. macOS, Windows, Android, iPhone, iPad | UDP discovery (port 47800), direct TCP links encrypted with Noise (`snow`; on iOS with the system's CryptoKit), Argon2 |

Also: interface in English, French, Ukrainian and Russian; text size and light / dark / auto theme; query history and favorites;
in-app updates on macOS and Windows. Net monitor is not available on phones; LAN Chat is not in the Mac App Store version; Traceroute, MTR and Geo MTR work on iPhone and iPad (ICMP only) but not yet on Android.

### LAN scan: watching for new devices

1. Press **Scan** with **Watch for new** on. The network is swept twice: that is the starting list.
2. Turn on or plug in a device. It appears at the top, marked **NEW**, with its own clock.
3. **Stop** ends the scan and freezes the clocks. **Copy list** exports them as text.

The network is swept again about every 5 seconds on computers and every 15 seconds on phones. A phone that was asleep during
the first sweeps can also be marked NEW; a listed device that reconnects with the same address is not. Phones suspend
apps in the background, so keep the app open on the screen.

The operating system is told from what a device shows by itself: Bonjour, UPnP and NetBIOS records, the greeting of its SSH and web server, a few typical open ports (22, 80, 135, 445, 3389, 8291, 62078), the ping TTL and the vendor. Nothing is logged in to. A computer whose firewall answers nothing stays "unknown OS". Turn **Names** off to skip these questions.

On macOS, LAN scan needs the Local Network permission (System Settings → Privacy & Security → Local Network); macOS asks on the first scan.

### LAN Chat

1. Open **LAN Chat** on each computer, enter a name and press **Join**. The copies find each other within a few seconds.
2. Everyone with the same password is in one room. Without a password, anyone on the network who opens LAN Chat can join.
3. **Ctrl+Enter** (or ⌘+Enter on a Mac) sends, **Enter** starts a new line.
4. A file is only offered: nothing is saved until the receiver presses **Download file**. It goes to Downloads and never replaces an existing file.

History is kept only until you leave the chat or close the app. If Windows asks about the firewall, allow ExoIPtools on private networks:
two Windows computers that both block incoming connections cannot connect. Guest Wi-Fi often isolates devices from each other; the chat does not work there.

No root needed on macOS and most Linux distros (unprivileged ICMP sockets).
On Windows everything in ICMP mode works without administrator rights; only UDP and TCP traceroute need "Run as administrator".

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

macOS release (signed, notarized, with the updater archive): `scripts/release-mac.sh`.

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
  lanscan.rs         LAN sweep, ARP table, watching for new devices; lanid.rs asks devices who they are
  chat.rs            LAN Chat: discovery, encrypted links, files; chatcmd.rs has its commands, applecrypto.rs the iOS encryption
  ledping.rs mikrotik.rs snmp.rs restore.rs   LED Ping methods; ports are switched back on at exit
  ping.rs trace.rs dns.rs whois.rs speedtest.rs myip.rs geo.rs ipconfig.rs portscan.rs
```
