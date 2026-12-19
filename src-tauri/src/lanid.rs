//! Who is this device? Asks a LAN host directly, the way Fing / IP Scanner do, with plain unicast
//! packets (no multicast entitlement needed on iOS, no admin rights anywhere):
//!
//! * mDNS / Bonjour (unicast query to port 5353): its `.local` name, the services it offers
//!   (AirPlay, Chromecast, printer, HomeKit…), its model, and for AirPlay devices their MAC.
//! * NetBIOS node status (UDP 137): Windows / Samba name and MAC.
//! * UPnP / SSDP (unicast M-SEARCH to port 1900) + the device description XML: friendly name,
//!   manufacturer and model of routers, TVs, NAS, media boxes.

use hickory_proto::op::{Message, MessageType, OpCode, Query};
use hickory_proto::rr::{Name, RData, Record, RecordType};
use std::collections::BTreeSet;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;

#[derive(Default, Debug, Clone, PartialEq)]
pub struct Ident {
    /// `name.local` from Bonjour, or the NetBIOS name.
    pub hostname: Option<String>,
    /// What the device calls itself: AirPlay / Chromecast / UPnP friendly name.
    pub friendly: Option<String>,
    /// Model / manufacturer, e.g. "Apple TV (AppleTV11,1)", "Samsung · UE55TU7100".
    pub model: Option<String>,
    /// Human labels for what it offers: "AirPlay", "Printer", "File sharing"…
    pub services: Vec<String>,
    /// MAC reported by the device itself (NetBIOS, AirPlay deviceid).
    pub mac: Option<[u8; 6]>,
    /// What hints at its operating system.
    pub signs: crate::osguess::Signs,
}

/// Ask `ip` everything at once; each probe gives up after about a second.
pub async fn identify(ip: Ipv4Addr) -> Ident {
    let (m, n, u, p) = tokio::join!(mdns(ip), netbios(ip), ssdp(ip), crate::osguess::probe(ip));
    let mut id = m.unwrap_or_default();
    id.signs = crate::osguess::Signs { darwin: id.signs.darwin, os_version: id.signs.os_version.take(), ..p };
    if let Some((name, mac)) = n {
        id.signs.netbios_mac = Some(mac.is_some());
        if id.hostname.is_none() {
            id.hostname = name;
        }
        if id.mac.is_none() {
            id.mac = mac;
        }
        id.services.push("SMB".into());
    }
    if let Some((friendly, model, server)) = u {
        id.signs.upnp_server = server;
        if id.friendly.is_none() {
            id.friendly = friendly;
        }
        if id.model.is_none() {
            id.model = model;
        }
        id.services.push("UPnP".into());
    }
    let mut seen = BTreeSet::new();
    id.services.retain(|s| seen.insert(s.clone()));
    id
}

// ---------------------------------------------------------------- UDP helper

/// Send each datagram to `to` and collect every reply that arrives within `wait`.
async fn ask(to: SocketAddr, packets: &[Vec<u8>], wait: Duration) -> Vec<Vec<u8>> {
    let Ok(sock) = UdpSocket::bind("0.0.0.0:0").await else { return Vec::new() };
    for p in packets {
        if sock.send_to(p, to).await.is_err() {
            return Vec::new();
        }
    }
    let mut out = Vec::new();
    let end = Instant::now() + wait;
    let mut buf = vec![0u8; 9000];
    loop {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match tokio::time::timeout(left, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, from))) if from.ip() == to.ip() => out.push(buf[..n].to_vec()),
            Ok(Ok(_)) => {}
            _ => break,
        }
    }
    out
}

// ---------------------------------------------------------------- mDNS

fn dns_query(id: u16, name: &str, rt: RecordType) -> Option<Vec<u8>> {
    let mut m = Message::new();
    m.set_id(id).set_message_type(MessageType::Query).set_op_code(OpCode::Query);
    m.add_query(Query::query(Name::from_ascii(name).ok()?, rt));
    m.to_vec().ok()
}

fn records(replies: &[Vec<u8>]) -> Vec<Record> {
    replies
        .iter()
        .filter_map(|r| Message::from_vec(r).ok())
        .flat_map(|m| {
            let mut v = m.answers().to_vec();
            v.extend_from_slice(m.additionals());
            v
        })
        .collect()
}

