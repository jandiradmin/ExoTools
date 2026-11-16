//! Public IP (v4 and v6) plus local interface addresses.

use crate::geo::{Geo, GeoCache};
use serde::Serialize;
use std::net::IpAddr;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Interface {
    name: String,
    ip: String,
    family: &'static str,
    netmask: Option<String>,
    loopback: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyIp {
    ipv4: Option<String>,
    ipv6: Option<String>,
    geo: Option<Geo>,
    geo6: Option<Geo>,
    interfaces: Vec<Interface>,
}

async fn fetch_ip(url: &str) -> Option<IpAddr> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .ok()?;
    let text = client.get(url).send().await.ok()?.text().await.ok()?;
    text.trim().parse().ok()
}

#[tauri::command]
pub async fn my_ip(cache: tauri::State<'_, GeoCache>) -> Result<MyIp, String> {
    let (v4, v6) = tokio::join!(
        fetch_ip("https://api.ipify.org"),
        fetch_ip("https://api6.ipify.org"),
    );
    let v6 = v6.filter(|ip| ip.is_ipv6());
    let lookup: Vec<IpAddr> = v4.iter().chain(v6.iter()).copied().collect();
    let mut geos = cache.lookup(&lookup).await;

    let mut interfaces: Vec<Interface> = if_addrs::get_if_addrs()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|i| {
            let loopback = i.is_loopback();
            let (ip, netmask) = match &i.addr {
                if_addrs::IfAddr::V4(a) => (IpAddr::V4(a.ip), a.netmask.to_string()),
                if_addrs::IfAddr::V6(a) => (IpAddr::V6(a.ip), a.netmask.to_string()),
            };
            Interface {
                family: if ip.is_ipv4() { "IPv4" } else { "IPv6" },
                ip: ip.to_string(),
                netmask: Some(netmask),
                loopback,
                name: i.name,
            }
        })
        .collect();
    interfaces.sort_by(|a, b| {
        (a.loopback, &a.name, a.family).cmp(&(b.loopback, &b.name, b.family))
    });

    if v4.is_none() && v6.is_none() {
        return Err("Could not reach the IP echo service (no internet connection?)".into());
    }
    Ok(MyIp {
        geo: v4.and_then(|ip| geos.remove(&ip)),
        geo6: v6.and_then(|ip| geos.remove(&ip)),
        ipv4: v4.map(|i| i.to_string()),
        ipv6: v6.map(|i| i.to_string()),
        interfaces,
    })
}
