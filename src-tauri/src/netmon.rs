//! Per-application network monitor (Little Snitch-style traffic view, no filtering).
//!
//! macOS: samples `nettop -L 1` (no root needed — it sees every process) on a fixed
//! interval and turns its cumulative per-process / per-connection byte counters into
//! per-tick deltas, grouped by application bundle and split by where the peer is:
//! the Internet, the local network (private / link-local / multicast) or loopback.

use serde::Serialize;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;

use crate::Jobs;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ConnView {
    pub proto: String,
    pub local: String,
    pub remote: String,
    pub state: String,
    /// "inet" | "lan" | "lo"
    pub class: &'static str,
    /// Bytes since the connection was opened.
    pub rx: u64,
    pub tx: u64,
    /// Bytes during this tick.
    pub d_rx: u64,
    pub d_tx: u64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppSample {
    pub key: String,
    pub name: String,
    pub path: Option<String>,
    pub procs: Vec<String>,
    pub pids: Vec<u32>,
    /// Bytes during this tick: [rx, tx] per class.
    pub inet: [u64; 2],
    pub lan: [u64; 2],
    pub lo: [u64; 2],
    pub conns: Vec<ConnView>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NetMonEvent {
    #[serde(rename_all = "camelCase")]
    Start { source: String },
    #[serde(rename_all = "camelCase")]
    Tick { t: u64, dt_ms: u64, apps: Vec<AppSample> },
    #[serde(rename_all = "camelCase")]
    Error { message: String },
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Class {
    Inet,
    Lan,
    Lo,
}

impl Class {
    fn name(self) -> &'static str {
        match self {
            Class::Inet => "inet",
            Class::Lan => "lan",
            Class::Lo => "lo",
        }
    }
}

/// Where a peer address lives. `*` (unconnected socket) counts as local network.
pub fn classify(remote_ip: Option<IpAddr>, local_ip: Option<IpAddr>) -> Class {
    let Some(ip) = remote_ip else {
        return if local_ip.is_some_and(|l| l.is_loopback()) { Class::Lo } else { Class::Lan };
    };
    match ip {
        IpAddr::V4(v) => {
            if v.is_loopback() {
                Class::Lo
            } else if v.is_private() || v.is_link_local() || v.is_multicast() || v.is_broadcast() || v.is_unspecified() {
                Class::Lan
            } else {
                Class::Inet
            }
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return classify(Some(IpAddr::V4(v4)), local_ip);
            }
            let s = v.segments()[0];
            if v.is_loopback() {
                Class::Lo
            } else if v.is_unspecified() || v.is_multicast() || (s & 0xffc0) == 0xfe80 || (s & 0xfe00) == 0xfc00 {
                Class::Lan
            } else {
                Class::Inet
            }
        }
    }
}

/// Split an endpoint printed by nettop into (address, port).
/// IPv4: `192.168.1.2:443`, IPv6: `2001:db8::1.443`, `fe80::1%en0.5353`, wildcard `*:*` / `*.*`.
pub fn split_endpoint(ep: &str, v6: bool) -> (String, String) {
    let sep = if v6 { '.' } else { ':' };
    match ep.rsplit_once(sep) {
        Some((a, p)) => (a.to_string(), p.to_string()),
        None => (ep.to_string(), String::new()),
    }
}

fn parse_ip(addr: &str) -> Option<IpAddr> {
    addr.split('%').next()?.parse().ok()
}

fn show_endpoint(addr: &str, port: &str, v6: bool) -> String {
    if addr == "*" {
        return if port == "*" || port.is_empty() { "*".into() } else { format!("*:{port}") };
    }
    if v6 { format!("[{addr}]:{port}") } else { format!("{addr}:{port}") }
}

#[derive(Debug, PartialEq)]
pub enum Line {
    Proc { name: String, pid: u32, rx: u64, tx: u64 },
    Conn { proto: String, local: String, remote: String, state: String, rx: u64, tx: u64 },
}

/// Parse one CSV line of `nettop -x -n -J state,bytes_in,bytes_out`.
pub fn parse_line(line: &str) -> Option<Line> {
    let line = line.trim_end();
    let line = line.strip_suffix(',').unwrap_or(line);
    if line.is_empty() || line.starts_with(',') {
        return None;
    }
    let mut it = line.rsplitn(4, ',');
    let tx: u64 = it.next()?.trim().parse().unwrap_or(0);
    let rx: u64 = it.next()?.trim().parse().unwrap_or(0);
    let state = it.next()?.trim().to_string();
    let head = it.next()?;
    // Flows: `tcp4 a<->b`, `udp6 …`, `quic6 …` (any protocol nettop knows).
    if let Some((proto, rest)) = head.split_once(' ')
        && let Some((l, r)) = rest.split_once("<->")
        && (proto.ends_with('4') || proto.ends_with('6'))
    {
        return Some(Line::Conn { proto: proto.to_string(), local: l.to_string(), remote: r.to_string(), state, rx, tx });
    }
    let (name, pid) = head.rsplit_once('.')?;
    Some(Line::Proc { name: name.to_string(), pid: pid.parse().ok()?, rx, tx })
}

/// Group key / display name of the application that owns an executable:
/// the outermost `.app` bundle, or the executable itself.
pub fn app_of(path: &str) -> (String, String) {
    if let Some(i) = path.find(".app/") {
        let bundle = &path[..i + 4];
        let name = bundle.rsplit('/').next().unwrap_or(bundle).trim_end_matches(".app");
        return (bundle.to_string(), name.to_string());
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    (path.to_string(), name.to_string())
}

#[cfg(target_os = "macos")]
pub fn pid_path(pid: u32) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let n = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    String::from_utf8(buf).ok()
}

#[derive(Clone)]
struct ProcInfo {
    key: String,
    app: String,
    path: Option<String>,
}

#[cfg(target_os = "macos")]
pub async fn sample() -> Result<Vec<Line>, String> {
    let out = tokio::process::Command::new("/usr/bin/nettop")
        .args(["-L", "1", "-n", "-x", "-J", "state,bytes_in,bytes_out"])
        .output()
        .await
        .map_err(|e| format!("Cannot run nettop: {e}"))?;
    if !out.status.success() {
        return Err(format!("nettop failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).lines().filter_map(parse_line).collect())
}

#[tauri::command]
pub async fn net_monitor(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    interval_ms: u64,
    on_event: Channel<NetMonEvent>,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&jobs, job_id, interval_ms, &on_event);
        return Err("Per-app traffic monitoring is available on macOS only for now.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let stop = jobs.start(job_id);
        let r = run(&stop, interval_ms.clamp(500, 10_000), &on_event).await;
        jobs.finish(job_id);
        r
    }
}

#[cfg(target_os = "macos")]
async fn run(stop: &std::sync::atomic::AtomicBool, interval_ms: u64, on: &Channel<NetMonEvent>) -> Result<(), String> {
    let _ = on.send(NetMonEvent::Start { source: "nettop".into() });
    let mut acc = Accountant::new(pid_path);
    let mut last = std::time::Instant::now();
    let mut ticker = tokio::time::interval(Duration::from_millis(interval_ms));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut errors = 0;

    while !stop.load(Ordering::Relaxed) {
        ticker.tick().await;
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let lines = match sample().await {
            Ok(l) => {
                errors = 0;
                l
            }
            Err(e) => {
                errors += 1;
                if errors >= 3 {
                    return Err(e);
                }
                let _ = on.send(NetMonEvent::Error { message: e });
                continue;
            }
        };
        let now = std::time::Instant::now();
        let dt_ms = now.duration_since(last).as_millis() as u64;
        last = now;
        let first = acc.first;
        let apps = acc.feed(lines);
        if !first {
            let t = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
            if on.send(NetMonEvent::Tick { t, dt_ms, apps }).is_err() {
                break;
            }
        }
    }
    Ok(())
}

/// Turns successive nettop samples into per-app byte deltas.
///
/// Byte counters are kept per flow: nettop's per-process line is the sum of the
/// flows open right now and drops when one closes, so it cannot be diffed.
/// On the first sample the flow counters are only a baseline.
///
/// Unconnected sockets (`udp6 *.5353<->*.*`) are a special case: a process can have
/// several with the same tuple, nettop lists them in no fixed order and some drop in
/// and out of the list. Their counters are matched by value instead (each socket to
/// the largest earlier counter not above its own), and kept for a while when missing.
pub struct Accountant {
    path_of: fn(u32) -> Option<String>,
    procs: HashMap<u32, ProcInfo>,
    /// Connected flows: id -> (rx, tx).
    prev_conn: HashMap<FlowKey, (u64, u64)>,
    /// Unconnected sockets: tuple -> [(rx, tx, sample number when last seen)].
    prev_wild: HashMap<FlowKey, Vec<(u64, u64, u64)>>,
    samples: u64,
    pub first: bool,
}

/// pid, protocol, local, remote.
type FlowKey = (u32, String, String, String);

/// Samples an unconnected socket's counters are remembered after it leaves the list.
const WILD_TTL: u64 = 300;

struct Flow {
    key: FlowKey,
    app: String,
    state: String,
    rx: u64,
    tx: u64,
}

impl Accountant {
    pub fn new(path_of: fn(u32) -> Option<String>) -> Self {
        Self { path_of, procs: HashMap::new(), prev_conn: HashMap::new(), prev_wild: HashMap::new(), samples: 0, first: true }
    }

    pub fn feed(&mut self, lines: Vec<Line>) -> Vec<AppSample> {
        self.samples += 1;
        let n = self.samples;
        let mut apps: HashMap<String, AppSample> = HashMap::new();
        let mut seen_pids = std::collections::HashSet::new();
        let mut flows: Vec<Flow> = Vec::new();
        // Process whose flows follow, and its application key.
        let mut cur: Option<(u32, String)> = None;

        for line in lines {
            match line {
                Line::Proc { name, pid, .. } => {
                    seen_pids.insert(pid);
                    let path_of = self.path_of;
                    let info = self.procs.entry(pid).or_insert_with(|| {
                        let path = path_of(pid);
                        let (key, app) = match &path {
                            Some(p) => app_of(p),
                            None => (format!("proc:{name}"), name.clone()),
                        };
                        ProcInfo { key: key.clone(), app, path: path.map(|_| key) }
                    });
                    let a = apps.entry(info.key.clone()).or_insert_with(|| AppSample {
                        key: info.key.clone(),
                        name: info.app.clone(),
                        path: info.path.clone(),
                        ..Default::default()
                    });
                    if !a.pids.contains(&pid) {
                        a.pids.push(pid);
                    }
                    if !a.procs.contains(&name) {
                        a.procs.push(name);
                    }
                    cur = Some((pid, info.key.clone()));
                }
                Line::Conn { proto, local, remote, state, rx, tx } => {
                    let Some((pid, app)) = &cur else { continue };
                    flows.push(Flow { key: (*pid, proto, local, remote), app: app.clone(), state, rx, tx });
                }
            }
        }

        // Deltas of every flow, in the order of `flows`.
        let mut deltas = vec![(0u64, 0u64); flows.len()];
        let mut next_conn = HashMap::new();
        let mut wild: HashMap<FlowKey, Vec<usize>> = HashMap::new();
        for (i, f) in flows.iter().enumerate() {
            if f.key.3.starts_with('*') {
                wild.entry(f.key.clone()).or_default().push(i);
                continue;
            }
            deltas[i] = match self.prev_conn.get(&f.key) {
                Some(&(prx, ptx)) => (f.rx.saturating_sub(prx), f.tx.saturating_sub(ptx)),
                None if self.first => (0, 0),
                // A connected flow that opened since the last sample: all of it is new.
                None => (f.rx, f.tx),
            };
            next_conn.insert(f.key.clone(), (f.rx, f.tx));
        }
        self.prev_conn = next_conn;

        let mut next_wild: HashMap<FlowKey, Vec<(u64, u64, u64)>> = HashMap::new();
        for (key, mut idx) in wild {
            idx.sort_by_key(|&i| std::cmp::Reverse(flows[i].rx + flows[i].tx));
            let mut prev = self.prev_wild.remove(&key).unwrap_or_default();
            let mut kept = Vec::new();
            for i in idx {
                let f = &flows[i];
                let best = prev
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| p.0 <= f.rx && p.1 <= f.tx)
                    .max_by_key(|(_, p)| p.0 + p.1)
                    .map(|(j, _)| j);
                if let Some(j) = best {
                    let p = prev.swap_remove(j);
                    deltas[i] = (f.rx - p.0, f.tx - p.1);
                }
                kept.push((f.rx, f.tx, n));
            }
            kept.extend(prev.into_iter().filter(|p| p.2 + WILD_TTL > n));
            next_wild.insert(key, kept);
        }
        // Sockets missing from this sample stay remembered while their process lives.
        for (key, v) in self.prev_wild.drain() {
            if seen_pids.contains(&key.0) {
                let v: Vec<_> = v.into_iter().filter(|p| p.2 + WILD_TTL > n).collect();
                if !v.is_empty() {
                    next_wild.insert(key, v);
                }
            }
        }
        self.prev_wild = next_wild;

        for (f, d) in flows.into_iter().zip(deltas) {
            let Some(a) = apps.get_mut(&f.app) else { continue };
            let (proto, local, remote) = (f.key.1, f.key.2, f.key.3);
            let v6 = proto.ends_with('6');
            let (la, lp) = split_endpoint(&local, v6);
            let (ra, rp) = split_endpoint(&remote, v6);
            let class = classify(parse_ip(&ra), parse_ip(&la));
            let s = slot(a, class);
            s[0] += d.0;
            s[1] += d.1;
            if f.state == "Listen" || (f.rx == 0 && f.tx == 0 && ra == "*") {
                continue;
            }
            a.conns.push(ConnView {
                proto,
                local: show_endpoint(&la, &lp, v6),
                remote: show_endpoint(&ra, &rp, v6),
                state: f.state,
                class: class.name(),
                rx: f.rx,
                tx: f.tx,
                d_rx: d.0,
                d_tx: d.1,
            });
        }

        self.procs.retain(|pid, _| seen_pids.contains(pid));
        self.first = false;
        apps.into_values()
            .filter(|a| !a.conns.is_empty() || a.inet != [0, 0] || a.lan != [0, 0] || a.lo != [0, 0])
            .collect()
    }
}

fn slot(a: &mut AppSample, c: Class) -> &mut [u64; 2] {
    match c {
        Class::Inet => &mut a.inet,
        Class::Lan => &mut a.lan,
        Class::Lo => &mut a.lo,
    }
}

// ---------- code signing ----------

/// Who signed an executable / app bundle, as reported by `codesign -dv`.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Signing {
    /// "apple" | "appstore" | "devid" | "development" | "unknown" | "adhoc" | "unsigned" | "invalid"
    pub kind: String,
    /// Publisher name for display: "Vivaldi Technologies AS", "Apple", "Mac App Store".
    pub publisher: String,
    /// Certificate chain, leaf first.
    pub authority: Vec<String>,
    pub team_id: Option<String>,
    pub identifier: Option<String>,
    /// A notarization ticket is stapled to the bundle.
    pub notarized: bool,
    pub hardened_runtime: bool,
    pub timestamp: Option<String>,
    pub error: Option<String>,
}

/// Parse `codesign -dv --verbose=2` output (it prints to stderr).
pub fn parse_codesign(out: &str, ok: bool) -> Signing {
    let mut s = Signing::default();
    let mut adhoc = false;
    for line in out.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let v = v.trim();
        match k {
            "Authority" => s.authority.push(v.to_string()),
            "TeamIdentifier" if v != "not set" => s.team_id = Some(v.to_string()),
            "Identifier" => s.identifier = Some(v.to_string()),
            "Notarization Ticket" => s.notarized = v == "stapled",
            "Timestamp" | "Signed Time" => s.timestamp = Some(v.to_string()),
            "Signature" if v == "adhoc" => adhoc = true,
            "CodeDirectory v" => {
                s.hardened_runtime = v.contains("runtime");
                adhoc |= v.contains("(adhoc");
            }
            _ => {}
        }
    }
    let leaf = s.authority.first().cloned().unwrap_or_default();
    let (kind, publisher) = if !ok {
        if out.contains("not signed at all") {
            ("unsigned", "Unsigned".to_string())
        } else {
            s.error = Some(out.trim().lines().last().unwrap_or("").to_string());
            ("invalid", "Cannot verify".to_string())
        }
    } else if let Some(name) = leaf.strip_prefix("Developer ID Application: ") {
        ("devid", strip_team(name))
    } else if leaf == "Apple Mac OS Application Signing" {
        ("appstore", "Mac App Store".to_string())
    } else if leaf.contains("Software Signing") || leaf == "Apple Code Signing Certification Authority" {
        ("apple", "Apple".to_string())
    } else if let Some(name) = leaf.strip_prefix("Apple Development: ").or_else(|| leaf.strip_prefix("Mac Developer: ")) {
        ("development", strip_team(name))
    } else if leaf == "(unavailable)" {
        // Signed, but codesign cannot read the certificate (revoked / legacy chain).
        ("unknown", s.team_id.as_ref().map(|t| format!("Team {t}")).unwrap_or_else(|| "Unknown publisher".into()))
    } else if adhoc || leaf.is_empty() {
        ("adhoc", "Ad-hoc (no identity)".to_string())
    } else {
        ("devid", leaf.clone())
    };
    s.kind = kind.into();
    s.publisher = publisher;
    s
}

