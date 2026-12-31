//! LAN scan: finds the devices on the local network by ARP (like arp-scan / Angry IP Scanner),
//! without admin rights.
//!
//! * macOS / Linux: a tiny UDP datagram to every address makes the kernel ARP for it; the answers
//!   are read back from the ARP table (`arp -an`).
//! * Windows: `SendARP` (iphlpapi) sends a real ARP request per address and returns the MAC.
//!
//! ICMP ping adds latency where the OS allows unprivileged ICMP. Vendors come from the IEEE OUI
//! registry (Wireshark `manuf`), names from the system resolver (DNS, mDNS on macOS, NetBIOS on Windows).

use crate::Jobs;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(not(windows))]
use surge_ping::{Client, Config, IcmpPacket, PingIdentifier, PingSequence, ICMP};
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanOpts {
    /// "" = the network of the default interface, otherwise CIDR ("192.168.1.0/24") or one address.
    #[serde(default)]
    pub network: String,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub names: bool,
    /// Keep sweeping after the first result and flag devices that join, until cancelled.
    #[serde(default)]
    pub watch: bool,
}
fn default_timeout() -> u64 {
    1000
}
fn default_true() -> bool {
    true
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    pub ip: String,
    pub mac: Option<String>,
    pub vendor: Option<String>,
    /// Locally administered MAC: phones and laptops use random "private" addresses per network.
    pub random_mac: bool,
    pub hostname: Option<String>,
    /// What the device calls itself (AirPlay / Chromecast / UPnP / printer name).
    pub friendly: Option<String>,
    /// Model or manufacturer reported by the device (Bonjour, UPnP).
    pub model: Option<String>,
    /// What it offers: "AirPlay", "Printer", "File sharing"…
    pub services: Vec<String>,
    pub rtt_ms: Option<f64>,
    pub is_self: bool,
    pub is_gateway: bool,
    /// When this scan first saw the device (Unix time, ms).
    pub first_seen_ms: u64,
    /// Joined while the scan was watching, i.e. it was not there in the opening sweeps.
    pub is_new: bool,
    /// Operating system, None = unknown.
    pub os: Option<crate::osguess::Os>,
    /// Which of a few usual TCP ports are open (22, 80, 443…).
    pub ports: Vec<u16>,
    #[serde(skip)]
    pub signs: crate::osguess::Signs,
}

