//! TCP connect port scanner (nmap -sT style): open / closed / filtered, service
//! names and optional banner grabbing. Needs no special privileges.

use crate::{resolve_host_via, Family, Jobs};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// nmap's 100 most common TCP ports (nmap-services, --top-ports 100).
const TOP100: &[u16] = &[
    7, 9, 13, 21, 22, 23, 25, 26, 37, 53, 79, 80, 81, 88, 106, 110, 111, 113, 119, 135, 139, 143,
    144, 179, 199, 389, 427, 443, 444, 445, 465, 513, 514, 515, 543, 544, 548, 554, 587, 631, 646,
    873, 990, 993, 995, 1025, 1026, 1027, 1028, 1029, 1110, 1433, 1720, 1723, 1755, 1900, 2000,
    2001, 2049, 2121, 2717, 3000, 3128, 3306, 3389, 3986, 4899, 5000, 5009, 5051, 5060, 5101, 5190,
    5357, 5432, 5631, 5666, 5800, 5900, 6000, 6001, 6646, 7070, 8000, 8008, 8009, 8080, 8081, 8443,
    8888, 9100, 9999, 10000, 32768, 49152, 49153, 49154, 49155, 49156, 49157,
];

/// Extra ports common on modern servers, added to the "common" preset.
const MODERN: &[u16] = &[
    1883, 2375, 2376, 2379, 5672, 6379, 6443, 8006, 8086, 8123, 8200, 8500, 9000, 9090, 9200,
    9300, 9443, 11211, 15672, 27017, 25565, 3001, 4000, 4443, 5001, 5173, 5984, 7000, 8001, 8082,
    8088, 8090, 8181, 8444, 8880, 9001, 9091, 10050, 10051, 50000,
];

