//! Traceroute / MTR with per-hop reverse DNS and geolocation, built on trippy-core
//! (iPhone/iPad: on our own ICMP engine, `icmptrace`, since trippy does not build for iOS;
//! Windows in ICMP mode: on the system ICMP API, `winicmp`, which needs no administrator rights).
//!
//! trippy's `Tracer` has no stop method, so each round runs as its own
//! one-round tracer and the statistics are accumulated here. That makes
//! cancellation immediate between rounds and keeps the interval under our control.

use crate::geo::{Geo, GeoCache};
use crate::{resolve_host_via, Family, Jobs};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
#[cfg(not(target_os = "ios"))]
use trippy_core::{Builder, PrivilegeMode, ProbeStatus, Protocol};

/// iOS has one kind of socket for this: the unprivileged ICMP one.
#[cfg(target_os = "ios")]
#[derive(Clone, Copy, PartialEq)]
enum PrivilegeMode {
    Unprivileged,
    Privileged,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceOpts {
    host: String,
    #[serde(default)]
    family: Family,
    /// DNS server to ask for the host's address; empty = the system's.
    #[serde(default)]
    dns: String,
    max_hops: u8,
    /// Number of rounds; 0 = run until stopped.
    count: u32,
    interval_ms: u64,
    timeout_ms: u64,
    /// "icmp", "udp" or "tcp"
    protocol: String,
    port: Option<u16>,
    geo: bool,
    rdns: bool,
}

#[derive(Default)]
struct HopStat {
    addrs: Vec<(IpAddr, usize)>,
    sent: u32,
    recv: u32,
    last: Option<f64>,
    best: Option<f64>,
    worst: Option<f64>,
    sum: f64,
    sumsq: f64,
}

impl HopStat {
    fn add(&mut self, ms: f64) {
        self.recv += 1;
        self.last = Some(ms);
        self.best = Some(self.best.map_or(ms, |b| b.min(ms)));
        self.worst = Some(self.worst.map_or(ms, |w| w.max(ms)));
        self.sum += ms;
        self.sumsq += ms * ms;
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HopView {
    ttl: u8,
    ip: Option<String>,
    host: Option<String>,
    /// Other addresses seen at this TTL (ECMP / load balancing).
    alt: Vec<String>,
    loss: f64,
    sent: u32,
    recv: u32,
    last: Option<f64>,
    avg: Option<f64>,
    best: Option<f64>,
    worst: Option<f64>,
    stdev: Option<f64>,
    geo: Option<Geo>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum TraceEvent {
    Start { target: String, ip: String, privileged: bool },
    Update { round: u32, reached: bool, hops: Vec<HopView> },
    Error { message: String },
    Done,
}

#[tauri::command]
pub async fn trace(
    app: AppHandle,
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: TraceOpts,
    on_event: Channel<TraceEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let res = run(app, &opts, &on_event, &cancel).await;
    jobs.finish(job_id);
    if let Err(e) = &res {
        let _ = on_event.send(TraceEvent::Error { message: e.clone() });
    }
    let _ = on_event.send(TraceEvent::Done);
    res
}

/// One completed round: per TTL, `None` = sent but no reply.
type RoundResult = Vec<(u8, Option<(IpAddr, f64)>)>;

#[cfg(target_os = "ios")]
fn run_round(target: IpAddr, opts: &TraceOpts, _mode: PrivilegeMode, trace_id: u16) -> Result<(RoundResult, bool), String> {
    let timeout = Duration::from_millis(opts.timeout_ms.clamp(200, 10_000));
    crate::icmptrace::round(target, opts.max_hops, trace_id, timeout).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "ios"))]
fn run_round(
    target: IpAddr,
    opts: &TraceOpts,
    mode: PrivilegeMode,
    trace_id: u16,
) -> Result<(RoundResult, bool), String> {
    #[cfg(windows)]
    if mode == PrivilegeMode::Unprivileged {
        let timeout = Duration::from_millis(opts.timeout_ms.clamp(200, 10_000));
        return crate::winicmp::round(target, opts.max_hops, timeout).map_err(|e| e.to_string());
    }
    let protocol = match opts.protocol.as_str() {
        "udp" => Protocol::Udp,
        "tcp" => Protocol::Tcp,
        _ => Protocol::Icmp,
    };
    let mut b = Builder::new(target)
        .privilege_mode(mode)
        .protocol(protocol)
        .trace_identifier(trace_id)
        .max_ttl(opts.max_hops.clamp(1, 64))
        .max_rounds(Some(1))
        .min_round_duration(Duration::from_millis(100))
        .max_round_duration(Duration::from_millis(opts.timeout_ms.clamp(200, 10_000)))
        .grace_duration(Duration::from_millis(200));
    if protocol == Protocol::Tcp {
        b = b.port_direction(trippy_core::PortDirection::new_fixed_dest(opts.port.unwrap_or(80)));
    }
    let tracer = b.build().map_err(|e| e.to_string())?;
    let out: Arc<Mutex<(RoundResult, bool)>> = Arc::default();
    let out2 = out.clone();
    tracer
        .run_with(move |round| {
            let largest = round.largest_ttl.0;
            let mut res = Vec::new();
            for p in round.probes {
                match p {
                    ProbeStatus::Complete(c) if c.ttl.0 <= largest => {
                        let rtt = c
                            .received
                            .duration_since(c.sent)
                            .unwrap_or_default()
                            .as_secs_f64()
                            * 1000.0;
                        res.push((c.ttl.0, Some((c.host, rtt))));
                    }
                    ProbeStatus::Awaited(a) if a.ttl.0 <= largest => res.push((a.ttl.0, None)),
                    _ => {}
                }
            }
            let reached = round.reason == trippy_core::CompletionReason::TargetFound;
            *out2.lock().unwrap() = (res, reached);
        })
        .map_err(|e| e.to_string())?;
    let r = out.lock().unwrap().clone();
    Ok(r)
}

async fn run(
    app: AppHandle,
    opts: &TraceOpts,
    tx: &Channel<TraceEvent>,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    let target = resolve_host_via(&opts.host, opts.family, &opts.dns).await?;

    // Prefer unprivileged sockets (no sudo on macOS/Linux, no administrator on Windows); fall back to raw.
    let icmp = !matches!(opts.protocol.as_str(), "udp" | "tcp");
    let mut modes = vec![];
    if if cfg!(windows) { icmp } else { opts.protocol != "tcp" } {
        modes.push(PrivilegeMode::Unprivileged);
    }
    // ICMP on Windows never needs raw sockets: its own error says more than a failed fallback.
    if cfg!(not(target_os = "ios")) && !(cfg!(windows) && icmp) {
        modes.push(PrivilegeMode::Privileged);
    }

    let opts_arc = Arc::new(clone_opts(opts));
    let mut mode_idx = 0;
    let mut hops: Vec<HopStat> = (0..64).map(|_| HopStat::default()).collect();
    let mut max_ttl_seen: u8 = 0;
    let mut target_ttl: Option<u8> = None;
    let names: Arc<Mutex<HashMap<IpAddr, Option<String>>>> = Arc::default();
    let geo_requested: Arc<Mutex<HashSet<IpAddr>>> = Arc::default();
    let rdns = if opts.rdns {
        hickory_resolver::TokioAsyncResolver::tokio_from_system_conf().ok()
    } else {
        None
    };
    let mut started = false;
    let mut round: u32 = 0;
    let mut trace_id: u16 = (std::process::id() as u16).wrapping_mul(31) | 1;

    while !cancel.load(Ordering::Relaxed) && (opts.count == 0 || round < opts.count) {
        let t0 = Instant::now();
        let o = opts_arc.clone();
        let mode = modes[mode_idx];
        trace_id = trace_id.wrapping_add(1).max(1);
        let tid = trace_id;
        let res = tokio::task::spawn_blocking(move || run_round(target, &o, mode, tid))
            .await
            .map_err(|e| e.to_string())?;
        let (probes, _reached) = match res {
            Ok(r) => r,
            Err(_) if !started && mode_idx + 1 < modes.len() => {
                mode_idx += 1;
                continue;
            }
            Err(e) => {
                return Err(if !started && (cfg!(target_os = "ios") || (cfg!(windows) && icmp)) {
                    format!("Traceroute could not start: {e}")
                } else if !started {
                    format!("UDP and TCP traceroute need administrator rights. Choose the ICMP protocol: it works without them. ({e})")
                } else {
                    e
                })
            }
        };
        if !started {
            started = true;
            let _ = tx.send(TraceEvent::Start {
                target: opts.host.clone(),
                ip: target.to_string(),
                privileged: modes[mode_idx] == PrivilegeMode::Privileged,
            });
        }
        round += 1;

        // Accumulate.
        let mut new_ips = Vec::new();
        for (ttl, reply) in &probes {
            let h = &mut hops[(*ttl as usize).saturating_sub(1)];
            h.sent += 1;
            if let Some((ip, ms)) = reply {
                h.add(*ms);
                match h.addrs.iter_mut().find(|(a, _)| a == ip) {
                    Some(e) => e.1 += 1,
                    None => {
                        h.addrs.push((*ip, 1));
                        new_ips.push(*ip);
                    }
                }
                if *ip == target {
                    target_ttl = Some(target_ttl.map_or(*ttl, |t| t.min(*ttl)));
                }
            }
            max_ttl_seen = max_ttl_seen.max(*ttl);
        }

        // Background enrichment: reverse DNS and geolocation.
        if let Some(r) = &rdns {
            for ip in &new_ips {
                let mut n = names.lock().unwrap();
                if n.contains_key(ip) {
                    continue;
                }
                n.insert(*ip, None);
                let (r, names, ip) = (r.clone(), names.clone(), *ip);
                tokio::spawn(async move {
                    if let Ok(l) = r.reverse_lookup(ip).await {
                        if let Some(name) = l.iter().next() {
                            let s = name.to_string();
                            names.lock().unwrap().insert(ip, Some(s.trim_end_matches('.').to_string()));
                        }
                    }
                });
            }
        }
        if opts.geo {
            let todo: Vec<IpAddr> = {
                let mut g = geo_requested.lock().unwrap();
                new_ips.iter().filter(|ip| g.insert(**ip)).copied().collect()
            };
            if !todo.is_empty() {
                let app = app.clone();
                tokio::spawn(async move {
                    app.state::<GeoCache>().lookup(&todo).await;
                });
            }
        }

        // Snapshot to the UI.
        let last = target_ttl.unwrap_or(max_ttl_seen).max(1);
        let view = snapshot(&hops, last, opts.geo, &app, &names).await;
        let _ = tx.send(TraceEvent::Update {
            round,
            reached: target_ttl.is_some(),
            hops: view,
        });

        if opts.count != 0 && round >= opts.count {
            break;
        }
        let wait = Duration::from_millis(opts.interval_ms.max(200)).saturating_sub(t0.elapsed());
        let end = Instant::now() + wait;
        while Instant::now() < end && !cancel.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    // Short traces can finish before geolocation arrives: wait briefly, then
    // send one final snapshot that includes it.
    if started && opts.geo {
        let pending: Vec<IpAddr> = geo_requested.lock().unwrap().iter().copied().collect();
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            let cache = app.state::<GeoCache>();
            let mut done = true;
            for ip in &pending {
                if cache.cached(ip).await.is_none() {
                    done = false;
                    break;
                }
            }
            if done || Instant::now() > deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let last = target_ttl.unwrap_or(max_ttl_seen).max(1);
        let view = snapshot(&hops, last, opts.geo, &app, &names).await;
        let _ = tx.send(TraceEvent::Update { round, reached: target_ttl.is_some(), hops: view });
    }
    Ok(())
}

async fn snapshot(
    hops: &[HopStat],
    last: u8,
    with_geo: bool,
    app: &AppHandle,
    names: &Mutex<HashMap<IpAddr, Option<String>>>,
) -> Vec<HopView> {
    let geo_cache = app.state::<GeoCache>();
    let mut view = Vec::new();
    for ttl in 1..=last {
        let h = &hops[ttl as usize - 1];
        let mut addrs = h.addrs.clone();
        addrs.sort_by(|a, b| b.1.cmp(&a.1));
        let main = addrs.first().map(|a| a.0);
        let avg = (h.recv > 0).then(|| h.sum / h.recv as f64);
        let stdev = avg.map(|a| ((h.sumsq / h.recv as f64) - a * a).max(0.0).sqrt());
        let geo = match (with_geo, main) {
            (true, Some(ip)) => geo_cache.cached(&ip).await,
            _ => None,
        };
        let host = main.and_then(|ip| names.lock().unwrap().get(&ip).cloned().flatten());
        view.push(HopView {
            ttl,
            ip: main.map(|i| i.to_string()),
            host,
            alt: addrs.iter().skip(1).map(|a| a.0.to_string()).collect(),
            loss: if h.sent > 0 {
                100.0 * (h.sent - h.recv.min(h.sent)) as f64 / h.sent as f64
            } else {
                0.0
            },
            sent: h.sent,
            recv: h.recv,
            last: h.last,
            avg,
            best: h.best,
            worst: h.worst,
            stdev,
            geo,
        });
    }
    view
}

fn clone_opts(o: &TraceOpts) -> TraceOpts {
    TraceOpts {
        host: o.host.clone(),
        family: o.family,
        dns: o.dns.clone(),
        max_hops: o.max_hops,
        count: o.count,
        interval_ms: o.interval_ms,
        timeout_ms: o.timeout_ms,
        protocol: o.protocol.clone(),
        port: o.port,
        geo: o.geo,
        rdns: o.rdns,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unprivileged_icmp_round() {
        let opts = TraceOpts {
            host: "1.1.1.1".into(),
            family: Family::Any,
            dns: String::new(),
            max_hops: 30,
            count: 1,
            interval_ms: 1000,
            timeout_ms: 2000,
            protocol: "icmp".into(),
            port: None,
            geo: false,
            rdns: false,
        };
        let (probes, reached) =
            run_round("1.1.1.1".parse().unwrap(), &opts, PrivilegeMode::Unprivileged, 4242)
                .expect("round");
        for p in &probes {
            println!("{p:?}");
        }
        println!("reached={reached}");
        assert!(probes.iter().any(|p| p.1.is_some()));
    }
}