fn txt_pairs(r: &Record) -> Vec<(String, String)> {
    match r.data() {
        Some(RData::TXT(t)) => t
            .iter()
            .filter_map(|b| {
                let s = String::from_utf8_lossy(b).into_owned();
                let (k, v) = s.split_once('=')?;
                Some((k.to_ascii_lowercase(), v.to_string()))
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn ptr_target(r: &Record) -> Option<String> {
    match r.data() {
        Some(RData::PTR(p)) => Some(p.0.to_utf8()),
        _ => None,
    }
}

/// First label of a record's owner name, as raw text ("Living Room" from "Living Room._airplay._tcp.local").
fn first_label(r: &Record) -> String {
    r.name().iter().next().map(|l| String::from_utf8_lossy(l).into_owned()).unwrap_or_default()
}

fn service_label(t: &str) -> Option<&'static str> {
    let t = t.trim_end_matches('.').trim_end_matches(".local");
    Some(match t {
        "_airplay._tcp" | "_raop._tcp" => "AirPlay",
        "_googlecast._tcp" => "Chromecast",
        "_spotify-connect._tcp" => "Spotify Connect",
        "_ipp._tcp" | "_ipps._tcp" | "_printer._tcp" | "_pdl-datastream._tcp" => "Printer",
        "_uscan._tcp" | "_scanner._tcp" => "Scanner",
        "_hap._tcp" | "_hap._udp" => "HomeKit",
        "_matter._tcp" | "_matterc._udp" => "Matter",
        "_companion-link._tcp" | "_rdlink._tcp" | "_apple-mobdev2._tcp" => "Apple device",
        "_smb._tcp" | "_afpovertcp._tcp" | "_adisk._tcp" => "File sharing",
        "_ssh._tcp" | "_sftp-ssh._tcp" => "SSH",
        "_rfb._tcp" => "Screen sharing",
        "_http._tcp" | "_https._tcp" => "Web",
        "_sonos._tcp" => "Sonos",
        "_amzn-wplay._tcp" => "Amazon Fire TV",
        "_androidtvremote2._tcp" => "Android TV",
        "_homekit._tcp" => "HomeKit",
        "_sleep-proxy._udp" => "Sleep proxy",
        "_device-info._tcp" | "_services._dns-sd._udp" => return None,
        _ => return None,
    })
}

async fn mdns(ip: Ipv4Addr) -> Option<Ident> {
    let to = SocketAddr::from((ip, 5353));
    let o = ip.octets();
    let rev = format!("{}.{}.{}.{}.in-addr.arpa.", o[3], o[2], o[1], o[0]);
    let first = [
        dns_query(1, &rev, RecordType::PTR)?,
        dns_query(2, "_services._dns-sd._udp.local.", RecordType::PTR)?,
    ];
    let recs = records(&ask(to, &first, Duration::from_millis(900)).await);
    if recs.is_empty() {
        return None;
    }
    let mut id = Ident::default();
    let mut types: Vec<String> = Vec::new();
    for r in &recs {
        let owner = r.name().to_utf8();
        if let Some(t) = ptr_target(r) {
            if owner.eq_ignore_ascii_case(&rev) {
                id.hostname.get_or_insert(t.trim_end_matches('.').to_string());
            } else if owner.starts_with("_services._dns-sd") {
                types.push(t);
            }
        }
    }
    for t in &types {
        if let Some(l) = service_label(t) {
            id.services.push(l.into());
        }
    }

    // Second round: instances of the interesting services (friendly name, model, MAC) and
    // the device-info record (Apple model identifier).
    let mut qs = Vec::new();
    let wanted = ["_airplay._tcp", "_raop._tcp", "_googlecast._tcp", "_ipp._tcp", "_printer._tcp", "_hap._tcp", "_companion-link._tcp"];
    for (n, t) in types.iter().enumerate() {
        if wanted.iter().any(|w| t.starts_with(w)) {
            qs.extend(dns_query(10 + n as u16, t, RecordType::PTR));
        }
    }
    if let Some(h) = &id.hostname {
        let inst = h.trim_end_matches(".local");
        qs.extend(dns_query(3, &format!("{inst}._device-info._tcp.local."), RecordType::TXT));
    }
    if qs.is_empty() {
        return Some(id);
    }
    let recs = records(&ask(to, &qs, Duration::from_millis(900)).await);
    // Instance names found by PTR; their TXT records usually come along as additionals,
    // otherwise ask for them.
    let instances: Vec<String> = recs.iter().filter_map(ptr_target).filter(|t| !t.ends_with(".arpa.")).collect();
    let mut all = recs;
    let have_txt = |all: &[Record], inst: &str| {
        all.iter().any(|r| r.record_type() == RecordType::TXT && r.name().to_utf8().eq_ignore_ascii_case(inst))
    };
    let missing: Vec<Vec<u8>> = instances
        .iter()
        .filter(|i| !have_txt(&all, i))
        .enumerate()
        .filter_map(|(n, i)| dns_query(40 + n as u16, i, RecordType::TXT))
        .collect();
    if !missing.is_empty() {
        all.extend(records(&ask(to, &missing, Duration::from_millis(700)).await));
    }

    for r in &all {
        let owner = r.name().to_utf8();
        let kv = txt_pairs(r);
        if kv.is_empty() {
            continue;
        }
        let get = |k: &str| kv.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
        if owner.contains("._device-info._tcp") {
            id.signs.darwin = id.signs.darwin.or(get("osxvers").and_then(|v| v.parse().ok()));
            if let Some(m) = get("model") {
                id.model.get_or_insert(apple_model(&m));
            }
        } else if owner.contains("._googlecast._tcp") {
            if let Some(f) = get("fn") {
                id.friendly.get_or_insert(f);
            }
            if let Some(m) = get("md") {
                id.model.get_or_insert(m);
            }
        } else if owner.contains("._airplay._tcp") || owner.contains("._raop._tcp") {
            if owner.contains("._airplay._tcp") {
                id.friendly.get_or_insert(first_label(r));
                // Only plain version numbers ("18.2"), whatever else the device writes there.
                if let Some(v) = get("osvers").filter(|v| v.len() < 12 && v.chars().all(|c| c.is_ascii_digit() || c == '.')) {
                    id.signs.os_version.get_or_insert(v);
                }
            }
            if let Some(m) = get("model").or_else(|| get("am")) {
                id.model.get_or_insert(apple_model(&m));
            }
            if let Some(mac) = get("deviceid").and_then(|d| crate::lanscan::parse_mac(&d)) {
                id.mac.get_or_insert(mac);
            }
        } else if owner.contains("._ipp._tcp") || owner.contains("._printer._tcp") {
            id.friendly.get_or_insert(first_label(r));
            if let Some(m) = get("ty").or_else(|| get("product").map(|p| p.trim_matches(|c| c == '(' || c == ')').to_string())) {
                id.model.get_or_insert(m);
            }
        } else if owner.contains("._hap._tcp") {
            id.friendly.get_or_insert(first_label(r));
        }
    }
    Some(id)
}

/// "AppleTV11,1" → "Apple TV (AppleTV11,1)"; other strings unchanged.
fn apple_model(m: &str) -> String {
    let fam = [
        ("MacBookPro", "MacBook Pro"),
        ("MacBookAir", "MacBook Air"),
        ("Macmini", "Mac mini"),
        ("MacPro", "Mac Pro"),
        ("MacStudio", "Mac Studio"),
        ("iMac", "iMac"),
        ("Mac", "Mac"),
        ("AppleTV", "Apple TV"),
        ("AudioAccessory", "HomePod"),
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Watch", "Apple Watch"),
        ("RealityDevice", "Apple Vision Pro"),
    ];
    for (p, name) in fam {
        if m.starts_with(p) && m[p.len()..].starts_with(|c: char| c.is_ascii_digit()) {
            return format!("{name} ({m})");
        }
    }
    m.to_string()
}

// ---------------------------------------------------------------- NetBIOS

/// NetBIOS node status ("nbtstat -A"): (machine name, MAC).
async fn netbios(ip: Ipv4Addr) -> Option<(Option<String>, Option<[u8; 6]>)> {
    let mut q = vec![0x4e, 0x42, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0x20, b'C', b'K'];
    q.extend(std::iter::repeat_n(b'A', 30));
    q.extend([0, 0, 0x21, 0, 1]);
    let r = ask(SocketAddr::from((ip, 137)), &[q], Duration::from_millis(800)).await;
    parse_nbstat(r.first()?)
}

pub fn parse_nbstat(r: &[u8]) -> Option<(Option<String>, Option<[u8; 6]>)> {
    // header 12 + name 34 + type 2 + class 2 + ttl 4 + rdlength 2
    let mut p = 12 + 34 + 10;
    let count = *r.get(p)? as usize;
    p += 1;
    let mut name = None;
    for i in 0..count {
        let e = r.get(p + i * 18..p + i * 18 + 18)?;
        let suffix = e[15];
        let group = e[16] & 0x80 != 0;
        if suffix == 0 && !group && name.is_none() {
            let n = String::from_utf8_lossy(&e[..15]).trim().to_string();
            if !n.is_empty() {
                name = Some(n);
            }
        }
    }
    let m = r.get(p + count * 18..p + count * 18 + 6);
    let mac = m.map(|m| [m[0], m[1], m[2], m[3], m[4], m[5]]).filter(|m| *m != [0; 6]);
    Some((name, mac))
}

// ---------------------------------------------------------------- UPnP

/// Unicast SSDP search, then the device description: (friendly name, "manufacturer · model", server line).
async fn ssdp(ip: Ipv4Addr) -> Option<(Option<String>, Option<String>, Option<String>)> {
    let q = b"M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: upnp:rootdevice\r\n\r\n".to_vec();
    let replies = ask(SocketAddr::from((ip, 1900)), &[q], Duration::from_millis(1200)).await;
    let text = String::from_utf8_lossy(replies.first()?).into_owned();
    let header = |h: &str| {
        text.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim().eq_ignore_ascii_case(h).then(|| v.trim().to_string())
        })
    };
    let server = header("SERVER");
    let loc = header("LOCATION");
    // Only fetch descriptions served by that same host.
    let xml = match loc.filter(|l| l.contains(&ip.to_string())) {
        Some(l) => {
            let c = crate::http_builder().timeout(Duration::from_secs(2)).build().ok()?;
            match c.get(&l).send().await {
                Ok(r) => r.text().await.ok(),
                Err(_) => None,
            }
        }
        None => None,
    };
    let tag = |t: &str| -> Option<String> {
        let x = xml.as_deref()?;
        let a = x.find(&format!("<{t}>"))? + t.len() + 2;
        let b = x[a..].find("</")? + a;
        let v = x[a..b].trim();
        (!v.is_empty()).then(|| v.replace("&amp;", "&"))
    };
    let friendly = tag("friendlyName");
    let model = match (tag("manufacturer"), tag("modelName")) {
        (Some(a), Some(b)) if b.to_lowercase().contains(&a.to_lowercase()) => Some(b),
        (Some(a), Some(b)) => Some(format!("{a} · {b}")),
        (a, b) => a.or(b).or(server.clone()),
    };
    Some((friendly, model, server))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels() {
        let r = Record::from_rdata(Name::from_labels(vec![&b"Living Room"[..], b"_airplay", b"_tcp", b"local"]).unwrap(), 0, RData::A(std::net::Ipv4Addr::LOCALHOST.into()));
        assert_eq!(first_label(&r), "Living Room");
        assert_eq!(apple_model("AppleTV11,1"), "Apple TV (AppleTV11,1)");
        assert_eq!(apple_model("MacBookPro18,3"), "MacBook Pro (MacBookPro18,3)");
        assert_eq!(apple_model("Mac16,1"), "Mac (Mac16,1)");
        assert_eq!(service_label("_googlecast._tcp.local."), Some("Chromecast"));
    }

    #[test]
    fn nbstat() {
        let mut r = vec![0u8; 12 + 34 + 10];
        r.push(2);
        let mut e = b"DESKTOP-ABC    ".to_vec();
        e.extend([0x00, 0x04, 0x00]);
        r.extend(&e);
        let mut g = b"WORKGROUP      ".to_vec();
        g.extend([0x00, 0x84, 0x00]);
        r.extend(&g);
        r.extend([0xd0, 0x21, 0xf9, 1, 2, 3]);
        assert_eq!(parse_nbstat(&r), Some((Some("DESKTOP-ABC".into()), Some([0xd0, 0x21, 0xf9, 1, 2, 3]))));
    }

    /// Identify every host in the local ARP table (needs a LAN; prints what it finds).
    #[tokio::test]
    async fn identify_lan() {
        let out = std::process::Command::new("/usr/sbin/arp").arg("-an").output().unwrap();
        let hosts = crate::lanscan::parse_arp_table(&String::from_utf8_lossy(&out.stdout));
        let found = futures_util::future::join_all(hosts.iter().map(|(ip, _)| async move { (*ip, identify(*ip).await) })).await;
        for (ip, id) in found {
            println!("{ip}: {id:?}");
        }
    }
}
