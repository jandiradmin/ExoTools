//! Speed test against Cloudflare's public speed endpoints (speed.cloudflare.com).
//! Latency/jitter from small requests, then multi-stream download and upload.

use crate::Jobs;
use futures_util::StreamExt;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const BASE: &str = "https://speed.cloudflare.com";
const STREAMS: usize = 4;
const PHASE_TIME: Duration = Duration::from_secs(10);
const WARMUP: Duration = Duration::from_secs(1);
const PING_COUNT: usize = 20;
const LATENCY_TIME: Duration = Duration::from_secs(6);

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SpeedEvent {
    Server { colo: String, client_ip: String, isp: String },
    Latency { sample_ms: f64 },
    /// `idle_ms`: the middle sample, to compare with the one under load.
    LatencyDone { ping_ms: f64, jitter_ms: f64, idle_ms: f64 },
    /// `lag_ms`: ping while the line is full.
    Progress { phase: String, mbps: f64, bytes: u64, elapsed: f64, lag_ms: Option<f64> },
    PhaseDone { phase: String, mbps: f64, lag_ms: Option<f64> },
    Error { message: String },
    Done,
}

fn client() -> reqwest::Client {
    crate::http_builder()
        .user_agent(concat!("ExoIPtools/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("client")
}

#[tauri::command]
pub async fn speedtest(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    on_event: Channel<SpeedEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let res = run(&on_event, &cancel).await;
    jobs.finish(job_id);
    if let Err(e) = &res {
        let _ = on_event.send(SpeedEvent::Error { message: e.clone() });
    }
    let _ = on_event.send(SpeedEvent::Done);
    res
}

async fn run(tx: &Channel<SpeedEvent>, cancel: &Arc<AtomicBool>) -> Result<(), String> {
    let http = client();

    // The warm-up request also tells who we are: Cloudflare puts the server, our address and our
    // network number into the response headers (the old /meta endpoint answers 403 now).
    let warm = http
        .get(format!("{BASE}/__down?bytes=0"))
        .send()
        .await
        .map_err(|e| format!("Speed test server unreachable: {e}"))?;
    let h = |k: &str| warm.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (colo, client_ip, asn) = (h("colo"), h("cf-meta-ip"), h("asn"));
    let isp = as_name(&asn).await;
    let _ = tx.send(SpeedEvent::Server { colo, client_ip, isp });
    let _ = warm.bytes().await;

    // Latency: sequential zero-byte downloads on a warm connection.
    let mut samples = Vec::new();
    let started = Instant::now();
    for _ in 0..PING_COUNT {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        // The server sometimes stalls for seconds: what is measured by then is enough.
        if samples.len() >= 5 && started.elapsed() > LATENCY_TIME {
            break;
        }
        let t = Instant::now();
        let r = http
            .get(format!("{BASE}/__down?bytes=0"))
            .send()
            .await
            .map_err(|e| format!("Speed test server unreachable: {e}"))?;
        let _ = r.bytes().await;
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        samples.push(ms);
        let _ = tx.send(SpeedEvent::Latency { sample_ms: ms });
    }
    let min = samples.iter().cloned().fold(f64::MAX, f64::min);
    let _ = tx.send(SpeedEvent::LatencyDone { ping_ms: min, jitter_ms: jitter(&samples), idle_ms: median(&samples).unwrap_or(min) });

    for phase in ["download", "upload"] {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let (mbps, lag_ms) = transfer(phase, &http, tx, cancel).await?;
        let _ = tx.send(SpeedEvent::PhaseDone { phase: phase.into(), mbps, lag_ms });
    }
    Ok(())
}

/// Typical change between neighbouring samples. The median, not the mean: one stalled answer
/// from the server would otherwise turn a few milliseconds into hundreds.
fn jitter(samples: &[f64]) -> f64 {
    let d: Vec<f64> = samples.windows(2).map(|w| (w[1] - w[0]).abs()).collect();
    median(&d).unwrap_or(0.0)
}

fn median(v: &[f64]) -> Option<f64> {
    let mut d = v.to_vec();
    d.sort_by(f64::total_cmp);
    let m = d.len() / 2;
    match d.len() {
        0 => None,
        n if n % 2 == 1 => Some(d[m]),
        _ => Some((d[m - 1] + d[m]) / 2.0),
    }
}

/// Ping while the line is full. It has its own connection: inside the busy one a small request
/// would only wait for its turn there, which says nothing about calls and games of other programs.
#[derive(Default)]
struct Lag {
    samples: Vec<f64>,
    waiting: Option<Instant>,
}

impl Lag {
    /// The answer still on its way counts once it is late: on a choked line it may never come in time.
    fn ms(&self) -> Option<f64> {
        let mut v = self.samples.clone();
        let late = self.waiting.map(|t| t.elapsed().as_secs_f64() * 1000.0);
        if let Some(l) = late.filter(|l| median(&v).map_or(*l > 1000.0, |m| *l > m)) {
            v.push(l);
        }
        median(&v)
    }
}

async fn watch_lag(http: reqwest::Client, lag: Arc<Mutex<Lag>>, start: Instant) {
    let ask = || async {
        let r = http.get(format!("{BASE}/__down?bytes=0")).send().await?;
        r.bytes().await
    };
    // The line needs a moment to fill up; by then the first second is over.
    tokio::time::sleep(WARMUP.saturating_sub(start.elapsed())).await;
    loop {
        let t = Instant::now();
        lag.lock().unwrap().waiting = Some(t);
        let ok = ask().await.is_ok();
        {
            let mut l = lag.lock().unwrap();
            l.waiting = None;
            if ok {
                l.samples.push(t.elapsed().as_secs_f64() * 1000.0);
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

/// Provider name for a network number, from Team Cymru's DNS service (only the number is sent).
/// "AS7018" if the name cannot be found.
async fn as_name(asn: &str) -> String {
    if asn.is_empty() || !asn.chars().all(|c| c.is_ascii_digit()) {
        return String::new();
    }
    let name = format!("AS{asn}.asn.cymru.com");
    match tokio::time::timeout(Duration::from_secs(3), crate::dns::txt(&name)).await {
        Ok(Some(txt)) => parse_as_name(&txt).map_or(format!("AS{asn}"), |n| format!("{n} (AS{asn})")),
        _ => format!("AS{asn}"),
    }
}

/// "7018 | US | arin | 1996-07-30 | ATT-INTERNET4 - AT&T Enterprises, LLC, US" → "AT&T Enterprises, LLC"
fn parse_as_name(txt: &str) -> Option<String> {
    let name = txt.trim_matches('"').split('|').nth(4)?.trim();
    let name = name.split_once(" - ").map_or(name, |(_, n)| n);
    let name = match name.rsplit_once(", ") {
        Some((n, cc)) if cc.len() == 2 => n,
        _ => name,
    };
    (!name.is_empty()).then(|| name.to_string())
}

async fn transfer(
    phase: &str,
    http: &reqwest::Client,
    tx: &Channel<SpeedEvent>,
    cancel: &Arc<AtomicBool>,
) -> Result<(f64, Option<f64>), String> {
    // Connected before the load starts, so that only the ping itself is measured.
    let quiet = client();
    if let Ok(r) = quiet.get(format!("{BASE}/__down?bytes=0")).send().await {
        let _ = r.bytes().await;
    }
    let lag = Arc::new(Mutex::new(Lag::default()));
    let counter = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let start = Instant::now();
    let upload = phase == "upload";

    let mut workers = vec![tokio::spawn(watch_lag(quiet, lag.clone(), start))];
    for _ in 0..STREAMS {
        let http = http.clone();
        let counter = counter.clone();
        let stop = stop.clone();
        workers.push(tokio::spawn(async move {
            let mut down_size: u64 = 25_000_000;
            while !stop.load(Ordering::Relaxed) {
                if upload {
                    // Stream the body in 64 KiB chunks so progress is counted as it is sent.
                    let chunk = bytes_chunk();
                    let c2 = counter.clone();
                    let s2 = stop.clone();
                    let total_chunks = 25 * 16; // 25 MiB per request
                    let body = futures_util::stream::iter(0..total_chunks)
                        .take_while(move |_| {
                            let go = !s2.load(Ordering::Relaxed);
                            async move { go }
                        })
                        .map(move |_| {
                            c2.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                            Ok::<_, std::io::Error>(chunk.clone())
                        });
                    let r = http
                        .post(format!("{BASE}/__up"))
                        .header("content-type", "application/octet-stream")
                        .body(reqwest::Body::wrap_stream(body))
                        .send()
                        .await;
                    if r.is_err() && !stop.load(Ordering::Relaxed) {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                } else {
                    // Cloudflare refuses (403) anything above 25 MB per request and rate-limits (429)
                    // heavy users: start with 25 MB and step down to 1 MB requests when refused.
                    let r = http
                        .get(format!("{BASE}/__down?bytes={down_size}"))
                        .send()
                        .await
                        .and_then(|r| r.error_for_status());
                    let Ok(r) = r else {
                        down_size = (down_size / 5).max(1_000_000);
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    };
                    let mut s = r.bytes_stream();
                    while let Some(Ok(b)) = s.next().await {
                        counter.fetch_add(b.len() as u64, Ordering::Relaxed);
                        if stop.load(Ordering::Relaxed) {
                            break;
                        }
                    }
                }
            }
        }));
    }

    // Ignore the first second (TCP slow start) when computing the final result.
    let mut base: Option<(u64, Instant)> = None;
    let mut last_mbps = 0.0;
    while start.elapsed() < PHASE_TIME && !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let bytes = counter.load(Ordering::Relaxed);
        if base.is_none() && start.elapsed() >= WARMUP {
            base = Some((bytes, Instant::now()));
        }
        let mbps = match base {
            Some((b0, t0)) if t0.elapsed().as_secs_f64() > 0.2 => {
                (bytes - b0) as f64 * 8.0 / t0.elapsed().as_secs_f64() / 1e6
            }
            _ => bytes as f64 * 8.0 / start.elapsed().as_secs_f64() / 1e6,
        };
        last_mbps = mbps;
        let _ = tx.send(SpeedEvent::Progress {
            phase: phase.into(),
            mbps,
            bytes,
            elapsed: start.elapsed().as_secs_f64(),
            lag_ms: lag.lock().unwrap().ms(),
        });
    }
    let lag_ms = lag.lock().unwrap().ms();
    stop.store(true, Ordering::Relaxed);
    for w in workers {
        w.abort();
    }
    if counter.load(Ordering::Relaxed) == 0 {
        return Err(format!("{phase} failed: no data transferred"));
    }
    Ok((last_mbps, lag_ms))
}

fn bytes_chunk() -> bytes::Bytes {
    bytes::Bytes::from(vec![0u8; 64 * 1024])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jitter_ignores_a_stall() {
        assert_eq!(jitter(&[30.0]), 0.0);
        assert_eq!(jitter(&[30.0, 34.0, 31.0, 22000.0, 33.0, 30.0, 35.0, 33.0]), 4.0);
    }

    #[test]
    fn lag_under_load() {
        let mut l = Lag::default();
        assert_eq!(l.ms(), None);
        l.samples = vec![40.0, 60.0, 50.0];
        assert_eq!(l.ms(), Some(50.0));
        // Just asked: not late yet.
        l.waiting = Some(Instant::now());
        assert_eq!(l.ms(), Some(50.0));
        // Nothing came back at all: the wait itself is the answer.
        let l = Lag { samples: vec![], waiting: Some(Instant::now() - Duration::from_secs(4)) };
        assert!(l.ms().unwrap() >= 4000.0);
    }

    #[test]
    fn as_names() {
        let p = |s| parse_as_name(s).unwrap();
        assert_eq!(p("7018 | US | arin | 1996-07-30 | ATT-INTERNET4 - AT&T Enterprises, LLC, US"), "AT&T Enterprises, LLC");
        assert_eq!(p("13335 | US | arin | 2010-07-14 | CLOUDFLARENET, US"), "CLOUDFLARENET");
        assert!(parse_as_name("nonsense").is_none());
    }

    /// A whole run (about 25 s, hundreds of megabytes): cargo test live_speed -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_speed() {
        let tx = Channel::new(|b| {
            if let tauri::ipc::InvokeResponseBody::Json(j) = b {
                if !j.contains("\"progress\"") && !j.contains("\"latency\"") && !j.contains("\"server\"") {
                    println!("{j}");
                }
            }
            Ok(())
        });
        run(&tx, &Arc::new(AtomicBool::new(false))).await.unwrap();
    }

    /// Needs internet.
    #[tokio::test]
    async fn server_headers() {
        let r = client().get(format!("{BASE}/__down?bytes=0")).send().await.unwrap();
        for k in ["colo", "cf-meta-ip", "asn"] {
            assert!(r.headers().contains_key(k), "{k}");
        }
        let n = as_name("13335").await;
        println!("{n}");
        assert!(n.ends_with("(AS13335)"));
    }
}
