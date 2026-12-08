//! SNMP v1/v2c for LED Ping on managed switches of any brand (Cisco, D-Link, TP-Link,
//! Ubiquiti, Zyxel, HP/Aruba, Netgear, Linux…): list the ports (IF-MIB), find the port a
//! device is on from the switch's MAC table (Q-BRIDGE-MIB / BRIDGE-MIB) and make its link
//! LED blink by setting ifAdminStatus down/up in a pattern. SNMP has no standard "blink LED"
//! object, so switching the port is the portable way.

use crate::ledping::LedEvent;
use crate::Jobs;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::time::Duration;
use tauri::ipc::Channel;
use tokio::net::UdpSocket;
use tokio::time::{timeout, Instant};

// ---------- BER ----------

fn push_len(out: &mut Vec<u8>, n: usize) {
    if n < 0x80 {
        out.push(n as u8);
    } else {
        let b = (n as u32).to_be_bytes();
        let skip = b.iter().take_while(|&&x| x == 0).count();
        out.push(0x80 | (4 - skip) as u8);
        out.extend_from_slice(&b[skip..]);
    }
}

fn tlv(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut v = vec![tag];
    push_len(&mut v, body.len());
    v.extend_from_slice(body);
    v
}

fn int(n: i64) -> Vec<u8> {
    let b = n.to_be_bytes();
    let mut i = 0;
    while i < 7 && ((b[i] == 0 && b[i + 1] & 0x80 == 0) || (b[i] == 0xFF && b[i + 1] & 0x80 != 0)) {
        i += 1;
    }
    tlv(0x02, &b[i..])
}

fn oid_bytes(oid: &[u32]) -> Vec<u8> {
    let mut v = Vec::new();
    if oid.len() >= 2 {
        v.push((oid[0] * 40 + oid[1]) as u8);
    }
    for &n in oid.iter().skip(2) {
        let mut tmp = vec![(n & 0x7F) as u8];
        let mut x = n >> 7;
        while x > 0 {
            tmp.push(((x & 0x7F) as u8) | 0x80);
            x >>= 7;
        }
        tmp.reverse();
        v.extend(tmp);
    }
    tlv(0x06, &v)
}

pub fn parse_oid(s: &str) -> Vec<u32> {
    s.trim_start_matches('.').split('.').filter_map(|p| p.parse().ok()).collect()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Val {
    Int(i64),
    Str(Vec<u8>),
    Oid(Vec<u32>),
    Null,
    /// noSuchObject / noSuchInstance / endOfMibView.
    End,
}

impl Val {
    fn text(&self) -> String {
        match self {
            Val::Str(b) => String::from_utf8_lossy(b).trim_end_matches('\0').trim().to_string(),
            Val::Int(n) => n.to_string(),
            _ => String::new(),
        }
    }
    fn num(&self) -> Option<i64> {
        if let Val::Int(n) = self {
            Some(*n)
        } else {
            None
        }
    }
}

struct Rd<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Rd<'a> {
    fn tlv(&mut self) -> Result<(u8, &'a [u8]), String> {
        let bad = || "malformed SNMP reply".to_string();
        let tag = *self.b.get(self.p).ok_or_else(bad)?;
        let mut len = *self.b.get(self.p + 1).ok_or_else(bad)? as usize;
        self.p += 2;
        if len & 0x80 != 0 {
            let n = len & 0x7F;
            if n == 0 || n > 4 {
                return Err(bad());
            }
            len = 0;
            for _ in 0..n {
                len = (len << 8) | *self.b.get(self.p).ok_or_else(bad)? as usize;
                self.p += 1;
            }
        }
        let body = self.b.get(self.p..self.p + len).ok_or_else(bad)?;
        self.p += len;
        Ok((tag, body))
    }
}

fn dec_int(b: &[u8]) -> i64 {
    let mut n: i64 = if b.first().is_some_and(|&x| x & 0x80 != 0) { -1 } else { 0 };
    for &x in b {
        n = (n << 8) | x as i64;
    }
    n
}

fn dec_uint(b: &[u8]) -> i64 {
    b.iter().fold(0i64, |n, &x| (n << 8) | x as i64)
}