pub fn service_name(port: u16) -> &'static str {
    match port {
        7 => "echo", 9 => "discard", 13 => "daytime", 20 => "ftp-data", 21 => "ftp", 22 => "ssh",
        23 => "telnet", 25 => "smtp", 26 => "rsftp", 37 => "time", 53 => "domain", 79 => "finger",
        80 => "http", 81 => "http-alt", 88 => "kerberos", 106 => "pop3pw", 110 => "pop3",
        111 => "rpcbind", 113 => "ident", 119 => "nntp", 123 => "ntp", 135 => "msrpc",
        137 => "netbios-ns", 139 => "netbios-ssn", 143 => "imap", 161 => "snmp", 179 => "bgp",
        199 => "smux", 389 => "ldap", 427 => "svrloc", 443 => "https", 444 => "snpp",
        445 => "microsoft-ds", 465 => "smtps", 513 => "login", 514 => "shell", 515 => "printer",
        543 => "klogin", 544 => "kshell", 548 => "afp", 554 => "rtsp", 587 => "submission",
        631 => "ipp", 636 => "ldaps", 646 => "ldp", 853 => "dns-over-tls", 873 => "rsync",
        990 => "ftps", 993 => "imaps", 995 => "pop3s", 1080 => "socks", 1194 => "openvpn",
        1433 => "ms-sql", 1521 => "oracle", 1720 => "h323", 1723 => "pptp", 1755 => "wms",
        1883 => "mqtt", 1900 => "upnp", 2049 => "nfs", 2121 => "ftp-proxy", 2375 => "docker",
        2376 => "docker-tls", 2379 => "etcd", 3000 => "http-dev", 3128 => "squid-http",
        3306 => "mysql", 3389 => "ms-rdp", 3690 => "svn", 4899 => "radmin", 5000 => "upnp/http",
        5060 => "sip", 5222 => "xmpp", 5353 => "mdns", 5357 => "wsdapi", 5432 => "postgresql",
        5672 => "amqp", 5900 => "vnc", 5901 => "vnc-1", 5984 => "couchdb", 6000 => "x11",
        6379 => "redis", 6443 => "kubernetes", 6667 => "irc", 8000 => "http-alt",
        8006 => "proxmox", 8008 => "http", 8009 => "ajp13", 8080 => "http-proxy",
        8081 => "http-alt", 8086 => "influxdb", 8123 => "home-assistant", 8200 => "vault",
        8443 => "https-alt", 8500 => "consul", 8888 => "http-alt", 9000 => "cslistener",
        9090 => "prometheus", 9100 => "jetdirect", 9200 => "elasticsearch", 9443 => "https-alt",
        10000 => "webmin", 10050 => "zabbix-agent", 11211 => "memcached", 15672 => "rabbitmq",
        25565 => "minecraft", 27017 => "mongodb", 32400 => "plex", 51820 => "wireguard",
        _ => "",
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOpts {
    host: String,
    #[serde(default)]
    family: Family,
    /// DNS server to ask for the host's address; empty = the system's.
    #[serde(default)]
    dns: String,
    /// "top100", "common", "1-1024", "all", or a list like "22,80,8000-8100".
    ports: String,
    timeout_ms: u64,
    concurrency: usize,
    banner: bool,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ScanEvent {
    Start { ip: String, total: usize },
    Open { port: u16, service: String, banner: Option<String>, rtt_ms: f64 },
    Progress { done: usize, open: usize, closed: usize, filtered: usize },
    Done { elapsed_ms: f64, done: usize, open: usize, closed: usize, filtered: usize },
}

pub fn parse_ports(spec: &str) -> Result<Vec<u16>, String> {
    let spec = spec.trim().to_lowercase();
    let mut out: Vec<u16> = match spec.as_str() {
        "top100" => TOP100.to_vec(),
        "common" => TOP100.iter().chain(MODERN).copied().collect(),
        "all" | "1-65535" | "-" => (1..=65535).collect(),
        _ => {
            let mut v = Vec::new();
            for part in spec.split([',', ' ', ';']).filter(|p| !p.is_empty()) {
                if let Some((a, b)) = part.split_once('-') {
                    let a: u16 = if a.is_empty() { 1 } else { a.parse().map_err(|_| format!("Bad port: {part}"))? };
                    let b: u16 = if b.is_empty() { 65535 } else { b.parse().map_err(|_| format!("Bad port: {part}"))? };
                    if a == 0 || a > b {
                        return Err(format!("Bad range: {part}"));
                    }
                    v.extend(a..=b);
                } else {
                    let p: u16 = part.parse().map_err(|_| format!("Bad port: {part}"))?;
                    if p == 0 {
                        return Err("Port 0 is not valid".into());
                    }
                    v.push(p);
                }
            }
            v
        }
    };
    out.sort_unstable();
    out.dedup();
    if out.is_empty() {
        return Err("No ports to scan".into());
    }
    Ok(out)
}

enum PortState {
    Open(f64, Option<String>),
    Closed,
    Filtered,
}

async fn probe(ip: IpAddr, port: u16, timeout: Duration, banner: bool) -> PortState {
    let t0 = Instant::now();
    match tokio::time::timeout(timeout, TcpStream::connect(SocketAddr::new(ip, port))).await {
        Ok(Ok(mut s)) => {
            let rtt = t0.elapsed().as_secs_f64() * 1000.0;
            let b = if banner { grab_banner(&mut s, ip, port).await } else { None };
            PortState::Open(rtt, b)
        }
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => PortState::Closed,
        _ => PortState::Filtered,
    }
}

/// Read what the service says first (SSH, SMTP, FTP...), or ask HTTP servers for their Server header.
async fn grab_banner(s: &mut TcpStream, ip: IpAddr, port: u16) -> Option<String> {
    let mut buf = vec![0u8; 512];
    let n = match tokio::time::timeout(Duration::from_millis(1200), s.read(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => n,
        _ => {
            // Silent service: try HTTP.
            let req = format!("HEAD / HTTP/1.0\r\nHost: {ip}\r\nUser-Agent: ExoIPtools\r\n\r\n");
            s.write_all(req.as_bytes()).await.ok()?;
            match tokio::time::timeout(Duration::from_millis(1500), s.read(&mut buf)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => return None,
            }
        }
    };
    let text = String::from_utf8_lossy(&buf[..n]).to_string();
    if text.starts_with("HTTP/") {
        let status = text.lines().next().unwrap_or("").trim().to_string();
        let server = text
            .lines()
            .find_map(|l| l.to_lowercase().starts_with("server:").then(|| l[7..].trim().to_string()));
        return Some(match server {
            Some(sv) => format!("{status} · {sv}"),
            None => status,
        });
    }
    if text.starts_with("\u{15}\u{3}") || (port == 443 && !text.is_ascii()) {
        return Some("TLS".into());
    }
    let clean: String = text
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(160)
        .collect();
    (!clean.trim().is_empty()).then(|| clean.trim().to_string())
}

#[tauri::command]
pub async fn port_scan(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: ScanOpts,
    on_event: Channel<ScanEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let res = run(&opts, &on_event, &cancel).await;
    jobs.finish(job_id);
    res
}

async fn run(opts: &ScanOpts, tx: &Channel<ScanEvent>, cancel: &AtomicBool) -> Result<(), String> {
    let ports = parse_ports(&opts.ports)?;
    let ip = resolve_host_via(&opts.host, opts.family, &opts.dns).await?;
    let total = ports.len();
    let _ = tx.send(ScanEvent::Start { ip: ip.to_string(), total });
    let timeout = Duration::from_millis(opts.timeout_ms.clamp(100, 10_000));
    let started = Instant::now();
    let banner = opts.banner;

    let results = futures_util::stream::iter(ports)
        .take_while(|_| {
            let go = !cancel.load(Ordering::Relaxed);
            async move { go }
        })
        .map(|port| async move { (port, probe(ip, port, timeout, banner).await) })
        .buffer_unordered(opts.concurrency.clamp(1, 2000));
    let mut results = std::pin::pin!(results);

    let (mut done, mut open, mut closed, mut filtered) = (0usize, 0usize, 0usize, 0usize);
    let mut last_progress = Instant::now();
    while let Some((port, state)) = results.next().await {
        done += 1;
        match state {
            PortState::Open(rtt, b) => {
                open += 1;
                let _ = tx.send(ScanEvent::Open {
                    port,
                    service: service_name(port).to_string(),
                    banner: b,
                    rtt_ms: rtt,
                });
            }
            PortState::Closed => closed += 1,
            PortState::Filtered => filtered += 1,
        }
        if last_progress.elapsed() > Duration::from_millis(150) {
            last_progress = Instant::now();
            let _ = tx.send(ScanEvent::Progress { done, open, closed, filtered });
        }
        if cancel.load(Ordering::Relaxed) {
            break;
        }
    }
    let _ = tx.send(ScanEvent::Done {
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        done,
        open,
        closed,
        filtered,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_specs() {
        assert_eq!(parse_ports("22, 80,443").unwrap(), vec![22, 80, 443]);
        assert_eq!(parse_ports("8000-8003,22").unwrap(), vec![22, 8000, 8001, 8002, 8003]);
        assert_eq!(parse_ports("top100").unwrap().len(), 100);
        assert_eq!(parse_ports("all").unwrap().len(), 65535);
        assert!(parse_ports("70000").is_err());
        assert!(parse_ports("10-5").is_err());
    }

    #[tokio::test]
    async fn scan_known_host() {
        // scanme.nmap.org is provided by the nmap project for exactly this purpose.
        let ip = crate::resolve_host("scanme.nmap.org", Family::V4).await.unwrap();
        for port in [22u16, 80, 81] {
            let s = probe(ip, port, Duration::from_secs(3), true).await;
            match s {
                PortState::Open(rtt, b) => println!("{port} open {rtt:.0}ms {b:?}"),
                PortState::Closed => println!("{port} closed"),
                PortState::Filtered => println!("{port} filtered"),
            }
        }
    }
}
