//! Local network configuration, like `ipconfig /all` / `ifconfig` + routes + DNS.

use serde::Serialize;
use std::net::IpAddr;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Addr {
    ip: String,
    prefix: u8,
    netmask: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Iface {
    index: u32,
    name: String,
    friendly_name: Option<String>,
    description: Option<String>,
    kind: String,
    mac: Option<String>,
    ipv4: Vec<Addr>,
    ipv6: Vec<Addr>,
    up: bool,
    running: bool,
    loopback: bool,
    physical: bool,
    state: String,
    mtu: Option<u32>,
    speed_mbps: Option<f64>,
    dhcp: Option<bool>,
    gateway_ip: Vec<String>,
    gateway_mac: Option<String>,
    dns: Vec<String>,
    rx_bytes: Option<u64>,
    tx_bytes: Option<u64>,
    default: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpConfig {
    hostname: String,
    os: String,
    default_interface: Option<String>,
    gateway: Vec<String>,
    dns_servers: Vec<String>,
    search_domains: Vec<String>,
    interfaces: Vec<Iface>,
}

fn mac(m: &netdev::MacAddr) -> Option<String> {
    let s = m.to_string();
    (s != "00:00:00:00:00:00").then_some(s)
}

#[tauri::command]
pub async fn ip_config() -> Result<IpConfig, String> {
    tauri::async_runtime::spawn_blocking(collect)
        .await
        .map_err(|e| e.to_string())
}

fn collect() -> IpConfig {
    let mut interfaces: Vec<Iface> = netdev::get_interfaces()
        .into_iter()
        .map(|i| {
            let addr = |ip: IpAddr, prefix: u8, mask: IpAddr| Addr {
                ip: ip.to_string(),
                prefix,
                netmask: mask.to_string(),
            };
            Iface {
                index: i.index,
                up: i.is_up(),
                running: i.is_running(),
                loopback: i.is_loopback(),
                physical: i.is_physical(),
                kind: i.if_type.name(),
                mac: i.mac_addr.as_ref().and_then(mac),
                ipv4: i
                    .ipv4
                    .iter()
                    .map(|n| addr(IpAddr::V4(n.addr()), n.prefix_len(), IpAddr::V4(n.netmask())))
                    .collect(),
                ipv6: i
                    .ipv6
                    .iter()
                    .map(|n| addr(IpAddr::V6(n.addr()), n.prefix_len(), IpAddr::V6(n.netmask())))
                    .collect(),
                state: i.oper_state.to_string(),
                mtu: i.mtu,
                speed_mbps: i
                    .transmit_speed
                    .or(i.receive_speed)
                    .filter(|s| *s > 0)
                    .map(|s| s as f64 / 1e6),
                dhcp: i.dhcp_v4_enabled,
                gateway_ip: i
                    .gateway
                    .as_ref()
                    .map(|g| {
                        g.ipv4
                            .iter()
                            .map(|a| a.to_string())
                            .chain(g.ipv6.iter().map(|a| a.to_string()))
                            .collect()
                    })
                    .unwrap_or_default(),
                gateway_mac: i.gateway.as_ref().and_then(|g| mac(&g.mac_addr)),
                dns: i.dns_servers.iter().map(|d| d.to_string()).collect(),
                rx_bytes: i.stats.as_ref().map(|s| s.rx_bytes),
                tx_bytes: i.stats.as_ref().map(|s| s.tx_bytes),
                default: i.default,
                name: i.name,
                friendly_name: i.friendly_name,
                description: i.description,
            }
        })
        .collect();

    // Default interface first, then active ones with addresses, loopback last.
    interfaces.sort_by_key(|i| {
        (
            !i.default,
            i.loopback,
            !(i.up && !(i.ipv4.is_empty() && i.ipv6.is_empty())),
            i.index,
        )
    });

    let default = interfaces.iter().find(|i| i.default);
    let gateway = default.map(|i| i.gateway_ip.clone()).unwrap_or_default();

    let (mut dns_servers, search_domains) = match hickory_resolver::system_conf::read_system_conf() {
        Ok((cfg, _)) => {
            let mut v: Vec<String> = Vec::new();
            for ns in cfg.name_servers() {
                let s = ns.socket_addr.ip().to_string();
                if !v.contains(&s) {
                    v.push(s);
                }
            }
            (v, cfg.search().iter().map(|n| n.to_string().trim_end_matches('.').to_string()).collect())
        }
        Err(_) => (Vec::new(), Vec::new()),
    };
    if dns_servers.is_empty() {
        if let Some(d) = default {
            dns_servers = d.dns.clone();
        }
    }

    IpConfig {
        hostname: gethostname::gethostname().to_string_lossy().into_owned(),
        os: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        default_interface: default.map(|i| i.name.clone()),
        gateway,
        dns_servers,
        search_domains,
        interfaces,
    }
}