fn dec_oid(b: &[u8]) -> Vec<u32> {
    let mut v = Vec::new();
    if let Some(&f) = b.first() {
        v.push((f / 40) as u32);
        v.push((f % 40) as u32);
    }
    let mut n: u32 = 0;
    for &x in b.iter().skip(1) {
        n = (n << 7) | (x & 0x7F) as u32;
        if x & 0x80 == 0 {
            v.push(n);
            n = 0;
        }
    }
    v
}

fn dec_val(tag: u8, b: &[u8]) -> Val {
    match tag {
        0x02 => Val::Int(dec_int(b)),
        0x04 | 0x40 => Val::Str(b.to_vec()),
        0x06 => Val::Oid(dec_oid(b)),
        0x41 | 0x42 | 0x43 | 0x46 => Val::Int(dec_uint(b)),
        0x05 => Val::Null,
        _ => Val::End,
    }
}

const GET: u8 = 0xA0;
const GETNEXT: u8 = 0xA1;
const SET: u8 = 0xA3;
const GETBULK: u8 = 0xA5;

fn build(version: i64, community: &str, pdu: u8, id: i32, a: i64, b: i64, vbs: &[(Vec<u32>, Option<i64>)]) -> Vec<u8> {
    let mut list = Vec::new();
    for (oid, val) in vbs {
        let mut vb = oid_bytes(oid);
        vb.extend(match val {
            Some(n) => int(*n),
            None => vec![0x05, 0x00],
        });
        list.extend(tlv(0x30, &vb));
    }
    let mut p = int(id as i64);
    p.extend(int(a));
    p.extend(int(b));
    p.extend(tlv(0x30, &list));
    let mut m = int(version);
    m.extend(tlv(0x04, community.as_bytes()));
    m.extend(tlv(pdu, &p));
    tlv(0x30, &m)
}

struct Reply {
    id: i32,
    error: i64,
    vbs: Vec<(Vec<u32>, Val)>,
}

fn parse(buf: &[u8]) -> Result<Reply, String> {
    let mut r = Rd { b: buf, p: 0 };
    let (_, msg) = r.tlv()?;
    let mut m = Rd { b: msg, p: 0 };
    m.tlv()?; // version
    m.tlv()?; // community
    let (_, pdu) = m.tlv()?;
    let mut p = Rd { b: pdu, p: 0 };
    let id = dec_int(p.tlv()?.1) as i32;
    let error = dec_int(p.tlv()?.1);
    p.tlv()?; // error index
    let (_, list) = p.tlv()?;
    let mut l = Rd { b: list, p: 0 };
    let mut vbs = Vec::new();
    while l.p < list.len() {
        let (_, vb) = l.tlv()?;
        let mut v = Rd { b: vb, p: 0 };
        let (_, oid) = v.tlv()?;
        let (tag, val) = v.tlv()?;
        vbs.push((dec_oid(oid), dec_val(tag, val)));
    }
    Ok(Reply { id, error, vbs })
}

fn snmp_error(code: i64) -> String {
    match code {
        1 => "tooBig".into(),
        2 => "noSuchName (object not supported)".into(),
        3 => "badValue".into(),
        4 | 6 | 16 | 17 => "the switch refused to write (wrong write community, or SNMP write is off)".into(),
        5 => "genErr (the switch could not do it)".into(),
        n => format!("SNMP error {n}"),
    }
}

// ---------- client ----------

static REQ_ID: AtomicI32 = AtomicI32::new(0x4c45_0000);

struct Snmp {
    sock: UdpSocket,
    version: i64,
    community: String,
}

impl Snmp {
    async fn new(host: &str, community: &str, version: &str) -> Result<Snmp, String> {
        let ip: IpAddr = crate::resolve_host(&crate::clean_host(host), crate::Family::default()).await?;
        let bind: SocketAddr = if ip.is_ipv4() { "0.0.0.0:0".parse().unwrap() } else { "[::]:0".parse().unwrap() };
        let sock = UdpSocket::bind(bind).await.map_err(|e| e.to_string())?;
        sock.connect(SocketAddr::new(ip, 161)).await.map_err(|e| e.to_string())?;
        Ok(Snmp { sock, version: if version == "1" { 0 } else { 1 }, community: community.to_string() })
    }

