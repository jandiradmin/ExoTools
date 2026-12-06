//! Speed test against Cloudflare's public speed endpoints (speed.cloudflare.com).
//! Latency/jitter from small requests, then multi-stream download and upload.

use crate::Jobs;
use futures_util::StreamExt;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const BASE: &str = "https://speed.cloudflare.com";
const STREAMS: usize = 4;
const PHASE_TIME: Duration = Duration::from_secs(10);
const PING_COUNT: usize = 20;

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SpeedEvent {
    Server { colo: String, city: String, client_ip: String, isp: String },
    Latency { sample_ms: f64 },
    LatencyDone { ping_ms: f64, jitter_ms: f64 },
    Progress { phase: String, mbps: f64, bytes: u64, elapsed: f64 },
    PhaseDone { phase: String, mbps: f64 },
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

    // Server / client metadata.
    if let Ok(r) = http.get(format!("{BASE}/meta")).send().await {
        if let Ok(v) = r.json::<serde_json::Value>().await {
            let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let colo = v
                .get("colo")
                .map(|c| match c {
                    serde_json::Value::String(s) => s.clone(),
                    serde_json::Value::Object(o) => {
                        o.get("iata").and_then(|x| x.as_str()).unwrap_or("").to_string()
                    }
                    _ => String::new(),
                })
                .unwrap_or_default();
            let _ = tx.send(SpeedEvent::Server {
                colo,
                city: s("city"),
                client_ip: s("clientIp"),
                isp: s("asOrganization"),
            });
        }
    }

    // Latency: sequential zero-byte downloads on a warm connection.
    let mut samples = Vec::new();
    let _ = http.get(format!("{BASE}/__down?bytes=0")).send().await; // warm up
    for _ in 0..PING_COUNT {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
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
    let jitter = if samples.len() > 1 {
        samples.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (samples.len() - 1) as f64
    } else {
        0.0
    };
    let _ = tx.send(SpeedEvent::LatencyDone { ping_ms: min, jitter_ms: jitter });

    for phase in ["download", "upload"] {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let mbps = transfer(phase, &http, tx, cancel).await?;
        let _ = tx.send(SpeedEvent::PhaseDone { phase: phase.into(), mbps });
    }
    Ok(())
}

async fn transfer(
    phase: &str,
    http: &reqwest::Client,
    tx: &Channel<SpeedEvent>,
    cancel: &Arc<AtomicBool>,
) -> Result<f64, String> {
    let counter = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let start = Instant::now();
    let upload = phase == "upload";

    let mut workers = Vec::new();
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
    let warmup = Duration::from_millis(1000);
    let mut base: Option<(u64, Instant)> = None;
    let mut last_mbps = 0.0;
    while start.elapsed() < PHASE_TIME && !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let bytes = counter.load(Ordering::Relaxed);
        if base.is_none() && start.elapsed() >= warmup {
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
        });
    }
    stop.store(true, Ordering::Relaxed);
    for w in workers {
        w.abort();
    }
    if counter.load(Ordering::Relaxed) == 0 {
        return Err(format!("{phase} failed: no data transferred"));
    }
    Ok(last_mbps)
}

fn bytes_chunk() -> bytes::Bytes {
    bytes::Bytes::from(vec![0u8; 64 * 1024])
}
