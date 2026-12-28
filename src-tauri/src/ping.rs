//! ICMP echo ping (unprivileged; on Windows through the system ICMP API) and TCP-connect ping.

use crate::{resolve_host_via, Family, Jobs};
use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use std::net::IpAddr;
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
#[cfg(not(windows))]
use surge_ping::{Client, Config, IcmpPacket, PingIdentifier, PingSequence, ICMP};
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingOpts {
    host: String,
    #[serde(default)]
    family: Family,
    /// DNS server to ask for the host's address; empty = the system's.
    #[serde(default)]
    dns: String,
    /// 0 = infinite.
    count: u32,
    interval_ms: u64,
    timeout_ms: u64,
    size: usize,
    /// "icmp" or "tcp".
    mode: String,
    port: u16,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PingEvent {
    Start { ip: String, mode: String },
    Reply { seq: u32, ip: String, bytes: usize, ttl: Option<u8>, rtt_ms: f64 },
    Timeout { seq: u32 },
    Error { seq: u32, message: String },
    Done,
}

#[tauri::command]
pub async fn ping(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: PingOpts,
    on_event: Channel<PingEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let result = run(&opts, &on_event, &cancel).await;
    jobs.finish(job_id);
    let _ = on_event.send(PingEvent::Done);
    result
}

async fn sleep_or_cancel(d: Duration, cancel: &std::sync::atomic::AtomicBool) {
    let end = Instant::now() + d;
    while Instant::now() < end && !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(50).min(end - Instant::now())).await;
    }
}

async fn run(
    opts: &PingOpts,
    tx: &Channel<PingEvent>,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<(), String> {
    let ip = resolve_host_via(&opts.host, opts.family, &opts.dns).await?;
    let tcp = opts.mode == "tcp";
    let _ = tx.send(PingEvent::Start {
        ip: ip.to_string(),
        mode: opts.mode.clone(),
    });
    let interval = Duration::from_millis(opts.interval_ms.max(100));
    let timeout = Duration::from_millis(opts.timeout_ms.max(100));

    #[cfg(not(windows))]
    let client = if tcp {
        None
    } else {
        let kind = if ip.is_ipv4() { ICMP::V4 } else { ICMP::V6 };
        Some(Client::new(&Config::builder().kind(kind).build()).map_err(|e| {
            format!("Cannot open ICMP socket ({e}). Try TCP mode or run with admin rights.")
        })?)
    };
    #[cfg(not(windows))]
    let mut pinger = match &client {
        Some(c) => {
            let mut p = c.pinger(ip, PingIdentifier(std::process::id() as u16)).await;
            p.timeout(timeout);
            Some(p)
        }
        None => None,
    };
    let payload = vec![0u8; opts.size.min(65_000)];

    let mut seq: u32 = 0;
    while !cancel.load(Ordering::Relaxed) && (opts.count == 0 || seq < opts.count) {
        let started = Instant::now();
        let ev = if !tcp {
            #[cfg(windows)]
            match crate::winicmp::ping(ip, payload.clone(), timeout).await {
                Ok(Some(e)) => match e.ok() {
                    Ok(()) => PingEvent::Reply {
                        seq,
                        ip: e.from.to_string(),
                        bytes: payload.len() + 8, // with the ICMP header
                        ttl: e.ttl,
                        rtt_ms: e.rtt_ms,
                    },
                    Err(why) => PingEvent::Error { seq, message: format!("{}: {why}", e.from) },
                },
                Ok(None) => PingEvent::Timeout { seq },
                Err(e) => PingEvent::Error { seq, message: e.to_string() },
            }
            #[cfg(not(windows))]
            match pinger.as_mut().expect("ICMP mode").ping(PingSequence(seq as u16), &payload).await {
                Ok((packet, rtt)) => {
                    let (bytes, ttl, from) = match packet {
                        IcmpPacket::V4(p) => (p.get_size(), p.get_ttl(), IpAddr::V4(p.get_source())),
                        IcmpPacket::V6(p) => (p.get_size(), Some(p.get_max_hop_limit()), IpAddr::V6(p.get_source())),
                    };
                    PingEvent::Reply {
                        seq,
                        ip: from.to_string(),
                        bytes,
                        ttl,
                        rtt_ms: rtt.as_secs_f64() * 1000.0,
                    }
                }
                Err(surge_ping::SurgeError::Timeout { .. }) => PingEvent::Timeout { seq },
                Err(e) => PingEvent::Error { seq, message: e.to_string() },
            }
        } else {
            let addr = SocketAddr::new(ip, opts.port);
            let t0 = Instant::now();
            match tokio::time::timeout(timeout, tokio::net::TcpStream::connect(addr)).await {
                Ok(Ok(_stream)) => PingEvent::Reply {
                    seq,
                    ip: addr.to_string(),
                    bytes: 0,
                    ttl: None,
                    rtt_ms: t0.elapsed().as_secs_f64() * 1000.0,
                },
                Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                    // A RST still proves the host is reachable; report RTT but flag it.
                    PingEvent::Error {
                        seq,
                        message: format!(
                            "port {} closed (RST in {:.1} ms)",
                            opts.port,
                            t0.elapsed().as_secs_f64() * 1000.0
                        ),
                    }
                }
                Ok(Err(e)) => PingEvent::Error { seq, message: e.to_string() },
                Err(_) => PingEvent::Timeout { seq },
            }
        };
        let _ = tx.send(ev);
        seq += 1;
        if opts.count != 0 && seq >= opts.count {
            break;
        }
        sleep_or_cancel(interval.saturating_sub(started.elapsed()), cancel).await;
    }
    Ok(())
}