    async fn req(&self, pdu: u8, a: i64, b: i64, vbs: &[(Vec<u32>, Option<i64>)]) -> Result<Vec<(Vec<u32>, Val)>, String> {
        let id = REQ_ID.fetch_add(1, Ordering::Relaxed);
        let pkt = build(self.version, &self.community, pdu, id, a, b, vbs);
        let mut buf = vec![0u8; 65_535];
        for _ in 0..3 {
            self.sock.send(&pkt).await.map_err(|e| e.to_string())?;
            let end = Instant::now() + Duration::from_millis(1500);
            while let Ok(r) = timeout(end.saturating_duration_since(Instant::now()), self.sock.recv(&mut buf)).await {
                let n = r.map_err(|e| e.to_string())?;
                let Ok(rep) = parse(&buf[..n]) else { continue };
                if rep.id != id {
                    continue;
                }
                if rep.error != 0 {
                    return Err(snmp_error(rep.error));
                }
                return Ok(rep.vbs);
            }
        }
        Err("No SNMP answer: check the switch address, that SNMP is on, the community and the version (v2c/v1).".into())
    }

    async fn get(&self, oid: &str) -> Result<Val, String> {
        let r = self.req(GET, 0, 0, &[(parse_oid(oid), None)]).await?;
        Ok(r.into_iter().next().map(|x| x.1).unwrap_or(Val::End))
    }

    /// All (suffix, value) rows under `prefix`.
    async fn walk(&self, prefix: &str) -> Result<Vec<(Vec<u32>, Val)>, String> {
        let base = parse_oid(prefix);
        let mut cur = base.clone();
        let mut out = Vec::new();
        for _ in 0..2000 {
            let rows = if self.version == 1 {
                self.req(GETBULK, 0, 30, &[(cur.clone(), None)]).await?
            } else {
                match self.req(GETNEXT, 0, 0, &[(cur.clone(), None)]).await {
                    Ok(r) => r,
                    Err(e) if e.starts_with("noSuchName") => break, // v1 end of MIB
                    Err(e) => return Err(e),
                }
            };
            if rows.is_empty() {
                break;
            }
            let mut done = false;
            for (oid, val) in rows {
                if !oid.starts_with(&base) || val == Val::End || oid <= cur {
                    done = true;
                    break;
                }
                cur = oid.clone();
                out.push((oid[base.len()..].to_vec(), val));
            }
            if done {
                break;
            }
        }
        Ok(out)
    }
}

