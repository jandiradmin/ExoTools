//! MikroTik RouterOS API (TCP 8728) for LED Ping: find which port a device is on
//! (ARP → bridge host table) and make that port's LED blink, either with
//! `/interface/ethernet/blink` (no disconnect) or by disabling/enabling the port in a
//! pattern (the link LED goes off/on; the device loses its link meanwhile).

use crate::ledping::LedEvent;
use crate::Jobs;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout, Instant};

const IO_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MtLogin {
    router: String,
    user: String,
    password: String,
    #[serde(default)]
    port: u16,
}

type Row = HashMap<String, String>;

struct Api {
    s: TcpStream,
}

fn enc_len(n: usize, out: &mut Vec<u8>) {
    let n = n as u32;
    match n {
        0..=0x7F => out.push(n as u8),
        0x80..=0x3FFF => out.extend_from_slice(&((n | 0x8000) as u16).to_be_bytes()),
        0x4000..=0x1F_FFFF => out.extend_from_slice(&(n | 0xC0_0000).to_be_bytes()[1..]),
        0x20_0000..=0xFFF_FFFF => out.extend_from_slice(&(n | 0xE000_0000).to_be_bytes()),
        _ => {
            out.push(0xF0);
            out.extend_from_slice(&n.to_be_bytes());
        }
    }
}

impl Api {
    async fn connect(l: &MtLogin) -> Result<Api, String> {
        let host = crate::clean_host(&l.router);
        let ip: IpAddr = crate::resolve_host(&host, crate::Family::default()).await?;
        let addr = SocketAddr::new(ip, if l.port == 0 { 8728 } else { l.port });
        let s = timeout(IO_TIMEOUT, TcpStream::connect(addr))
            .await
            .map_err(|_| format!("{addr}: no answer. Is the API service on (IP → Services → api, port 8728)?"))?
            .map_err(|e| format!("{addr}: {e}. Enable IP → Services → api on the router."))?;
        let mut api = Api { s };
        let r = api
            .run(&["/login", &format!("=name={}", l.user), &format!("=password={}", l.password)])
            .await;
        match r {
            Ok(_) => Ok(api),
            Err(e) => Err(format!("Login failed: {e}")),
        }
    }

    async fn send(&mut self, words: &[&str]) -> Result<(), String> {
        let mut buf = Vec::new();
        for w in words {
            enc_len(w.len(), &mut buf);
            buf.extend_from_slice(w.as_bytes());
        }
        buf.push(0);
        timeout(IO_TIMEOUT, self.s.write_all(&buf))
            .await
            .map_err(|_| "router write timed out".to_string())?
            .map_err(|e| e.to_string())
    }

    async fn read_len(&mut self) -> Result<usize, String> {
        let mut b = [0u8; 1];
        self.s.read_exact(&mut b).await.map_err(|e| format!("connection closed: {e}"))?;
        let c = b[0] as u32;
        let (extra, first) = if c & 0x80 == 0 {
            (0, c)
        } else if c & 0xC0 == 0x80 {
            (1, c & 0x3F)
        } else if c & 0xE0 == 0xC0 {
            (2, c & 0x1F)
        } else if c & 0xF0 == 0xE0 {
            (3, c & 0x0F)
        } else {
            (4, 0)
        };
        let mut n = first;
        for _ in 0..extra {
            self.s.read_exact(&mut b).await.map_err(|e| e.to_string())?;
            n = (n << 8) | b[0] as u32;
        }
        Ok(n as usize)
    }

    /// One reply sentence (words up to the empty word).
    async fn read_sentence(&mut self) -> Result<Vec<String>, String> {
        let mut words = Vec::new();
        loop {
            let n = self.read_len().await?;
            if n == 0 {
                return Ok(words);
            }
            let mut w = vec![0u8; n];
            self.s.read_exact(&mut w).await.map_err(|e| e.to_string())?;
            words.push(String::from_utf8_lossy(&w).into_owned());
        }
    }

    /// Run a command and collect its `!re` rows; `!trap`/`!fatal` become errors.
    async fn run(&mut self, words: &[&str]) -> Result<Vec<Row>, String> {
        self.send(words).await?;
        let mut rows = Vec::new();
        let mut err: Option<String> = None;
        loop {
            let s = timeout(IO_TIMEOUT, self.read_sentence())
                .await
                .map_err(|_| "router did not answer in time".to_string())??;
            let Some(kind) = s.first().cloned() else { continue };
            let row = parse_row(&s);
            match kind.as_str() {
                "!re" => rows.push(row),
                "!trap" => err = Some(row.get("message").cloned().unwrap_or_else(|| "error".into())),
                "!fatal" => return Err(s.get(1).cloned().unwrap_or_else(|| "fatal".into())),
                "!done" => break,
                _ => {}
            }
        }
        match err {
            Some(e) => Err(e),
            None => Ok(rows),
        }
    }
}

