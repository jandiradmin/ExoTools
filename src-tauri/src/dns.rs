//! dig-like DNS lookups with a selectable record type and resolver.

use hickory_resolver::config::{NameServerConfigGroup, ResolverConfig, ResolverOpts};
use crate::Family;
use hickory_resolver::error::{ResolveError, ResolveErrorKind};
use hickory_resolver::proto::op::ResponseCode;
use hickory_resolver::proto::rr::RecordType;
use hickory_resolver::TokioAsyncResolver;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::str::FromStr;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsOpts {
    name: String,
    /// A, AAAA, MX, TXT, NS, CNAME, SOA, PTR, SRV, CAA, ANY ...
    record_type: String,
    /// "system", a preset name ("cloudflare", "google", "quad9") or an IP.
    server: String,
    #[serde(default)]
    tcp: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecord {
    name: String,
    ttl: u32,
    record_type: String,
    data: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsResult {
    query: String,
    record_type: String,
    server: String,
    elapsed_ms: f64,
    records: Vec<DnsRecord>,
}

async fn server_config(server: &str, tcp: bool) -> Result<(ResolverConfig, ResolverOpts, String), String> {
    let mut opts = ResolverOpts::default();
    opts.timeout = Duration::from_secs(4);
    opts.attempts = 2;
    opts.cache_size = 0; // always ask the server, like dig
    opts.use_hosts_file = false;
    let mut name_label: Option<String> = None;
    let mut port = 53u16;
    let ips: Vec<IpAddr> = match server.trim().to_lowercase().as_str() {
        "" | "system" => {
            let (cfg, mut sys) =
                hickory_resolver::system_conf::read_system_conf().map_err(|e| e.to_string())?;
            sys.cache_size = 0;
            let label = cfg
                .name_servers()
                .first()
                .map(|n| format!("system ({})", n.socket_addr.ip()))
                .unwrap_or_else(|| "system".into());
            return Ok((cfg, sys, label));
        }
        "cloudflare" => vec!["1.1.1.1".parse().unwrap(), "1.0.0.1".parse().unwrap()],
        "google" => vec!["8.8.8.8".parse().unwrap(), "8.8.4.4".parse().unwrap()],
        "quad9" => vec!["9.9.9.9".parse().unwrap(), "149.112.112.112".parse().unwrap()],
        other => {
            // "1.2.3.4", "2001:db8::1", "[2001:db8::1]:5353", "1.2.3.4:5353", or a host name
            // such as "hydrogen.ns.hetzner.com" (like `dig @server`), optionally with ":port".
            if let Ok(ip) = other.parse::<IpAddr>() {
                vec![ip]
            } else if let Ok(sa) = other.parse::<std::net::SocketAddr>() {
                port = sa.port();
                vec![sa.ip()]
            } else {
                let (host, p) = match other.rsplit_once(':') {
                    Some((h, p)) if !h.contains(':') => {
                        (h, p.parse::<u16>().map_err(|_| format!("Invalid port in DNS server: {other}"))?)
                    }
                    _ => (other, 53),
                };
                let host = host.trim_end_matches('.');
                port = p;
                let addrs: Vec<IpAddr> = tokio::net::lookup_host((host, p))
                    .await
                    .map_err(|e| format!("Cannot resolve DNS server {host}: {e}"))?
                    .map(|a| a.ip())
                    .collect();
                // Prefer IPv4: it works on more networks.
                let mut addrs = addrs;
                addrs.sort_by_key(|ip| ip.is_ipv6());
                addrs.dedup();
                if addrs.is_empty() {
                    return Err(format!("Cannot resolve DNS server {host}"));
                }
                name_label = Some(host.to_string());
                addrs
            }
        }
    };
    let group = if tcp {
        NameServerConfigGroup::from(
            ips.iter()
                .map(|ip| {
                    hickory_resolver::config::NameServerConfig::new(
                        std::net::SocketAddr::new(*ip, port),
                        hickory_resolver::config::Protocol::Tcp,
                    )
                })
                .collect::<Vec<_>>(),
        )
    } else {
        NameServerConfigGroup::from_ips_clear(&ips, port, true)
    };
    let addr = if port == 53 { ips[0].to_string() } else { std::net::SocketAddr::new(ips[0], port).to_string() };
    let label = match name_label {
        Some(n) => format!("{n} ({addr})"),
        None => addr,
    };
    Ok((ResolverConfig::from_parts(None, vec![], group), opts, label))
}

#[tauri::command]
pub async fn dns_lookup(opts: DnsOpts) -> Result<DnsResult, String> {
    let name = crate::clean_host(&opts.name);
    if name.is_empty() {
        return Err("Enter a domain name".into());
    }
    let rtype_str = opts.record_type.to_uppercase();
    let (cfg, ropts, label) = server_config(&opts.server, opts.tcp).await?;
    let resolver = TokioAsyncResolver::tokio(cfg, ropts);

    let start = Instant::now();
    let records: Vec<DnsRecord> = if rtype_str == "PTR" {
        let ip: IpAddr = name.parse().map_err(|_| "PTR lookup needs an IP address".to_string())?;
        let lookup = resolver.reverse_lookup(ip).await.map_err(|e| e.to_string())?;
        lookup
            .as_lookup()
            .record_iter()
            .map(to_record)
            .collect()
    } else {
        let rtype = RecordType::from_str(&rtype_str).map_err(|e| e.to_string())?;
        let fqdn = format!("{name}.");
        match resolver.lookup(fqdn.clone(), rtype).await {
            Ok(lookup) => lookup.record_iter().map(to_record).collect(),
            Err(e) => {
                let why = no_records(&e, &label)?;
                // A registrar's server knows that the name is an alias, but not the address behind it
                // when that is in another zone: show the alias, like dig.
                let alias = if rtype == RecordType::CNAME { None } else { resolver.lookup(fqdn, RecordType::CNAME).await.ok() };
                match (alias, why) {
                    (Some(l), _) => l.record_iter().map(to_record).collect(),
                    (None, Some(refused)) => return Err(refused),
                    (None, None) => Vec::new(),
                }
            }
        }
    };
    Ok(DnsResult {
        query: name,
        record_type: rtype_str,
        server: label,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
        records,
    })
}

/// The server answered, but without records: Ok(None) when there simply are none, Ok(Some(why)) when it
/// refused or failed. Err: it did not answer at all.
fn no_records(e: &ResolveError, label: &str) -> Result<Option<String>, String> {
    match e.kind() {
        ResolveErrorKind::NoRecordsFound { response_code, .. } => Ok(match response_code {
            ResponseCode::Refused | ResponseCode::NotAuth => {
                Some(format!("DNS server {label} refused: it does not serve this domain"))
            }
            ResponseCode::ServFail => Some(format!("DNS server {label} failed to answer (SERVFAIL)")),
            _ => None,
        }),
        _ => Err(format!("DNS server {label}: {e}")),
    }
}

/// Address of a host name, asked from the given DNS server.
pub async fn resolve(server: &str, host: &str, family: Family) -> Result<IpAddr, String> {
    let (cfg, opts, label) = server_config(server, false).await?;
    let resolver = TokioAsyncResolver::tokio(cfg, opts);
    let types: &[RecordType] = match family {
        Family::Any => &[RecordType::A, RecordType::AAAA],
        Family::V4 => &[RecordType::A],
        Family::V6 => &[RecordType::AAAA],
    };
    let fqdn = format!("{host}.");
    let mut refused = None;
    for rtype in types {
        match resolver.lookup(fqdn.clone(), *rtype).await {
            Ok(l) => {
                if let Some(ip) = l.iter().find_map(|r| r.ip_addr()) {
                    return Ok(ip);
                }
            }
            Err(e) => refused = no_records(&e, &label)?.or(refused),
        }
    }
    // An alias into a zone that this server does not serve: the system resolver knows the rest.
    if let Ok(l) = resolver.lookup(fqdn, RecordType::CNAME).await {
        let alias = l.iter().find_map(|r| r.as_cname().map(|c| c.0.to_string()));
        if let Some(alias) = alias {
            return crate::resolve_host(&alias, family).await;
        }
    }
    Err(refused.unwrap_or_else(|| format!("No suitable address found for {host} on DNS server {label}")))
}

/// Does this server ("cloudflare", an address…) give an address for the name?
pub async fn answers(server: &str, name: &str) -> bool {
    let Ok((cfg, opts, _)) = server_config(server, false).await else { return false };
    TokioAsyncResolver::tokio(cfg, opts).ipv4_lookup(name).await.is_ok()
}

/// First TXT record of a name through the system resolver.
pub async fn txt(name: &str) -> Option<String> {
    let opts = DnsOpts { name: name.into(), record_type: "TXT".into(), server: "system".into(), tcp: false };
    dns_lookup(opts).await.ok()?.records.into_iter().next().map(|r| r.data)
}

fn to_record(r: &hickory_resolver::proto::rr::Record) -> DnsRecord {
    DnsRecord {
        name: r.name().to_string(),
        ttl: r.ttl(),
        record_type: r.record_type().to_string(),
        data: r.data().map(|d| d.to_string()).unwrap_or_default(),
    }
}