// ---------- commands ----------

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SnmpLogin {
    switch: String,
    community: String,
    /// "2c" (default) or "1".
    #[serde(default)]
    version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    id: String,
    name: String,
    running: bool,
    disabled: bool,
    comment: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ports {
    identity: String,
    ports: Vec<Port>,
    found: Option<String>,
    mac: Option<String>,
    own: Option<String>,
}

const IF_DESCR: &str = "1.3.6.1.2.1.2.2.1.2";
const IF_TYPE: &str = "1.3.6.1.2.1.2.2.1.3";
const IF_ADMIN: &str = "1.3.6.1.2.1.2.2.1.7";
const IF_OPER: &str = "1.3.6.1.2.1.2.2.1.8";
const IF_NAME: &str = "1.3.6.1.2.1.31.1.1.1.1";
const IF_ALIAS: &str = "1.3.6.1.2.1.31.1.1.1.18";
const BASE_PORT_IFINDEX: &str = "1.3.6.1.2.1.17.1.4.1.2";
const DOT1Q_FDB_PORT: &str = "1.3.6.1.2.1.17.7.1.2.2.1.2";
const DOT1D_FDB_PORT: &str = "1.3.6.1.2.1.17.4.3.1.2";
const IP_NET_TO_MEDIA: &str = "1.3.6.1.2.1.4.22.1.2";

fn by_index(rows: Vec<(Vec<u32>, Val)>) -> HashMap<u32, Val> {
    rows.into_iter().filter_map(|(s, v)| Some((*s.first()?, v))).collect()
}

fn fmt_mac(m: &[u8]) -> String {
    m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

/// MAC of a host: our own ARP cache first (nudged with a UDP packet), then the switch's ARP table.
async fn mac_of(s: &Snmp, ip: IpAddr) -> Option<[u8; 6]> {
    let IpAddr::V4(v4) = ip else { return None };
    if let Ok(u) = UdpSocket::bind("0.0.0.0:0").await {
        let _ = u.send_to(b"exo", SocketAddr::new(ip, 9)).await;
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    #[cfg(windows)]
    if let Some(m) = crate::lanscan::arp_request(v4).await {
        return Some(m);
    }
    #[cfg(not(windows))]
    if let Some((_, m)) = crate::lanscan::read_arp_table().await.into_iter().find(|(a, _)| *a == v4) {
        return Some(m);
    }
    let o = v4.octets().map(|x| x as u32);
    s.walk(IP_NET_TO_MEDIA).await.ok()?.into_iter().find_map(|(suf, v)| match v {
        Val::Str(b) if suf.len() >= 5 && suf[suf.len() - 4..] == o && b.len() == 6 => Some([b[0], b[1], b[2], b[3], b[4], b[5]]),
        _ => None,
    })
}

/// Our own MAC on the interface that reaches `ip`.
async fn own_mac(ip: IpAddr) -> Option<[u8; 6]> {
    let bind: SocketAddr = if ip.is_ipv4() { "0.0.0.0:0".parse().ok()? } else { "[::]:0".parse().ok()? };
    let u = UdpSocket::bind(bind).await.ok()?;
    u.connect(SocketAddr::new(ip, 9)).await.ok()?;
    let me = u.local_addr().ok()?.ip();
    netdev::get_interfaces().into_iter().find_map(|i| {
        let has = i.ipv4.iter().any(|n| IpAddr::V4(n.addr()) == me) || i.ipv6.iter().any(|n| IpAddr::V6(n.addr()) == me);
        if has {
            i.mac_addr.map(|m| m.octets())
        } else {
            None
        }
    })
}

/// ifIndex of the port a MAC was learned on.
fn port_for(mac: &[u8; 6], fdb: &[(Vec<u32>, Val)], bport_if: &HashMap<u32, Val>) -> Option<u32> {
    let m: Vec<u32> = mac.iter().map(|&b| b as u32).collect();
    let bport = fdb
        .iter()
        .find(|(suf, v)| suf.len() >= 6 && suf[suf.len() - 6..] == m[..] && v.num().is_some_and(|n| n > 0))
        .and_then(|(_, v)| v.num())? as u32;
    Some(bport_if.get(&bport).and_then(|v| v.num()).map(|n| n as u32).unwrap_or(bport))
}

#[tauri::command]
pub async fn snmp_ports(login: SnmpLogin, target: String) -> Result<Ports, String> {
    let s = Snmp::new(&login.switch, &login.community, &login.version).await?;
    let name = s.get("1.3.6.1.2.1.1.5.0").await?.text();
    let descr = s.get("1.3.6.1.2.1.1.1.0").await.map(|v| v.text()).unwrap_or_default();
    let identity = [name, descr.lines().next().unwrap_or("").chars().take(60).collect()]
        .into_iter()
        .filter(|x: &String| !x.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");

    let types = by_index(s.walk(IF_TYPE).await?);
    let descrs = by_index(s.walk(IF_DESCR).await?);
    let names = by_index(s.walk(IF_NAME).await.unwrap_or_default());
    let aliases = by_index(s.walk(IF_ALIAS).await.unwrap_or_default());
    let oper = by_index(s.walk(IF_OPER).await?);
    let admin = by_index(s.walk(IF_ADMIN).await?);
    // Ethernet-like ports (ethernetCsmacd, fastEther, fastEtherFX, gigabitEthernet); else all but loopback.
    let ether = |t: i64| matches!(t, 6 | 62 | 69 | 117);
    let any_ether = types.values().any(|v| v.num().is_some_and(ether));
    let mut idx: Vec<u32> = types
        .iter()
        .filter(|(_, v)| {
            let t = v.num().unwrap_or(0);
            if any_ether {
                ether(t)
            } else {
                t != 24
            }
        })
        .map(|(k, _)| *k)
        .collect();
    idx.sort_unstable();
    let ports = idx
        .iter()
        .map(|i| {
            let n = names.get(i).map(|v| v.text()).filter(|x| !x.is_empty());
            Port {
                id: i.to_string(),
                name: n.unwrap_or_else(|| descrs.get(i).map(|v| v.text()).unwrap_or_else(|| format!("if{i}"))),
                running: oper.get(i).and_then(|v| v.num()) == Some(1),
                disabled: admin.get(i).and_then(|v| v.num()) == Some(2),
                comment: aliases.get(i).map(|v| v.text()).unwrap_or_default(),
            }
        })
        .collect();

    let bport_if = by_index(s.walk(BASE_PORT_IFINDEX).await.unwrap_or_default());
    let mut fdb = s.walk(DOT1Q_FDB_PORT).await.unwrap_or_default();
    if fdb.is_empty() {
        fdb = s.walk(DOT1D_FDB_PORT).await.unwrap_or_default();
    }

    let switch_ip = crate::resolve_host(&crate::clean_host(&login.switch), crate::Family::default()).await?;
    let own = own_mac(switch_ip).await.and_then(|m| port_for(&m, &fdb, &bport_if)).map(|i| i.to_string());

    let target = crate::clean_host(&target);
    let (found, mac) = if target.is_empty() {
        (None, None)
    } else {
        let ip = crate::resolve_host(&target, crate::Family::default()).await?;
        match mac_of(&s, ip).await {
            Some(m) => (port_for(&m, &fdb, &bport_if).map(|i| i.to_string()), Some(fmt_mac(&m))),
            None => (None, None),
        }
    };
    Ok(Ports { identity, ports, found, mac, own })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnmpBlinkOpts {
    login: SnmpLogin,
    /// ifIndex.
    port: String,
    #[serde(default)]
    port_name: String,
    steps: Vec<u32>,
    #[serde(default)]
    repeat: bool,
    #[serde(default)]
    own: Option<String>,
}

#[tauri::command]
pub async fn snmp_blink(
    jobs: tauri::State<'_, Jobs>,
    job_id: u32,
    opts: SnmpBlinkOpts,
    on_event: Channel<LedEvent>,
) -> Result<(), String> {
    let cancel = jobs.start(job_id);
    let result = toggle(&opts, &on_event, &cancel).await;
    jobs.finish(job_id);
    let _ = on_event.send(LedEvent::Led { on: false, step: 0, cycle: 0 });
    let _ = on_event.send(LedEvent::Done);
    result
}

/// Switch a port back on (used on app exit).
pub(crate) async fn enable_port(login: &SnmpLogin, oid: &[u32]) -> Result<(), String> {
    let s = Snmp::new(&login.switch, &login.community, &login.version).await?;
    set_admin(&s, oid, true).await
}

async fn set_admin(s: &Snmp, oid: &[u32], up: bool) -> Result<(), String> {
    s.req(SET, 0, 0, &[(oid.to_vec(), Some(if up { 1 } else { 2 }))]).await.map(|_| ())
}

async fn toggle(o: &SnmpBlinkOpts, tx: &Channel<LedEvent>, cancel: &AtomicBool) -> Result<(), String> {
    let label = if o.port_name.is_empty() { format!("ifIndex {}", o.port) } else { o.port_name.clone() };
    if o.own.as_deref() == Some(o.port.as_str()) {
        return Err(format!("{label} is the port this computer reaches the switch through; turning it off would cut you off."));
    }
    let idx: u32 = o.port.parse().map_err(|_| "Pick a port first.".to_string())?;
    let steps: Vec<u64> = o.steps.iter().map(|&s| (s as u64).clamp(3000, 120_000)).collect();
    if steps.is_empty() {
        return Err("The pattern is empty.".into());
    }
    let s = Snmp::new(&o.login.switch, &o.login.community, &o.login.version).await?;
    let oid = parse_oid(&format!("{IF_ADMIN}.{idx}"));
    // Prove we can write before taking anything down: set it to "up" (a no-op on a live port).
    set_admin(&s, &oid, true).await?;
    // If the app quits mid-cycle, the port is switched back on on exit.
    let _guard = crate::restore::track(crate::restore::Pending::Snmp { login: o.login.clone(), oid: oid.clone() });
    let _ = tx.send(LedEvent::Start { ip: format!("{} · {label}", o.login.switch), mode: "snmp".into() });
    let mut result = Ok(());
    let mut cycle = 0u32;
    'outer: loop {
        for (i, &ms) in steps.iter().enumerate() {
            if cancel.load(Ordering::Relaxed) || crate::restore::exiting() {
                break 'outer;
            }
            let on = i % 2 == 0;
            if let Err(e) = set_admin(&s, &oid, on).await {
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
    // Always leave the port up.
    for _ in 0..3 {
        if set_admin(&s, &oid, true).await.is_ok() {
            return result;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(format!("Could not switch {label} back on: enable it on the switch."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_packet_matches_net_snmp() {
        // snmpget -v2c -c public <host> 1.3.6.1.2.1.1.5.0, request-id 0x12345678
        let p = build(1, "public", GET, 0x12345678, 0, 0, &[(parse_oid("1.3.6.1.2.1.1.5.0"), None)]);
        let want = [
            0x30, 0x29, 0x02, 0x01, 0x01, 0x04, 0x06, b'p', b'u', b'b', b'l', b'i', b'c', 0xA0, 0x1C, 0x02, 0x04, 0x12, 0x34,
            0x56, 0x78, 0x02, 0x01, 0x00, 0x02, 0x01, 0x00, 0x30, 0x0E, 0x30, 0x0C, 0x06, 0x08, 0x2B, 0x06, 0x01, 0x02, 0x01,
            0x01, 0x05, 0x00, 0x05, 0x00,
        ];
        assert_eq!(p, want);
    }

    #[test]
    fn ints_and_oids_roundtrip() {
        for n in [0i64, 1, 127, 128, 255, 256, -1, -129, 0x7FFF_FFFF] {
            let b = int(n);
            assert_eq!(dec_int(&b[2..]), n, "{n}");
        }
        let o = parse_oid("1.3.6.1.2.1.17.7.1.2.2.1.2.1.0.224.76.81.43.128");
        assert_eq!(dec_oid(&oid_bytes(&o)[2..]), o);
    }

    #[test]
    fn parses_response() {
        // A response with sysName = "sw1" and an ifAdminStatus integer.
        let mut list = Vec::new();
        let mut vb = oid_bytes(&parse_oid("1.3.6.1.2.1.1.5.0"));
        vb.extend(tlv(0x04, b"sw1"));
        list.extend(tlv(0x30, &vb));
        let mut vb = oid_bytes(&parse_oid("1.3.6.1.2.1.2.2.1.7.3"));
        vb.extend(int(2));
        list.extend(tlv(0x30, &vb));
        let mut p = int(7);
        p.extend(int(0));
        p.extend(int(0));
        p.extend(tlv(0x30, &list));
        let mut m = int(1);
        m.extend(tlv(0x04, b"public"));
        m.extend(tlv(0xA2, &p));
        let r = parse(&tlv(0x30, &m)).unwrap();
        assert_eq!(r.id, 7);
        assert_eq!(r.vbs[0].1.text(), "sw1");
        assert_eq!(r.vbs[1].1, Val::Int(2));
    }

    #[test]
    fn finds_port_in_fdb() {
        let mac = [0x00, 0xe0, 0x4c, 0x51, 0x2b, 0x80];
        let mut suf = vec![1u32];
        suf.extend(mac.iter().map(|&b| b as u32));
        let fdb = vec![(suf, Val::Int(5))];
        let bport: HashMap<u32, Val> = [(5u32, Val::Int(10105))].into_iter().collect();
        assert_eq!(port_for(&mac, &fdb, &bport), Some(10105));
    }
}
