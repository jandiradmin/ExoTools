//! WHOIS over TCP/43. Starts at IANA and follows referrals (registry -> registrar,
//! IANA -> RIR) so domains, IPs and AS numbers all work.

use serde::Serialize;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhoisStep {
    server: String,
    response: String,
}

async fn query(server: &str, q: &str) -> Result<String, String> {
    let addr = format!("{server}:43");
    let mut stream = tokio::time::timeout(Duration::from_secs(8), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("{server}: connection timed out"))?
        .map_err(|e| format!("{server}: {e}"))?;
    // ARIN needs the "n" flag to return network records instead of a summary.
    let line = if server == "whois.arin.net" && q.parse::<std::net::IpAddr>().is_ok() {
        format!("n + {q}\r\n")
    } else {
        format!("{q}\r\n")
    };
    stream.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    tokio::time::timeout(Duration::from_secs(15), stream.read_to_end(&mut buf))
        .await
        .map_err(|_| format!("{server}: read timed out"))?
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).replace("\r\n", "\n"))
}

fn find_referral(resp: &str) -> Option<String> {
    for line in resp.lines() {
        let l = line.trim();
        let lower = l.to_lowercase();
        for key in ["refer:", "whois:", "registrar whois server:", "referralserver:"] {
            if let Some(rest) = lower.strip_prefix(key) {
                let v = l[l.len() - rest.len()..].trim();
                let v = v
                    .trim_start_matches("whois://")
                    .trim_start_matches("rwhois://")
                    .split(['/', ':'])
                    .next()
                    .unwrap_or("")
                    .trim();
                if !v.is_empty() && v.contains('.') {
                    return Some(v.to_lowercase());
                }
            }
        }
    }
    None
}

#[tauri::command]
pub async fn whois(target: String) -> Result<Vec<WhoisStep>, String> {
    let q = crate::clean_host(&target);
    if q.is_empty() {
        return Err("Enter a domain, IP address or AS number".into());
    }
    // Registries expect "AS13335", not "as13335".
    let q = if q.starts_with("as") && q[2..].chars().all(|c| c.is_ascii_digit()) && q.len() > 2 {
        q.to_uppercase()
    } else {
        q
    };
    let mut server = "whois.iana.org".to_string();
    let mut steps: Vec<WhoisStep> = Vec::new();
    for _ in 0..4 {
        let resp = query(&server, &q).await;
        let resp = match resp {
            Ok(r) => r,
            Err(e) if !steps.is_empty() => {
                steps.push(WhoisStep { server, response: format!("Error: {e}") });
                break;
            }
            Err(e) => return Err(e),
        };
        let next = find_referral(&resp);
        steps.push(WhoisStep { server: server.clone(), response: resp });
        match next {
            Some(n) if n != server && !steps.iter().any(|s| s.server == n) => server = n,
            _ => break,
        }
    }
    Ok(steps)
}