fn parse_row(s: &[String]) -> Row {
    s.iter()
        .skip(1)
        .filter_map(|w| {
            let w = w.strip_prefix('=').or_else(|| w.strip_prefix('.').map(|_| w.as_str()))?;
            let (k, v) = w.split_once('=')?;
            Some((k.trim_start_matches('.').to_string(), v.to_string()))
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MtPort {
    id: String,
    name: String,
    running: bool,
    disabled: bool,
    comment: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MtPorts {
    identity: String,
    ports: Vec<MtPort>,
    /// Port where the target IP's MAC was learned.
    found: Option<String>,
    mac: Option<String>,
    /// Port this computer is connected through (never toggle it).
    own: Option<String>,
}

/// The physical port an IP is behind: ARP gives MAC + interface; if that is a bridge,
/// the bridge host table gives the port (`on-interface`).
async fn port_of(api: &mut Api, ip: &str) -> Result<(Option<String>, Option<String>), String> {
    let arp = api.run(&["/ip/arp/print", &format!("?address={ip}")]).await?;
    let Some(a) = arp.into_iter().find(|r| r.get("mac-address").is_some_and(|m| !m.is_empty())) else {
        return Ok((None, None));
    };
    let mac = a.get("mac-address").cloned().unwrap_or_default();
    let iface = a.get("interface").cloned();
    let hosts = api
        .run(&["/interface/bridge/host/print", &format!("?mac-address={mac}")])
        .await
        .unwrap_or_default();
    let port = hosts
        .iter()
        .filter_map(|h| h.get("on-interface").cloned())
        .find(|p| !p.is_empty())
        .or(iface);
    Ok((port, Some(mac)))
}

/// Local address this computer uses to reach `router` (to find our own port).
async fn local_ip_towards(router: &str) -> Option<String> {
    let ip = crate::resolve_host(&crate::clean_host(router), crate::Family::default()).await.ok()?;
    let bind: SocketAddr = if ip.is_ipv4() { "0.0.0.0:0".parse().ok()? } else { "[::]:0".parse().ok()? };
    let s = tokio::net::UdpSocket::bind(bind).await.ok()?;
    s.connect(SocketAddr::new(ip, 9)).await.ok()?;
    Some(s.local_addr().ok()?.ip().to_string())
}

#[tauri::command]
pub async fn mt_ports(login: MtLogin, target: String) -> Result<MtPorts, String> {
    let mut api = Api::connect(&login).await?;
    let identity = api
        .run(&["/system/identity/print"])
        .await?
        .first()
        .and_then(|r| r.get("name").cloned())
        .unwrap_or_default();
    let ports = api
        .run(&["/interface/ethernet/print"])
        .await?
        .into_iter()
        .map(|r| MtPort {
            id: r.get("name").cloned().unwrap_or_default(),
            name: r.get("name").cloned().unwrap_or_default(),
            running: r.get("running").is_some_and(|v| v == "true"),
            disabled: r.get("disabled").is_some_and(|v| v == "true"),
            comment: r.get("comment").cloned().unwrap_or_default(),
        })
        .collect();
    let target = crate::clean_host(&target);
    let (found, mac) = if target.is_empty() {
        (None, None)
    } else {
        let ip = crate::resolve_host(&target, crate::Family::default()).await?.to_string();
        port_of(&mut api, &ip).await?
    };
    let own = match local_ip_towards(&login.router).await {
        Some(me) => port_of(&mut api, &me).await.ok().and_then(|p| p.0),
        None => None,
    };
    Ok(MtPorts { identity, ports, found, mac, own })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MtBlinkOpts {
    login: MtLogin,
    port: String,
    /// "blink" (LED blink command) or "link" (disable/enable the port by `steps`).
    method: String,
    #[serde(default)]
    steps: Vec<u32>,
    #[serde(default)]
    repeat: bool,
    /// Port this computer is on; "link" refuses to touch it.
    #[serde(default)]
    own: Option<String>,
}

#[tauri::command]
pub async fn mt_blink(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: MtBlinkOpts,
    on_event: Channel<LedEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let result = if opts.method == "link" {
        link_toggle(&opts, &on_event, &cancel).await
    } else {
        blink_cmd(&opts, &on_event, &cancel).await
    };
    jobs.finish(job_id);
    let _ = on_event.send(LedEvent::Led { on: false, step: 0, cycle: 0 });
    let _ = on_event.send(LedEvent::Done);
    result
}

/// `/interface/ethernet/blink`: re-issued until Stop (it may run until cancelled, or
/// return after a while, depending on the RouterOS version).
async fn blink_cmd(o: &MtBlinkOpts, tx: &Channel<LedEvent>, cancel: &AtomicBool) -> Result<(), String> {
    let mut api = Api::connect(&o.login).await?;
    let _ = tx.send(LedEvent::Start { ip: format!("{} · {}", o.login.router, o.port), mode: "blink".into() });
    let _ = tx.send(LedEvent::Led { on: true, step: 0, cycle: 0 });
    let mut cycle = 0u32;
    while !cancel.load(Ordering::Relaxed) {
        api.send(&["/interface/ethernet/blink", &format!("=numbers={}", o.port), ".tag=b"]).await?;
        // Wait for the command to end, or for Stop.
        let mut cancelled = false;
        loop {
            if cancel.load(Ordering::Relaxed) && !cancelled {
                api.send(&["/cancel", "=tag=b"]).await?;
                cancelled = true;
            }
            match timeout(Duration::from_millis(200), api.read_sentence()).await {
                Err(_) => continue,
                Ok(Err(e)) => return Err(e),
                Ok(Ok(s)) => {
                    let row = parse_row(&s);
                    let tagged_b = row.get("tag").is_some_and(|t| t == "b");
                    match s.first().map(String::as_str) {
                        Some("!trap") if tagged_b && !cancelled => {
                            let m = row.get("message").cloned().unwrap_or_default();
                            return Err(format!(
                                "The router refused blink ({m}). Older RouterOS or this port has no LED control: use Port off/on or Traffic."
                            ));
                        }
                        Some("!fatal") => return Err(s.get(1).cloned().unwrap_or_default()),
                        Some("!done") if tagged_b || !cancelled => break,
                        _ => {}
                    }
                }
            }
        }
        cycle += 1;
        let _ = tx.send(LedEvent::Stats { sent: cycle as u64, received: None });
        if cancelled {
            break;
        }
        // Returned on its own: pause briefly and blink again.
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    Ok(())
}

/// Switch a port back on (used on app exit).
pub(crate) async fn enable_port(login: &MtLogin, port: &str) -> Result<(), String> {
    let mut api = Api::connect(login).await?;
    let numbers = format!("=numbers={port}");
    api.run(&["/interface/ethernet/enable", &numbers]).await.map(|_| ())
}

/// Disable / enable the port following `steps` (on = link up). Always re-enables at the end.
async fn link_toggle(o: &MtBlinkOpts, tx: &Channel<LedEvent>, cancel: &AtomicBool) -> Result<(), String> {
    if o.own.as_deref() == Some(o.port.as_str()) {
        return Err(format!("{} is the port this computer is connected through; turning it off would cut the router off.", o.port));
    }
    // A copper link needs ~2–3 s to come back up, so steps are at least 3 s.
    let steps: Vec<u64> = o.steps.iter().map(|&s| (s as u64).clamp(3000, 120_000)).collect();
    if steps.is_empty() {
        return Err("The pattern is empty.".into());
    }
    let mut api = Api::connect(&o.login).await?;
    // If the app quits mid-cycle, the port is switched back on on exit.
    let _guard = crate::restore::track(crate::restore::Pending::Mikrotik { login: o.login.clone(), port: o.port.clone() });
    let _ = tx.send(LedEvent::Start { ip: format!("{} · {}", o.login.router, o.port), mode: "link".into() });
    let set = |on: bool| {
        let cmd = if on { "/interface/ethernet/enable" } else { "/interface/ethernet/disable" };
        [cmd.to_string(), format!("=numbers={}", o.port)]
    };
    let mut result = Ok(());
    let mut cycle = 0u32;
    'outer: loop {
        for (i, &ms) in steps.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) || crate::restore::exiting() {
                break 'outer;
            }
            let on = i % 2 == 0;
            let w = set(on);
            if let Err(e) = api.run(&[&w[0], &w[1]]).await {
                result = Err(e);
                break 'outer;
            }
            let _ = tx.send(LedEvent::Led { on, step: i, cycle });
            let end = Instant::now() + Duration::from_millis(ms);
            while Instant::now() < end && !cancel.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        cycle += 1;
        let _ = tx.send(LedEvent::Stats { sent: cycle as u64, received: None });
        if !o.repeat {
            break;
        }
    }
    // Leave the port up whatever happened (reconnect if the session broke).
    let w = set(true);
    if api.run(&[&w[0], &w[1]]).await.is_err() {
        let mut again = Api::connect(&o.login).await?;
        again.run(&[&w[0], &w[1]]).await.map_err(|e| format!("Could not re-enable {}: {e}", o.port))?;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn length_encoding() {
        let cases: [(usize, &[u8]); 5] = [
            (0x05, &[0x05]),
            (0x80, &[0x80, 0x80]),
            (0x3FFF, &[0xBF, 0xFF]),
            (0x4000, &[0xC0, 0x40, 0x00]),
            (0x20_0000, &[0xE0, 0x20, 0x00, 0x00]),
        ];
        for (n, want) in cases {
            let mut v = Vec::new();
            enc_len(n, &mut v);
            assert_eq!(v, want, "len {n:#x}");
        }
    }

    #[test]
    fn rows() {
        let s: Vec<String> = ["!re", "=name=ether2", "=running=true", ".tag=b"].iter().map(|x| x.to_string()).collect();
        let r = parse_row(&s);
        assert_eq!(r["name"], "ether2");
        assert_eq!(r["running"], "true");
        assert_eq!(r["tag"], "b");
    }
}
