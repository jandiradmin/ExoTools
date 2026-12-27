//! Internet check: walks from this device outwards (network, router, internet, DNS, web pages, IPv6)
//! and reports plain facts. What they mean is decided in src/lib/netcheck.ts.

use crate::Jobs;
use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const PINGS: u16 = 20;
const GAP: Duration = Duration::from_millis(100);
const WAIT: Duration = Duration::from_millis(1500);
/// Answers "204 No Content" over plain HTTP: anything else comes from a sign-in page in between.
const PLAIN: &str = "http://cp.cloudflare.com/generate_204";
const PLAIN2: &str = "http://captive.apple.com/hotspot-detect.html";
const SECURE: [&str; 2] = ["https://www.cloudflare.com/cdn-cgi/trace", "https://www.google.com/generate_204"];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    ip: String,
    sent: u16,
    got: u16,
    /// Median of the answers.
    ms: Option<f64>,
    error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CheckEvent {
    /// `iface`: the name people know (Wi-Fi), `dev`: the system's (en0, utun4).
    Link { iface: Option<String>, dev: String, media: String, ip: Option<String>, gateway: Option<String> },
    Router { probe: Option<Probe> },
    Internet { probes: Vec<Probe>, tcp: bool },
    /// `direct`: 1.1.1.1 answers by itself; asked only when the system's DNS failed.
    Dns { ok: bool, ms: f64, error: Option<String>, direct: Option<bool> },
    /// `open`: the plain page came as it should; None = no answer. `date`: the server's clock.
    Web { open: Option<bool>, secure: bool, error: Option<String>, date: Option<String> },
    Ipv6 { have: bool, works: bool },
    Done,
}

#[tauri::command]
pub async fn net_check(jobs: tauri::State<'_, Jobs>, job_id: u32, on_event: Channel<CheckEvent>) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    tokio::select! {
        _ = run(|e| { let _ = on_event.send(e); }) => {}
        _ = cancelled(&cancel) => {}
    }
    jobs.finish(job_id);
    let _ = on_event.send(CheckEvent::Done);
    Ok(())
}

async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn run(emit: impl Fn(CheckEvent)) {
    let link = tauri::async_runtime::spawn_blocking(link).await.unwrap_or_default();
    emit(CheckEvent::Link {
        iface: link.iface.clone(),
        dev: link.dev.clone(),
        media: link.media.clone(),
        ip: link.ip.map(|i| i.to_string()),
        gateway: link.gateway.map(|i| i.to_string()),
    });

    let router = async {
        let probe = match link.gateway {
            Some(g) => Some(probe(g).await),
            None => None,
        };
        emit(CheckEvent::Router { probe });
    };
    let internet = async {
        let (one, two) = (Ipv4Addr::new(1, 1, 1, 1), Ipv4Addr::new(8, 8, 8, 8));
        // Networks that block ping still let ordinary connections through.
        let (a, b, c, d) = tokio::join!(probe(one.into()), probe(two.into()), connects(one.into()), connects(two.into()));
        emit(CheckEvent::Internet { probes: vec![a, b], tcp: c || d });
    };
    tokio::join!(router, internet);

    emit(dns().await);
    emit(web().await);
    let works = link.v6 && {
        let (a, b): (Ipv6Addr, Ipv6Addr) = ("2606:4700:4700::1111".parse().unwrap(), "2001:4860:4860::8888".parse().unwrap());
        let (a, b) = tokio::join!(connects(a.into()), connects(b.into()));
        a || b
    };
    emit(CheckEvent::Ipv6 { have: link.v6, works });
}

#[derive(Default)]
struct Link {
    iface: Option<String>,
    dev: String,
    media: String,
    ip: Option<Ipv4Addr>,
    gateway: Option<IpAddr>,
    v6: bool,
}

/// The interface the traffic goes through.
fn link() -> Link {
    let all = netdev::get_interfaces();
    let usable = |i: &&netdev::Interface| i.is_up() && !i.is_loopback() && !i.ipv4.is_empty();
    let Some(i) = all
        .iter()
        .find(|i| i.default && !(i.ipv4.is_empty() && i.ipv6.is_empty()))
        // An address from a router is better than one the system made up itself (169.254…).
        .or_else(|| all.iter().filter(usable).min_by_key(|i| (i.ipv4[0].addr().is_link_local(), i.index)))
    else {
        return Link::default();
    };
    Link {
        iface: Some(i.friendly_name.clone().unwrap_or_else(|| i.name.clone())),
        dev: i.name.clone(),
        media: i.if_type.name(),
        ip: i.ipv4.first().map(|n| n.addr()),
        gateway: i.gateway.as_ref().and_then(|g| g.ipv4.first()).filter(|g| !g.is_unspecified()).map(|g| IpAddr::V4(*g)),
        v6: i.ipv6.iter().any(|n| n.addr().segments()[0] & 0xe000 == 0x2000),
    }
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    v.sort_by(f64::total_cmp);
    (!v.is_empty()).then(|| v[v.len() / 2])
}

/// Twenty pings, a tenth of a second apart, without waiting for the answers in between.
async fn probe(ip: IpAddr) -> Probe {
    let mut out = Probe { ip: ip.to_string(), sent: PINGS, got: 0, ms: None, error: None };
    let answers = match pings(ip).await {
        Ok(a) => a,
        Err(e) => {
            out.error = Some(e);
            return out;
        }
    };
    let times: Vec<f64> = answers.iter().filter_map(|a| a.as_ref().ok().copied().flatten()).collect();
    out.got = times.len() as u16;
    if times.is_empty() {
        out.error = answers.into_iter().find_map(Result::err);
    }
    out.ms = median(times);
    out
}