/// "Vivaldi Technologies AS (4XF3XNRN6Y)" -> "Vivaldi Technologies AS".
fn strip_team(name: &str) -> String {
    match name.rsplit_once(" (") {
        Some((n, t)) if t.ends_with(')') => n.to_string(),
        _ => name.to_string(),
    }
}

#[derive(Default)]
pub struct SigningCache(tokio::sync::Mutex<HashMap<String, Signing>>);

/// Signing info for several apps (bundle or executable paths), cached per path.
#[tauri::command]
pub async fn app_signing(cache: tauri::State<'_, SigningCache>, paths: Vec<String>) -> Result<HashMap<String, Signing>, String> {
    let mut out = HashMap::new();
    let mut todo = Vec::new();
    {
        let c = cache.0.lock().await;
        for p in paths {
            match c.get(&p) {
                Some(s) => {
                    out.insert(p, s.clone());
                }
                None if p.starts_with('/') => todo.push(p),
                None => {}
            }
        }
    }
    let found = futures_util::future::join_all(todo.into_iter().map(|p| async move {
        let r = tokio::process::Command::new("/usr/bin/codesign")
            .args(["-dv", "--verbose=2", &p])
            .output()
            .await;
        let s = match r {
            Ok(o) => parse_codesign(&String::from_utf8_lossy(&o.stderr), o.status.success()),
            Err(e) => Signing { kind: "invalid".into(), publisher: "Cannot verify".into(), error: Some(e.to_string()), ..Default::default() },
        };
        (p, s)
    }))
    .await;
    let mut c = cache.0.lock().await;
    for (p, s) in found {
        c.insert(p.clone(), s.clone());
        out.insert(p, s);
    }
    Ok(out)
}