impl Host {
    fn guess_os(&mut self) {
        self.os = if self.is_self {
            Some(crate::osguess::this_device())
        } else {
            let t = |v: &Option<String>| v.clone().unwrap_or_default();
            crate::osguess::guess(
                &self.signs,
                &crate::osguess::Known {
                    vendor: &t(&self.vendor),
                    hostname: &t(&self.hostname),
                    friendly: &t(&self.friendly),
                    model: &t(&self.model),
                    services: &self.services,
                },
            )
        };
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LanEvent {
    Start { network: String, interface: String, total: usize, method: String, icmp: bool },
    Host(Host),
    Progress { done: usize, found: usize },
    /// `blocked`: macOS refused this app access to the local network (Privacy → Local Network),
    /// so the ARP table came back empty and LAN datagrams were dropped.
    /// With `watch` this ends the opening sweeps; `Host` events keep coming until the job is cancelled.
    Done { elapsed_ms: f64, done: usize, found: usize, blocked: bool },
}

// ---------------------------------------------------------------- vendors

static OUI_GZ: &[u8] = include_bytes!("oui.tsv.gz");

fn oui_db() -> &'static HashMap<u32, &'static str> {
    static DB: OnceLock<HashMap<u32, &'static str>> = OnceLock::new();
    DB.get_or_init(|| {
        let mut text = String::new();
        let _ = flate2::read::GzDecoder::new(OUI_GZ).read_to_string(&mut text);
        let text: &'static str = Box::leak(text.into_boxed_str());
        text.lines()
            .filter_map(|l| {
                let (p, name) = l.split_once('\t')?;
                Some((u32::from_str_radix(p, 16).ok()?, name))
            })
            .collect()
    })
}

/// Parse "a:b:c:d:e:f" / "a-b-c-d-e-f" (with or without leading zeros) into bytes.
pub fn parse_mac(s: &str) -> Option<[u8; 6]> {
    let parts: Vec<&str> = s.trim().split([':', '-']).collect();
    if parts.len() != 6 {
        return None;
    }
    let mut m = [0u8; 6];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty() || p.len() > 2 {
            return None;
        }
        m[i] = u8::from_str_radix(p, 16).ok()?;
    }
    // 02:00:00:00:00:00 is what macOS hands out instead of a real MAC when an app has no
    // Local Network access.
    (m != [0; 6] && m != [0xff; 6] && m != [2, 0, 0, 0, 0, 0]).then_some(m)
}

fn fmt_mac(m: [u8; 6]) -> String {
    m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

pub fn vendor(m: [u8; 6]) -> Option<&'static str> {
    oui_db().get(&(((m[0] as u32) << 16) | ((m[1] as u32) << 8) | m[2] as u32)).copied()
}

fn fill_mac(h: &mut Host, m: [u8; 6]) {
    h.mac = Some(fmt_mac(m));
    h.random_mac = m[0] & 0x02 != 0;
    h.vendor = vendor(m).map(str::to_string);
}

// ---------------------------------------------------------------- network

pub fn parse_network(s: &str) -> Result<(Ipv4Addr, u8), String> {
    let s = s.trim();
    let (ip, prefix) = match s.split_once('/') {
        Some((a, p)) => (a.trim(), p.trim().parse::<u8>().map_err(|_| format!("Bad prefix: /{p}"))?),
        // A bare address means its /24.
        None => (s, 24),
    };
    let ip: Ipv4Addr = ip.parse().map_err(|_| format!("Not an IPv4 network: {s}"))?;
    if prefix > 32 {
        return Err(format!("Bad prefix: /{prefix}"));
    }
    if prefix < 20 {
        return Err("Network too large: use /20 (4094 addresses) or smaller".into());
    }
    Ok((ip, prefix))
}

pub fn host_range(ip: Ipv4Addr, prefix: u8) -> Vec<Ipv4Addr> {
    let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
    let base = u32::from(ip) & mask;
    let size = 1u64 << (32 - prefix);
    if prefix >= 31 {
        (0..size).map(|i| Ipv4Addr::from(base + i as u32)).collect()
    } else {
        // Skip the network and broadcast addresses.
        (1..size - 1).map(|i| Ipv4Addr::from(base + i as u32)).collect()
    }
}

struct Local {
    iface: String,
    ip: Option<Ipv4Addr>,
    mac: Option<[u8; 6]>,
    gateway: Option<Ipv4Addr>,
    gateway_mac: Option<[u8; 6]>,
}

fn net_contains(net: Ipv4Addr, prefix: u8, ip: Ipv4Addr) -> bool {
    let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
    u32::from(net) & mask == u32::from(ip) & mask
}

/// Pick the network to scan and the local interface that sits on it.
fn plan(network: &str) -> Result<(Ipv4Addr, u8, Local), String> {
    let ifaces = netdev::get_interfaces();
    let (net, prefix) = if network.trim().is_empty() {
        let d = ifaces
            .iter()
            .find(|i| i.default && !i.ipv4.is_empty())
            .or_else(|| ifaces.iter().find(|i| i.is_up() && !i.is_loopback() && !i.ipv4.is_empty()))
            .ok_or("No active IPv4 network found")?;
        let n = d.ipv4[0];
        // Very large networks (e.g. /16) are cut down to the /24 around this machine.
        let p = n.prefix_len();
        (n.addr(), if p < 20 { 24 } else { p })
    } else {
        parse_network(network)?
    };
    let iface = ifaces.iter().find(|i| {
        !i.is_loopback() && i.ipv4.iter().any(|n| net_contains(net, prefix.min(n.prefix_len()), n.addr()))
    });
    let mac_of = |m: &netdev::MacAddr| parse_mac(&m.to_string());
    let local = match iface {
        Some(i) => Local {
            iface: i.friendly_name.clone().unwrap_or_else(|| i.name.clone()),
            ip: i.ipv4.iter().map(|n| n.addr()).find(|a| net_contains(net, prefix, *a)),
            mac: i.mac_addr.as_ref().and_then(mac_of),
            gateway: i.gateway.as_ref().and_then(|g| g.ipv4.first().copied()),
            gateway_mac: i.gateway.as_ref().and_then(|g| mac_of(&g.mac_addr)),
        },
        None => Local { iface: String::new(), ip: None, mac: None, gateway: None, gateway_mac: None },
    };
    let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
    Ok((Ipv4Addr::from(u32::from(net) & mask), prefix, local))
}

// ---------------------------------------------------------------- ARP

/// Ask for one address' MAC directly (Windows).
#[cfg(windows)]
pub(crate) async fn arp_request(ip: Ipv4Addr) -> Option<[u8; 6]> {
    tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 8];
        let mut len = buf.len() as u32;
        let dest = u32::from_ne_bytes(ip.octets());
        let rc = unsafe {
            windows_sys::Win32::NetworkManagement::IpHelper::SendARP(dest, 0, buf.as_mut_ptr().cast(), &mut len)
        };
        (rc == 0 && len >= 6).then(|| [buf[0], buf[1], buf[2], buf[3], buf[4], buf[5]])
    })
    .await
    .ok()
    .flatten()
    .filter(|m| *m != [0; 6])
}

/// Parse `arp -an` (macOS/BSD/Linux) or `arp -a` (Windows) output into (ip, mac) pairs.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
pub fn parse_arp_table(text: &str) -> Vec<(Ipv4Addr, [u8; 6])> {
    text.lines()
        .filter_map(|l| {
            let mut ip = None;
            let mut mac = None;
            for tok in l.split_whitespace() {
                let t = tok.trim_matches(|c| c == '(' || c == ')');
                if ip.is_none() {
                    if let Ok(a) = t.parse::<Ipv4Addr>() {
                        ip = Some(a);
                        continue;
                    }
                }
                if ip.is_some() && mac.is_none() {
                    mac = parse_mac(t);
                }
            }
            Some((ip?, mac?))
        })
        .filter(|(ip, _)| !ip.is_multicast() && !ip.is_broadcast())
        .collect()
}

