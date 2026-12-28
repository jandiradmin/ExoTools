//! LED Ping: send traffic to one host in an on/off pattern so the activity LED of the
//! switch port it is plugged into blinks that pattern (find a cable / port on a switch).
//!
//! "On" steps send packets at a steady rate (the LED looks lit or flickers fast),
//! "off" steps send nothing (the LED goes dark). The UI turns presets, a blink count
//! or Morse text into the list of step durations.

use crate::{resolve_host_via, Family, Jobs};
use serde::{Deserialize, Serialize};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
#[cfg(not(windows))]
use surge_ping::{Client, Config, PingIdentifier, PingSequence, ICMP};
use tauri::ipc::Channel;
use tokio::time::sleep_until;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedOpts {
    host: String,
    #[serde(default)]
    family: Family,
    /// DNS server to ask for the host's address; empty = the system's.
    #[serde(default)]
    dns: String,
    /// Step durations in ms, alternating on, off, on, off… (starts with on).
    steps: Vec<u32>,
    /// Packets per second while a step is "on".
    rate: u32,
    size: usize,
    /// "icmp" (echo, counts replies) or "udp" (one-way, to the discard port).
    mode: String,
    #[serde(default)]
    port: u16,
    /// Loop the pattern until stopped.
    repeat: bool,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LedEvent {
    Start { ip: String, mode: String },
    /// The LED should now be on (traffic) or off (silence); `step` indexes `steps`.
    Led { on: bool, step: usize, cycle: u32 },
    /// Totals so far; `received` is null in UDP mode (no replies to count).
    Stats { sent: u64, received: Option<u64> },
    Done,
}

#[tauri::command]
pub async fn led_ping(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: LedOpts,
    on_event: Channel<LedEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let result = run(&opts, &on_event, &cancel).await;
    jobs.finish(job_id);
    let _ = on_event.send(LedEvent::Led { on: false, step: 0, cycle: 0 });
    let _ = on_event.send(LedEvent::Done);
    result
}

enum Sender {
    #[cfg(not(windows))]
    Icmp { client: Client, ident: PingIdentifier },
    #[cfg(windows)]
    Icmp,
    Udp { sock: tokio::net::UdpSocket, to: SocketAddr },
}

async fn run(opts: &LedOpts, tx: &Channel<LedEvent>, cancel: &AtomicBool) -> Result<(), String> {
    let steps: Vec<u32> = opts.steps.iter().map(|&s| s.clamp(20, 60_000)).collect();
    if steps.is_empty() {
        return Err("The pattern is empty.".into());
    }
    let ip = resolve_host_via(&opts.host, opts.family, &opts.dns).await?;
    let udp = opts.mode == "udp";
    let rate = opts.rate.clamp(2, 500);
    let period = Duration::from_micros(1_000_000 / rate as u64);
    let payload: Arc<Vec<u8>> = Arc::new(vec![0x55; opts.size.min(1472)]);

    let sender = if udp {
        let bind: SocketAddr = if ip.is_ipv4() {
            (Ipv4Addr::UNSPECIFIED, 0).into()
        } else {
            (Ipv6Addr::UNSPECIFIED, 0).into()
        };
        let sock = tokio::net::UdpSocket::bind(bind).await.map_err(|e| format!("Cannot open UDP socket: {e}"))?;
        let port = if opts.port == 0 { 9 } else { opts.port };
        Sender::Udp { sock, to: SocketAddr::new(ip, port) }
    } else {
        #[cfg(windows)]
        {
            Sender::Icmp
        }
        #[cfg(not(windows))]
        {
            let kind = if ip.is_ipv4() { ICMP::V4 } else { ICMP::V6 };
            let client = Client::new(&Config::builder().kind(kind).build())
                .map_err(|e| format!("Cannot open ICMP socket ({e}). Switch Mode to UDP."))?;
            Sender::Icmp { client, ident: PingIdentifier((std::process::id() as u16) ^ 0x4c44) }
        }
    };
    let _ = tx.send(LedEvent::Start { ip: ip.to_string(), mode: opts.mode.clone() });

    let sent = Arc::new(AtomicU64::new(0));
    let received = Arc::new(AtomicU64::new(0));
    #[cfg(not(windows))]
    let mut seq: u16 = 0;
    let mut last_stats = Instant::now();
    let report = |tx: &Channel<LedEvent>| {
        let _ = tx.send(LedEvent::Stats {
            sent: sent.load(Ordering::Relaxed),
            received: if udp { None } else { Some(received.load(Ordering::Relaxed)) },
        });
    };

    let mut cycle: u32 = 0;
    'outer: loop {
        for (i, &dur) in steps.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                break 'outer;
            }
            let on = i % 2 == 0;
            let _ = tx.send(LedEvent::Led { on, step: i, cycle });
            let start = tokio::time::Instant::now();
            let end = start + Duration::from_millis(dur as u64);
            if !on {
                wait_until(end, cancel).await;
                continue;
            }
            let mut k: u32 = 0;
            loop {
                let at = start + period * k;
                if at >= end || cancel.load(Ordering::Relaxed) {
                    break;
                }
                sleep_until(at).await;
                k += 1;
                match &sender {
                    Sender::Udp { sock, to } => {
                        if sock.send_to(&payload, to).await.is_ok() {
                            sent.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                    #[cfg(windows)]
                    Sender::Icmp => {
                        let (payload, received) = (payload.to_vec(), received.clone());
                        sent.fetch_add(1, Ordering::Relaxed);
                        tokio::spawn(async move {
                            if matches!(crate::winicmp::ping(ip, payload, Duration::from_millis(1000)).await, Ok(Some(e)) if e.ok().is_ok()) {
                                received.fetch_add(1, Ordering::Relaxed);
                            }
                        });
                    }
                    #[cfg(not(windows))]
                    Sender::Icmp { client, ident } => {
                        let (client, ident, payload, received) =
                            (client.clone(), *ident, payload.clone(), received.clone());
                        let s = seq;
                        seq = seq.wrapping_add(1);
                        sent.fetch_add(1, Ordering::Relaxed);
                        tokio::spawn(async move {
                            let mut p = client.pinger(ip, ident).await;
                            p.timeout(Duration::from_millis(1000));
                            if p.ping(PingSequence(s), &payload).await.is_ok() {
                                received.fetch_add(1, Ordering::Relaxed);
                            }
                        });
                    }
                }
                if last_stats.elapsed() >= Duration::from_millis(250) {
                    last_stats = Instant::now();
                    report(tx);
                }
            }
            wait_until(end, cancel).await;
        }
        cycle += 1;
        report(tx);
        if !opts.repeat {
            break;
        }
    }
    // Let the last replies arrive before the final count.
    if !udp {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    report(tx);
    Ok(())
}

/// Sleep until `end`, waking now and then to notice Stop.
async fn wait_until(end: tokio::time::Instant, cancel: &AtomicBool) {
    while tokio::time::Instant::now() < end && !cancel.load(Ordering::Relaxed) {
        sleep_until(end.min(tokio::time::Instant::now() + Duration::from_millis(50))).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    async fn go(mode: &str) -> (Vec<String>, Duration) {
        let log = Arc::new(Mutex::new(Vec::<String>::new()));
        let l = log.clone();
        let ch: Channel<LedEvent> = Channel::new(move |b| {
            if let tauri::ipc::InvokeResponseBody::Json(s) = b {
                l.lock().unwrap().push(s);
            }
            Ok(())
        });
        let opts = LedOpts {
            host: std::env::var("LED_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            family: Family::default(),
            dns: String::new(),
            steps: vec![300, 200, 300, 200],
            rate: 50,
            size: 500,
            mode: mode.into(),
            port: 0,
            repeat: false,
        };
        let t = Instant::now();
        run(&opts, &ch, &AtomicBool::new(false)).await.unwrap();
        let out = log.lock().unwrap().clone();
        (out, t.elapsed())
    }

    #[tokio::test]
    async fn pattern_icmp_and_udp() {
        for mode in ["icmp", "udp"] {
            let (ev, took) = go(mode).await;
            let last = ev.iter().rev().find(|e| e.contains("\"stats\"")).unwrap();
            println!("{mode}: {} events in {took:?}, last {last}", ev.len());
            assert!(ev.iter().filter(|e| e.contains("\"on\":true")).count() == 2);
            assert!(took >= Duration::from_millis(1000));
            let v: serde_json::Value = serde_json::from_str(last).unwrap();
            let sent = v["sent"].as_u64().unwrap();
            assert!((25..=35).contains(&sent), "sent {sent}");
            if mode == "icmp" {
                assert!(v["received"].as_u64().unwrap() >= sent - 2);
            }
        }
    }
}