/// Reverse DNS names of remote addresses, asked from the system's DNS server.
/// Addresses without a name are left out.
#[tauri::command]
pub async fn reverse_names(ips: Vec<String>) -> Result<HashMap<String, String>, String> {
    let r = hickory_resolver::TokioAsyncResolver::tokio_from_system_conf().map_err(|e| e.to_string())?;
    let ask = ips.into_iter().filter_map(|s| Some((parse_ip(&s)?, s))).map(|(ip, s)| {
        let r = r.clone();
        async move {
            let l = tokio::time::timeout(Duration::from_secs(4), r.reverse_lookup(ip)).await.ok()?.ok()?;
            let name = l.iter().next()?.to_string();
            Some((s, name.trim_end_matches('.').to_string()))
        }
    });
    Ok(futures_util::future::join_all(ask).await.into_iter().flatten().collect())
}

/// Country / ISP / ASN of many remote addresses at once (shared geo cache).
#[tauri::command]
pub async fn geo_batch(cache: tauri::State<'_, crate::geo::GeoCache>, ips: Vec<String>) -> Result<HashMap<String, crate::geo::Geo>, String> {
    let list: Vec<IpAddr> = ips.iter().filter_map(|s| parse_ip(s.trim_start_matches('[').trim_end_matches(']'))).collect();
    Ok(cache.lookup(&list).await.into_iter().map(|(ip, g)| (ip.to_string(), g)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lines() {
        assert_eq!(
            parse_line("Claude Helper.3424,,1727869,4480828,"),
            Some(Line::Proc { name: "Claude Helper".into(), pid: 3424, rx: 1727869, tx: 4480828 })
        );
        assert_eq!(
            parse_line("tcp4 192.168.85.145:57932<->17.57.144.118:5223,Established,2638345,1976781,"),
            Some(Line::Conn {
                proto: "tcp4".into(),
                local: "192.168.85.145:57932".into(),
                remote: "17.57.144.118:5223".into(),
                state: "Established".into(),
                rx: 2638345,
                tx: 1976781
            })
        );
        assert!(matches!(parse_line("tcp4 *:22<->*:*,Listen,,,"), Some(Line::Conn { rx: 0, .. })));
        assert_eq!(parse_line(",state,bytes_in,bytes_out,"), None);
        assert!(matches!(
            parse_line("quic6 2600:1700::983e.60841<->2001:4860:4860::8844.443,,1200,800,"),
            Some(Line::Conn { rx: 1200, tx: 800, .. })
        ));
    }

    #[test]
    fn endpoints_and_classes() {
        assert_eq!(split_endpoint("2600:1700::983e.64778", true), ("2600:1700::983e".into(), "64778".into()));
        assert_eq!(split_endpoint("fe80::1%en0.5353", true).0, "fe80::1%en0");
        assert_eq!(split_endpoint("10.0.0.1:53", false), ("10.0.0.1".into(), "53".into()));
        let c = |s: &str| classify(parse_ip(s), None);
        assert_eq!(c("17.57.144.118"), Class::Inet);
        assert_eq!(c("192.168.1.1"), Class::Lan);
        assert_eq!(c("224.0.0.251"), Class::Lan);
        assert_eq!(c("127.0.0.1"), Class::Lo);
        assert_eq!(c("fe80::1%en0"), Class::Lan);
        assert_eq!(c("2620:149:a21:f000::201"), Class::Inet);
        assert_eq!(c("::1"), Class::Lo);
        assert_eq!(classify(None, parse_ip("127.0.0.1")), Class::Lo);
    }

    #[test]
    fn accounts_per_flow() {
        let snap = |a: u64, b: u64, extra: bool| {
            let mut s = format!(
                "curl.10,,{a},5,\ntcp4 127.0.0.1:5000<->127.0.0.1:80,Established,{a},5,\nVivaldi Helper.20,,{b},0,\ntcp4 10.0.0.2:5001<->1.1.1.1:443,Established,{b},0,\n"
            );
            if extra {
                s += "quic6 2001:db8::2.5002<->2606:4700::1.443,,700,300,\n";
            }
            s.lines().filter_map(parse_line).collect::<Vec<_>>()
        };
        let mut acc = Accountant::new(|pid| Some(if pid == 10 { "/usr/bin/curl".into() } else { "/Applications/Vivaldi.app/Contents/MacOS/x".into() }));
        assert!(acc.feed(snap(100, 1000, false)).iter().all(|a| a.inet == [0, 0] && a.lo == [0, 0]));
        let out = acc.feed(snap(400, 1500, true));
        let get = |k: &str| out.iter().find(|a| a.key == k).unwrap();
        assert_eq!(get("/usr/bin/curl").lo, [300, 0]);
        assert_eq!(get("/usr/bin/curl").inet, [0, 0]);
        assert_eq!(get("/Applications/Vivaldi.app").inet, [500 + 700, 300]);
    }

    #[test]
    fn unconnected_flicker_is_not_recounted() {
        let snap = |socks: &[u64]| {
            let mut s = String::from("Ferdium Helper.3,,0,0,\n");
            for v in socks {
                s += &format!("udp6 *.5353<->*.*,,{v},0,\n");
            }
            s.lines().filter_map(parse_line).collect::<Vec<_>>()
        };
        let lan = |out: Vec<AppSample>| out.first().map(|a| a.lan).unwrap_or_default();
        let mut acc = Accountant::new(|_| None);
        assert_eq!(lan(acc.feed(snap(&[3117, 4000000, 3117]))), [0, 0]);
        assert_eq!(lan(acc.feed(snap(&[3117, 3117]))), [0, 0]);
        assert_eq!(lan(acc.feed(snap(&[4000100, 3117, 3117]))), [100, 0]);
        assert_eq!(lan(acc.feed(snap(&[3117, 3200, 4000100]))), [83, 0]);
    }

    #[test]
    #[ignore]
    fn live_names() {
        let ask = ["1.1.1.1", "2606:4700:4700::1111", "192.0.2.1", "nonsense"].map(String::from).to_vec();
        let got = tokio::runtime::Runtime::new().unwrap().block_on(reverse_names(ask)).unwrap();
        println!("{got:?}");
        assert_eq!(got.get("1.1.1.1").map(String::as_str), Some("one.one.one.one"));
        assert!(!got.contains_key("192.0.2.1"));
    }

    #[test]
    #[cfg(target_os = "macos")]
    #[ignore]
    fn live() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let mut acc = Accountant::new(pid_path);
        acc.feed(rt.block_on(sample()).unwrap());
        std::thread::sleep(Duration::from_secs(3));
        let mut out = acc.feed(rt.block_on(sample()).unwrap());
        out.sort_by_key(|a| std::cmp::Reverse(a.inet[0] + a.lan[0] + a.lo[0]));
        for a in out.iter().take(12) {
            println!("{:30} inet {:?} lan {:?} lo {:?} pids {:?}", a.name, a.inet, a.lan, a.lo, a.pids);
            for c in a.conns.iter().filter(|c| c.d_rx + c.d_tx > 0) {
                println!("    {} {} -> {} {} +{}/+{}", c.proto, c.local, c.remote, c.class, c.d_rx, c.d_tx);
            }
        }
    }

    #[test]
    fn signing() {
        let v = parse_codesign(
            "Identifier=com.vivaldi.Vivaldi\nCodeDirectory v=20500 size=767 flags=0x12a00(kill,restrict,library-validation,runtime) hashes=13+7\nAuthority=Developer ID Application: Vivaldi Technologies AS (4XF3XNRN6Y)\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nNotarization Ticket=stapled\nTeamIdentifier=4XF3XNRN6Y\n",
            true,
        );
        assert_eq!((v.kind.as_str(), v.publisher.as_str(), v.notarized, v.hardened_runtime), ("devid", "Vivaldi Technologies AS", true, true));
        assert_eq!(v.team_id.as_deref(), Some("4XF3XNRN6Y"));
        assert_eq!(parse_codesign("Authority=macOS Software Signing\nTeamIdentifier=not set\n", true).kind, "apple");
        assert_eq!(parse_codesign("Authority=Apple Mac OS Application Signing\n", true).kind, "appstore");
        assert_eq!(parse_codesign("Signature=adhoc\n", true).kind, "adhoc");
        let u = parse_codesign("Authority=(unavailable)\nTeamIdentifier=57HJ3KH2XC\n", true);
        assert_eq!((u.kind.as_str(), u.publisher.as_str()), ("unknown", "Team 57HJ3KH2XC"));
        assert_eq!(parse_codesign("/x: code object is not signed at all\n", false).kind, "unsigned");
    }

    #[test]
    fn apps() {
        assert_eq!(
            app_of("/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper"),
            ("/Applications/Claude.app".into(), "Claude".into())
        );
        assert_eq!(app_of("/usr/libexec/rapportd"), ("/usr/libexec/rapportd".into(), "rapportd".into()));
    }
}