/// macOS: read the ARP table straight from the kernel (what `arp -an` does). It has to happen in
/// this process: macOS hides the table from child processes such as `/usr/sbin/arp`, because the
/// Local Network permission belongs to the app, not to the tools it runs.
#[cfg(target_os = "macos")]
pub(crate) async fn read_arp_table() -> Vec<(Ipv4Addr, [u8; 6])> {
    tokio::task::spawn_blocking(sysctl_arp_table).await.unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn sysctl_arp_table() -> Vec<(Ipv4Addr, [u8; 6])> {
    let mut mib = [libc::CTL_NET, libc::PF_ROUTE, 0, libc::AF_INET, libc::NET_RT_FLAGS, libc::RTF_LLINFO];
    // The table can grow between the two calls: retry a few times with some headroom.
    for _ in 0..3 {
        let mut len: libc::size_t = 0;
        let rc = unsafe { libc::sysctl(mib.as_mut_ptr(), 6, std::ptr::null_mut(), &mut len, std::ptr::null_mut(), 0) };
        // len 0: empty table, or macOS hid it (no Local Network permission).
        if rc != 0 || len == 0 {
            return Vec::new();
        }
        len += len / 4 + 512;
        let mut buf = vec![0u8; len];
        let rc = unsafe { libc::sysctl(mib.as_mut_ptr(), 6, buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
        if rc == 0 {
            buf.truncate(len);
            return parse_rt_dump(&buf);
        }
        if std::io::Error::last_os_error().raw_os_error() != Some(libc::ENOMEM) {
            return Vec::new();
        }
    }
    Vec::new()
}

/// Walk the `rt_msghdr` + sockaddr_inarp + sockaddr_dl records of a NET_RT_FLAGS dump.
#[cfg(target_os = "macos")]
fn parse_rt_dump(buf: &[u8]) -> Vec<(Ipv4Addr, [u8; 6])> {
    let hdr = std::mem::size_of::<libc::rt_msghdr>();
    let roundup = |n: usize| if n == 0 { 4 } else { (n + 3) & !3 };
    let mut out = Vec::new();
    let mut off = 0;
    while off + hdr <= buf.len() {
        let msglen = u16::from_ne_bytes([buf[off], buf[off + 1]]) as usize;
        if msglen < hdr || off + msglen > buf.len() {
            break;
        }
        let rec = &buf[off..off + msglen];
        off += msglen;
        // sockaddr_in: len, family, port(2), addr(4)
        let sin = &rec[hdr..];
        if sin.len() < 8 || sin[1] as i32 != libc::AF_INET {
            continue;
        }
        let ip = Ipv4Addr::new(sin[4], sin[5], sin[6], sin[7]);
        let sdl = match sin.get(roundup(sin[0] as usize)..) {
            Some(d) if d.len() >= 8 && d[1] as i32 == libc::AF_LINK => d,
            _ => continue,
        };
        // sockaddr_dl: len, family, index(2), type, nlen, alen, slen, data[nlen + alen]
        let (nlen, alen) = (sdl[5] as usize, sdl[6] as usize);
        if alen != 6 {
            continue; // incomplete entry
        }
        let Some(m) = sdl.get(8 + nlen..8 + nlen + 6) else { continue };
        let mac = [m[0], m[1], m[2], m[3], m[4], m[5]];
        if parse_mac(&fmt_mac(mac)).is_some() && !ip.is_multicast() && !ip.is_broadcast() {
            out.push((ip, mac));
        }
    }
    out
}

/// iOS and Android (10+) give apps no access to the ARP table: devices are found by ping, TCP and their own answers.
#[cfg(any(target_os = "ios", target_os = "android"))]
pub(crate) async fn read_arp_table() -> Vec<(Ipv4Addr, [u8; 6])> {
    Vec::new()
}

#[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))]
pub(crate) async fn read_arp_table() -> Vec<(Ipv4Addr, [u8; 6])> {
    match tokio::process::Command::new("/usr/sbin/arp").arg("-an").output().await {
        Ok(o) => parse_arp_table(&String::from_utf8_lossy(&o.stdout)),
        Err(_) => Vec::new(),
    }
}

// ---------------------------------------------------------------- names

/// Reverse lookup through the OS resolver, so it also gets mDNS (macOS) and NetBIOS/LLMNR (Windows) names.
fn system_name(ip: Ipv4Addr) -> Option<String> {
    let sa = socket2::SockAddr::from(SocketAddr::new(IpAddr::V4(ip), 0));
    #[cfg(unix)]
    let name = {
        let mut buf = [0 as libc::c_char; 1025];
        let rc = unsafe {
            libc::getnameinfo(
                sa.as_ptr().cast(),
                sa.len(),
                buf.as_mut_ptr(),
                buf.len() as _,
                std::ptr::null_mut(),
                0,
                libc::NI_NAMEREQD,
            )
        };
        if rc != 0 {
            return None;
        }
        unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned()
    };
    #[cfg(windows)]
    let name = {
        use windows_sys::Win32::Networking::WinSock::{GetNameInfoW, NI_NAMEREQD};
        // Make sure Winsock is initialised (std does it on first socket use).
        let _ = std::net::UdpSocket::bind("0.0.0.0:0");
        let mut buf = [0u16; 1025];
        let rc = unsafe {
            GetNameInfoW(sa.as_ptr().cast(), sa.len(), buf.as_mut_ptr(), buf.len() as u32, std::ptr::null_mut(), 0, NI_NAMEREQD as i32)
        };
        if rc != 0 {
            return None;
        }
        let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..n])
    };
    let name = name.trim_end_matches('.').to_string();
    (!name.is_empty() && name.parse::<IpAddr>().is_err()).then_some(name)
}

/// Ports that phones, computers, TVs, printers and routers commonly listen on (62078: every
/// iPhone/iPad; 7000: AirPlay; 8008/8009: Chromecast; 9100: printers). A connection that is
/// accepted or refused means the host is up; returns the time it took.
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
async fn tcp_alive(ip: Ipv4Addr, timeout: Duration) -> Option<f64> {
    const PORTS: [u16; 12] = [62078, 80, 443, 22, 445, 7000, 8008, 8009, 9100, 554, 5000, 8080];
    let t0 = Instant::now();
    let tries = PORTS.iter().map(|&p| {
        Box::pin(async move {
            match tokio::time::timeout(timeout, tokio::net::TcpStream::connect((ip, p))).await {
                Ok(Ok(_)) => Some(()),
                Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => Some(()),
                _ => None,
            }
        })
    });
    let mut set: futures_util::stream::FuturesUnordered<_> = tries.collect();
    while let Some(r) = set.next().await {
        if r.is_some() {
            return Some(t0.elapsed().as_secs_f64() * 1000.0);
        }
    }
    None
}

// ---------------------------------------------------------------- scan

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Sleep that ends early when the job is cancelled.
async fn pause(d: Duration, cancel: &AtomicBool) {
    let end = Instant::now() + d;
    while Instant::now() < end && !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[cfg(not(windows))]
fn icmp_client() -> Option<Client> {
    Client::new(&Config::builder().kind(ICMP::V4).build()).ok()
}

struct State {
    hosts: Mutex<HashMap<Ipv4Addr, Host>>,
    /// The opening sweeps are over: devices that appear from now on are new.
    baseline: AtomicBool,
    emit: Box<dyn Fn(LanEvent) + Send + Sync>,
}

impl State {
    /// Apply a change to a host and send it to the UI if anything changed. Returns true for a host not
    /// seen before, including another device (different MAC) that took over a known address.
    fn update(&self, ip: Ipv4Addr, f: impl FnOnce(&mut Host)) -> bool {
        let (new, ev) = {
            let mut hosts = self.hosts.lock().unwrap();
            let baseline = self.baseline.load(Ordering::Relaxed);
            let fresh = || Host { ip: ip.to_string(), first_seen_ms: now_ms(), is_new: baseline, ..Default::default() };
            let mut new = !hosts.contains_key(&ip);
            let h = hosts.entry(ip).or_insert_with(fresh);
            let before = h.clone();
            f(h);
            if baseline && !h.is_self && !h.is_gateway && before.mac.is_some() && h.mac != before.mac {
                *h = Host {
                    mac: h.mac.clone(),
                    vendor: h.vendor.clone(),
                    random_mac: h.random_mac,
                    ..fresh()
                };
                new = true;
            }
            h.guess_os();
            (new, (new || *h != before).then(|| h.clone()))
        };
        if let Some(h) = ev {
            (self.emit)(LanEvent::Host(h));
        }
        new
    }
    fn found(&self) -> usize {
        self.hosts.lock().unwrap().len()
    }
    /// Nobody but this machine and the router, which are known without asking.
    fn lonely(&self) -> bool {
        self.hosts.lock().unwrap().values().all(|h| h.is_self || h.is_gateway)
    }
    fn nameless(&self) -> Vec<Ipv4Addr> {
        let hosts = self.hosts.lock().unwrap();
        hosts.iter().filter(|(_, h)| !h.is_self && h.hostname.is_none() && h.friendly.is_none()).map(|(ip, _)| *ip).collect()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentNetwork {
    network: String,
    gateway_mac: Option<String>,
}

/// The network a scan takes when no range is given.
#[tauri::command]
pub async fn lan_network() -> Result<CurrentNetwork, String> {
    let (net, prefix, local) = tauri::async_runtime::spawn_blocking(|| plan("")).await.map_err(|e| e.to_string())??;
    Ok(CurrentNetwork { network: format!("{net}/{prefix}"), gateway_mac: local.gateway_mac.filter(|m| *m != [0; 6]).map(fmt_mac) })
}

#[tauri::command]
pub async fn lan_scan(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: LanOpts,
    on_event: Channel<LanEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let res = scan(&opts, move |e| { let _ = on_event.send(e); }, &cancel).await;
    jobs.finish(job_id);
    res
}

pub async fn scan(
    opts: &LanOpts,
    emit: impl Fn(LanEvent) + Send + Sync + 'static,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let started = Instant::now();
    let (net, prefix, local) = tauri::async_runtime::spawn_blocking({
        let n = opts.network.clone();
        move || plan(&n)
    })
    .await
    .map_err(|e| e.to_string())??;
    let targets = host_range(net, prefix);
    let total = targets.len();
    let timeout = Duration::from_millis(opts.timeout_ms.clamp(200, 5000));

    #[cfg(not(windows))]
    let mut icmp = icmp_client();
    emit(LanEvent::Start {
        network: format!("{net}/{prefix}"),
        interface: local.iface.clone(),
        total,
        method: if cfg!(windows) {
            "ARP (SendARP) · Bonjour, UPnP, NetBIOS".into()
        } else if cfg!(any(target_os = "ios", target_os = "android")) {
            "ping + TCP sweep · Bonjour, UPnP, NetBIOS".into()
        } else {
            "ARP table + UDP sweep · Bonjour, UPnP, NetBIOS".into()
        },
        #[cfg(windows)]
        icmp: true,
        #[cfg(not(windows))]
        icmp: icmp.is_some(),
    });
    let st = Arc::new(State { hosts: Mutex::new(HashMap::new()), baseline: AtomicBool::new(false), emit: Box::new(emit) });

    // This machine and the router are known up front.
    if let Some(ip) = local.ip {
        let me = gethostname::gethostname().to_string_lossy().into_owned();
        st.update(ip, |h| {
            h.is_self = true;
            if let Some(m) = local.mac {
                fill_mac(h, m);
            }
            h.hostname = Some(me);
            h.rtt_ms = Some(0.0);
        });
    }
    if let Some(gw) = local.gateway.filter(|g| net_contains(net, prefix, *g)) {
        if let Some(m) = local.gateway_mac {
            st.update(gw, |h| {
                h.is_gateway = true;
                fill_mac(h, m);
            });
        }
    }

    // Names are looked up in the background as hosts appear.
    // Each lookup holds about ten sockets.
    let name_sem = Arc::new(tokio::sync::Semaphore::new(24));
    let over = Arc::new(AtomicBool::new(false));
    let name_tasks: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>> = Arc::default();
    let want_names = opts.names;
    let lookup_name = {
        let st = st.clone();
        let sem = name_sem.clone();
        let tasks = name_tasks.clone();
        let over = over.clone();
        move |ip: Ipv4Addr| {
            if !want_names {
                return;
            }
            let st = st.clone();
            let sem = sem.clone();
            let over = over.clone();
            let mut tasks = tasks.lock().unwrap();
            tasks.retain(|t| !t.is_finished());
            tasks.push(tokio::spawn(async move {
                let _permit = sem.acquire().await;
                // The scan ended while this one was in the queue: leave the sockets to the next scan.
                if over.load(Ordering::Relaxed) {
                    return;
                }
                let (r, id) = tokio::join!(
                    tokio::time::timeout(Duration::from_secs(5), tokio::task::spawn_blocking(move || system_name(ip))),
                    crate::lanid::identify(ip),
                );
                let sys = match r {
                    Ok(Ok(n)) => n,
                    _ => None,
                };
                st.update(ip, |h| {
                    if h.hostname.is_none() {
                        h.hostname = sys.or(id.hostname);
                    }
                    if h.mac.is_none() {
                        if let Some(m) = id.mac {
                            fill_mac(h, m);
                        }
                    }
                    if h.friendly.is_none() {
                        h.friendly = id.friendly.filter(|f| Some(f) != h.hostname.as_ref());
                    }
                    if h.model.is_none() {
                        h.model = id.model;
                    }
                    h.ports.extend(&id.signs.open);
                    h.ports.sort_unstable();
                    h.ports.dedup();
                    // The TTL comes from the ping, the rest from the questions above.
                    h.signs = crate::osguess::Signs { ttl: h.signs.ttl, ..id.signs };
                    for s in id.services {
                        if !h.services.contains(&s) {
                            h.services.push(s);
                        }
                    }
                });
            }));
        }
    };
    let found_ips: Vec<Ipv4Addr> = st.hosts.lock().unwrap().keys().copied().collect();
    for ip in found_ips {
        if Some(ip) != local.ip {
            lookup_name(ip);
        }
    }

    #[cfg(not(windows))]
    let in_net = move |ip: &Ipv4Addr| net_contains(net, prefix, *ip);
    let gateway = local.gateway;
    let mark = move |h: &mut Host, ip: Ipv4Addr| {
        if Some(ip) == gateway {
            h.is_gateway = true;
        }
    };

    // macOS/Linux: the ARP table is polled while the sweep runs.
    let sweep_done = Arc::new(AtomicBool::new(false));
    let arp_seen = Arc::new(AtomicUsize::new(0));
    #[cfg(not(windows))]
    let poller = {
        let st = st.clone();
        let done = sweep_done.clone();
        let arp_seen = arp_seen.clone();
        let lookup_name = lookup_name.clone();
        tokio::spawn(async move {
            loop {
                let finished = done.load(Ordering::Relaxed);
                for (ip, m) in read_arp_table().await.into_iter().filter(|(ip, _)| in_net(ip)) {
                    arp_seen.fetch_add(1, Ordering::Relaxed);
                    if st.update(ip, |h| {
                        fill_mac(h, m);
                        mark(h, ip);
                    }) {
                        lookup_name(ip);
                    }
                }
                if finished {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(700)).await;
            }
        })
    };
    #[cfg(not(windows))]
    let mut udp = tokio::net::UdpSocket::bind("0.0.0.0:0").await.ok();

    let mut done = 0usize;
    #[cfg(not(windows))]
    let ident = PingIdentifier((std::process::id() as u16) ^ 0x4c41);
    let watch = opts.watch;
    // A pass costs a ping (and on phones a dozen TCP connects) per address: be gentler on batteries.
    let interval = Duration::from_secs(if cfg!(any(target_os = "ios", target_os = "android")) { 15 } else { 4 });
    let mut pass = 0u32;
    // Watching: a second opening sweep catches devices that slept through the first one, so they
    // are not reported as new.
    let mut opening_passes = if watch { 2 } else { 1 };
    let mut again = 2;
    let mut asked: HashMap<Ipv4Addr, u8> = HashMap::new();
    let mut moved = false;
    loop {
        // Fresh sockets for every later pass: iOS closes them while the app is suspended, and they can
        // go stale when a computer sleeps or changes networks. Watching has to survive both.
        if pass > 0 {
            #[cfg(not(windows))]
            {
                icmp = icmp_client();
                udp = tokio::net::UdpSocket::bind("0.0.0.0:0").await.ok();
            }
            // On another network now: the addresses being asked are not there any more.
            if opts.network.trim().is_empty() {
                if let Ok(Ok((n, p, l))) = tauri::async_runtime::spawn_blocking(|| plan("")).await {
                    if l.ip.is_some() && (n, p) != (net, prefix) {
                        moved = true;
                        break;
                    }
                }
            }
            // A device that slept when it was asked for its name gets a few more chances.
            if pass % 5 == 0 {
                for ip in st.nameless() {
                    let n = asked.entry(ip).or_default();
                    if *n < 4 {
                        *n += 1;
                        lookup_name(ip);
                    }
                }
            }
        }
        let probes = futures_util::stream::iter(targets.iter().copied().enumerate())
            .take_while(|_| {
                let go = !cancel.load(Ordering::Relaxed);
                async move { go }
            })
            .map(|(i, ip)| {
                #[cfg(windows)]
                let _ = i; // the ping sequence number elsewhere
                #[cfg(not(windows))]
                let icmp = icmp.clone();
                #[cfg(not(windows))]
                let udp = &udp;
                async move {
                    #[cfg(not(windows))]
                    {
                        // Any datagram makes the kernel resolve the address with ARP first.
                        if let Some(u) = udp {
                            let _ = u.send_to(b"exotools", (ip, 9)).await;
                        }
                    }
                    #[cfg(windows)]
                    let ping = async {
                        let e = crate::winicmp::ping(IpAddr::V4(ip), vec![0u8; 16], timeout).await.ok()??;
                        // A router's "unreachable" is not a device.
                        (e.ok().is_ok() && e.from == IpAddr::V4(ip)).then_some((e.rtt_ms, e.ttl))
                    };
                    #[cfg(not(windows))]
                    let ping = async {
                        let c = icmp?;
                        let mut p = c.pinger(IpAddr::V4(ip), ident).await;
                        p.timeout(timeout);
                        p.ping(PingSequence(i as u16), &[0u8; 16]).await.ok().map(|(reply, rtt)| {
                            let ttl = match reply {
                                IcmpPacket::V4(r) => r.get_ttl(),
                                IcmpPacket::V6(_) => None,
                            };
                            (rtt.as_secs_f64() * 1000.0, ttl)
                        })
                    };
                    #[cfg(windows)]
                    let (mac, rtt) = tokio::join!(arp_request(ip), ping);
                    #[cfg(not(windows))]
                    let (mac, rtt): (Option<[u8; 6]>, _) = (None, ping.await);
                    // No ARP table on iOS: a device that ignores ping still answers (or refuses) TCP.
                    let tcp = if cfg!(any(target_os = "ios", target_os = "android")) && rtt.is_none() { tcp_alive(ip, timeout).await } else { None };
                    (ip, mac, rtt.map(|r| r.0).or(tcp), rtt.and_then(|r| r.1))
                }
            })
            .buffer_unordered(if cfg!(windows) { 128 } else { 256 });
        let mut probes = std::pin::pin!(probes);
        let mut last = Instant::now();
        while let Some((ip, mac, rtt, ttl)) = probes.next().await {
            if pass == 0 {
                done += 1;
            }
            if mac.is_some() || rtt.is_some() {
                if st.update(ip, |h| {
                    if let Some(m) = mac {
                        fill_mac(h, m);
                    }
                    if rtt.is_some() && !h.is_self {
                        h.rtt_ms = rtt;
                    }
                    h.signs.ttl = ttl.or(h.signs.ttl);
                    mark(h, ip);
                }) {
                    lookup_name(ip);
                }
            }
            if pass == 0 && last.elapsed() > Duration::from_millis(150) {
                last = Instant::now();
                (st.emit)(LanEvent::Progress { done, found: st.found() });
            }
            if cancel.load(Ordering::Relaxed) {
                break;
            }
        }

        // Late ARP replies.
        #[cfg(not(windows))]
        pause(Duration::from_millis(800), cancel).await;

        pass += 1;
        // Now and then a whole sweep gets no answer at all (the radio was away): one silent sweep
        // does not prove that nobody is there.
        if pass == opening_passes && again > 0 && total > 1 && st.lonely() && !cancel.load(Ordering::Relaxed) {
            again -= 1;
            opening_passes += 1;
            pause(Duration::from_millis(700), cancel).await;
            continue;
        }
        if pass == opening_passes || (pass < opening_passes && cancel.load(Ordering::Relaxed)) {
            // Without `watch` the poller stops here, after one last look at the table.
            #[cfg(not(windows))]
            if !watch {
                sweep_done.store(true, Ordering::Relaxed);
                while !poller.is_finished() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
            st.baseline.store(true, Ordering::Relaxed);
            // Wait for the name lookups (bounded), unless cancelled.
            let tasks: Vec<_> = std::mem::take(&mut *name_tasks.lock().unwrap());
            tokio::select! {
                _ = futures_util::future::join_all(tasks) => {}
                _ = pause(Duration::from_secs(6), cancel) => {}
            }
            // After a full sweep the kernel always knows at least the router's MAC; an empty table means
            // the OS hid it from us. macOS also hides our own MAC in that case.
            let blocked = cfg!(target_os = "macos")
                && !cancel.load(Ordering::Relaxed)
                && done > 0
                && arp_seen.load(Ordering::Relaxed) == 0
                // Others answered the ping: the network is open, only the table is hidden.
                && st.lonely();
            (st.emit)(LanEvent::Done {
                elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
                done,
                found: st.found(),
                blocked,
            });
            if !watch || blocked {
                break;
            }
        }
        if pass >= opening_passes {
            pause(interval, cancel).await;
        }
        if cancel.load(Ordering::Relaxed) {
            break;
        }
    }
    over.store(true, Ordering::Relaxed);
    sweep_done.store(true, Ordering::Relaxed);
    #[cfg(not(windows))]
    let _ = poller.await;
    if moved {
        return Err("This device moved to another network. Scan again.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Watching the real network for half a minute: ends by itself only when something is wrong. Counts only.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn live_watch() {
        #[cfg(unix)]
        crate::more_files();
        let hosts: Arc<Mutex<HashMap<String, Host>>> = Arc::default();
        let cancel = Arc::new(AtomicBool::new(false));
        let (h, c) = (hosts.clone(), cancel.clone());
        tokio::spawn(async move {
            for _ in 0..6 {
                tokio::time::sleep(Duration::from_secs(5)).await;
                let h = h.lock().unwrap();
                let named = h.values().filter(|x| x.hostname.is_some() || x.friendly.is_some()).count();
                println!("hosts {} named {named} new {}", h.len(), h.values().filter(|x| x.is_new).count());
            }
            c.store(true, Ordering::Relaxed);
        });
        let opts = LanOpts { network: String::new(), timeout_ms: 1000, names: true, watch: true };
        let h = hosts.clone();
        let t = Instant::now();
        scan(&opts, move |e| { if let LanEvent::Host(x) = e { h.lock().unwrap().insert(x.ip.clone(), x); } }, &cancel).await.unwrap();
        println!("ended after {:.1}s", t.elapsed().as_secs_f64());
        assert!(t.elapsed() > Duration::from_secs(29));
    }

    /// Several scans in a row on the real network: `ulimit -n 256` is what macOS gives an app.
    /// Prints counts only.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn live_repeat() {
        #[cfg(unix)]
        println!("limit {}", crate::more_files());
        for run in 0..6 {
            let hosts: Arc<Mutex<HashMap<String, Host>>> = Arc::default();
            let peak = Arc::new(AtomicUsize::new(0));
            let over = Arc::new(AtomicBool::new(false));
            let watch = {
                let (peak, over) = (peak.clone(), over.clone());
                std::thread::spawn(move || {
                    while !over.load(Ordering::Relaxed) {
                        let n = std::fs::read_dir("/dev/fd").map(|d| d.count()).unwrap_or(999);
                        peak.fetch_max(n, Ordering::Relaxed);
                        std::thread::sleep(Duration::from_millis(20));
                    }
                })
            };
            let opts = LanOpts { network: String::new(), timeout_ms: 1000, names: true, watch: false };
            let h = hosts.clone();
            let t = Instant::now();
            let r = scan(&opts, move |e| { if let LanEvent::Host(x) = e { h.lock().unwrap().insert(x.ip.clone(), x); } }, &AtomicBool::new(false)).await;
            over.store(true, Ordering::Relaxed);
            watch.join().unwrap();
            let h = hosts.lock().unwrap();
            println!(
                "run {run}: {:?} hosts {} mac {} ping {} named {} peak fds {} left {} in {:.1}s",
                r.is_ok(), h.len(), h.values().filter(|x| x.mac.is_some()).count(), h.values().filter(|x| x.rtt_ms.is_some()).count(),
                h.values().filter(|x| x.hostname.is_some() || x.friendly.is_some()).count(),
                peak.load(Ordering::Relaxed), std::fs::read_dir("/dev/fd").map(|d| d.count()).unwrap_or(999), t.elapsed().as_secs_f64()
            );
        }
    }

    #[test]
    fn networks() {
        assert_eq!(parse_network("192.168.1.0/24").unwrap(), ("192.168.1.0".parse().unwrap(), 24));
        assert_eq!(parse_network("10.0.0.7").unwrap().1, 24);
        assert!(parse_network("10.0.0.0/8").is_err());
        assert_eq!(host_range("192.168.1.77".parse().unwrap(), 24).len(), 254);
        assert_eq!(host_range("192.168.1.77".parse().unwrap(), 24)[0], "192.168.1.1".parse::<Ipv4Addr>().unwrap());
        assert_eq!(host_range("10.0.0.5".parse().unwrap(), 32).len(), 1);
    }

    #[test]
    fn arp_tables() {
        let mac = "? (192.168.4.8) at ba:6f:0:1a:40:4 on en0 ifscope [ethernet]\n\
                   ? (192.168.4.9) at (incomplete) on en0 ifscope [ethernet]\n\
                   ? (224.0.0.251) at 1:0:5e:0:0:fb on en0 ifscope permanent [ethernet]";
        assert_eq!(parse_arp_table(mac), vec![("192.168.4.8".parse().unwrap(), [0xba, 0x6f, 0, 0x1a, 0x40, 4])]);
        let win = "Interface: 192.168.1.10 --- 0xb\n  Internet Address      Physical Address      Type\n  \
                   192.168.1.1           d0-21-f9-c3-27-5f     dynamic\n  192.168.1.255         ff-ff-ff-ff-ff-ff     static";
        assert_eq!(parse_arp_table(win), vec![("192.168.1.1".parse().unwrap(), [0xd0, 0x21, 0xf9, 0xc3, 0x27, 0x5f])]);
    }

    #[test]
    fn new_devices_after_baseline() {
        let st = State { hosts: Mutex::default(), baseline: AtomicBool::new(false), emit: Box::new(|_| {}) };
        let (a, b): (Ipv4Addr, Ipv4Addr) = ("10.0.0.2".parse().unwrap(), "10.0.0.3".parse().unwrap());
        let get = |ip: &Ipv4Addr| st.hosts.lock().unwrap()[ip].clone();
        assert!(st.update(a, |h| fill_mac(h, [0, 1, 2, 3, 4, 5])));
        assert!(!get(&a).is_new && get(&a).first_seen_ms > 0);
        st.baseline.store(true, Ordering::Relaxed);
        // Answering again does not make a known device new.
        assert!(!st.update(a, |h| h.rtt_ms = Some(1.0)));
        assert!(!get(&a).is_new);
        // Found by ping first, MAC later: new once, and the time does not move.
        assert!(st.update(b, |h| h.rtt_ms = Some(2.0)));
        let t = get(&b).first_seen_ms;
        assert!(!st.update(b, |h| fill_mac(h, [0, 1, 2, 3, 4, 6])));
        assert!(get(&b).is_new && get(&b).first_seen_ms == t);
        // Another device on a known address is new and drops the old name.
        st.update(a, |h| h.hostname = Some("old".into()));
        assert!(st.update(a, |h| fill_mac(h, [0, 1, 2, 3, 4, 7])));
        assert!(get(&a).is_new && get(&a).hostname.is_none());
    }

    /// Watch mode keeps running after Done and stops on cancel.
    #[tokio::test]
    async fn watch_until_cancelled() {
        let opts = LanOpts { network: String::new(), timeout_ms: 300, names: false, watch: true };
        let cancel = Arc::new(AtomicBool::new(false));
        let done_at = Arc::new(Mutex::new(None));
        let (c, d, t0) = (cancel.clone(), done_at.clone(), Instant::now());
        let emit = move |e| match e {
            LanEvent::Done { blocked, .. } => {
                *d.lock().unwrap() = Some((Instant::now(), blocked));
                let c = c.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(12)).await;
                    c.store(true, Ordering::Relaxed);
                });
            }
            LanEvent::Host(h) if h.is_new => println!("NEW at {:?}: {} {:?}", t0.elapsed(), h.ip, h.vendor),
            _ => {}
        };
        scan(&opts, emit, &cancel).await.unwrap();
        let (at, blocked) = done_at.lock().unwrap().expect("Done sent");
        println!("opening {:?}, total {:?}, blocked {blocked}", at - t0, t0.elapsed());
        assert!(blocked || at.elapsed() >= Duration::from_secs(12));
        assert!(at.elapsed() < Duration::from_secs(15));
    }

    #[test]
    fn vendors() {
        assert_eq!(vendor([0xd0, 0x21, 0xf9, 0, 0, 0]), Some("Ubiquiti"));
        assert!(oui_db().len() > 30_000);
    }

    #[tokio::test]
    async fn scan_local() {
        let opts = LanOpts { network: String::new(), timeout_ms: 800, names: true, watch: false };
        let cancel = AtomicBool::new(false);
        scan(&opts, |e| match e {
            LanEvent::Progress { .. } => {}
            e => println!("{e:?}"),
        }, &cancel)
        .await
        .unwrap();
    }
}