/// One entry per ping: its time, None when nothing came back, or why it could not be sent.
type Answers = Vec<Result<Option<f64>, String>>;

#[cfg(not(windows))]
async fn pings(ip: IpAddr) -> Result<Answers, String> {
    use surge_ping::{Client, Config, PingIdentifier, PingSequence, SurgeError, ICMP};
    let kind = if ip.is_ipv4() { ICMP::V4 } else { ICMP::V6 };
    let client = Client::new(&Config::builder().kind(kind).build()).map_err(|e| e.to_string())?;
    let id = PingIdentifier(std::process::id() as u16);
    let pings = (0..PINGS).map(|n| {
        let client = client.clone();
        async move {
            tokio::time::sleep(GAP * n as u32).await;
            let mut p = client.pinger(ip, id).await;
            p.timeout(WAIT);
            match p.ping(PingSequence(n), &[0u8; 32]).await {
                Ok((_, t)) => Ok(Some(t.as_secs_f64() * 1000.0)),
                Err(SurgeError::Timeout { .. }) => Ok(None),
                Err(e) => Err(e.to_string()),
            }
        }
    });
    Ok(futures_util::future::join_all(pings).await)
}

#[cfg(windows)]
async fn pings(ip: IpAddr) -> Result<Answers, String> {
    let pings = (0..PINGS).map(|n| async move {
        tokio::time::sleep(GAP * n as u32).await;
        match crate::winicmp::ping(ip, vec![0u8; 32], WAIT).await {
            Ok(Some(e)) => e.ok().map(|()| Some(e.rtt_ms)),
            Ok(None) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    });
    Ok(futures_util::future::join_all(pings).await)
}

async fn connects(ip: IpAddr) -> bool {
    let to = tokio::net::TcpStream::connect(SocketAddr::new(ip, 443));
    matches!(tokio::time::timeout(Duration::from_secs(3), to).await, Ok(Ok(_)))
}

/// The system's own lookup, as browsers use it. Three names: one of them may well be out of order.
async fn dns() -> CheckEvent {
    let look = |name: &'static str| async move {
        let t = Instant::now();
        match tokio::time::timeout(Duration::from_secs(6), tokio::net::lookup_host((name, 443))).await {
            Ok(Ok(mut a)) => match a.next() {
                Some(_) => Ok(t.elapsed().as_secs_f64() * 1000.0),
                None => Err("no address".to_string()),
            },
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => Err("no answer".to_string()),
        }
    };
    let (a, b, c) = tokio::join!(look("www.cloudflare.com"), look("www.apple.com"), look("www.wikipedia.org"));
    let all = [a, b, c];
    let error = all.iter().find_map(|r| r.as_ref().err().cloned());
    if let Some(ms) = median(all.into_iter().flatten().collect()) {
        return CheckEvent::Dns { ok: true, ms, error: None, direct: None };
    }
    let direct = tokio::time::timeout(Duration::from_secs(5), crate::dns::answers("cloudflare", "www.cloudflare.com")).await;
    CheckEvent::Dns { ok: false, ms: 0.0, error, direct: Some(direct.unwrap_or(false)) }
}

async fn web() -> CheckEvent {
    let http = crate::http_builder()
        .user_agent(concat!("ExoIPtools/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .build()
        .expect("client");
    let plain = async {
        match http.get(PLAIN).send().await {
            Ok(r) if r.status() == 204 => Some(true),
            // Before blaming a sign-in page, ask a second one.
            first => match http.get(PLAIN2).send().await {
                Ok(r) => Some(r.status() == 200 && r.text().await.is_ok_and(|t| t.contains("Success"))),
                Err(_) => first.ok().map(|_| false),
            },
        }
    };
    let secure = async {
        let mut error = None;
        for url in SECURE {
            match http.get(url).send().await {
                Ok(r) => return (true, None, r.headers().get("date").and_then(|d| d.to_str().ok()).map(String::from)),
                Err(e) => error = Some(why(&e)),
            }
        }
        (false, error, None)
    };
    let (open, (secure, error, date)) = tokio::join!(plain, secure);
    CheckEvent::Web { open, secure, error, date }
}

/// The innermost reason: reqwest's own text only says that the request failed.
fn why(e: &dyn std::error::Error) -> String {
    let mut e = e;
    while let Some(s) = e.source() {
        e = s;
    }
    e.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn medians() {
        assert_eq!(median(vec![]), None);
        assert_eq!(median(vec![9.0, 1.0, 5.0]), Some(5.0));
    }

    /// The real network of this computer: cargo test live_check -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live_check() {
        let t = Instant::now();
        run(|e| println!("{:5.1} s  {e:?}", t.elapsed().as_secs_f64())).await;
    }

    /// Addresses nobody has: the check must end by itself and quickly.
    #[tokio::test]
    #[ignore]
    async fn live_silence() {
        let t = Instant::now();
        let p = probe("192.0.2.1".parse().unwrap()).await;
        assert_eq!(p.got, 0);
        assert!(!connects("192.0.2.1".parse().unwrap()).await);
        assert!(t.elapsed() < Duration::from_secs(8), "{:?}", t.elapsed());
    }
}
