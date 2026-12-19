//! ICMP echo on Windows without administrator rights.
//!
//! Raw sockets need an elevated process there, and the firewall drops the routers' "time exceeded"
//! answers to them even then. `IcmpSendEcho2` / `Icmp6SendEcho2` are what ping.exe and tracert.exe
//! use: any process may call them, and they report the router that answered.

use std::io;
use std::mem::size_of;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::ptr::{null, null_mut};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    Icmp6CreateFile, Icmp6ParseReplies, Icmp6SendEcho2, IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho2,
    ICMPV6_ECHO_REPLY_LH, ICMP_ECHO_REPLY, IP_HOP_LIMIT_EXCEEDED, IP_OPTION_INFORMATION, IP_REQ_TIMED_OUT, IP_SUCCESS,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET6, SOCKADDR_IN6};

/// Per TTL: `None` = sent but no answer. The bool: the target itself answered.
pub type Round = (Vec<(u8, Option<(IpAddr, f64)>)>, bool);

/// Gap between probes: routers rate-limit "time exceeded", so the probes are spread out a little.
const GAP: Duration = Duration::from_millis(8);
/// Once the target has answered, silent or slower hops get this much longer.
const GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone)]
pub struct Echo {
    /// Who answered: the target, or a router on the way.
    pub from: IpAddr,
    /// An `IP_STATUS`: `IP_SUCCESS` for an echo reply.
    status: u32,
    pub rtt_ms: f64,
    /// TTL of the reply (IPv4 only).
    pub ttl: Option<u8>,
}

impl Echo {
    /// An echo reply; otherwise the reason a router gave.
    pub fn ok(&self) -> Result<(), String> {
        if self.status == IP_SUCCESS { Ok(()) } else { Err(describe(self.status)) }
    }
}

fn describe(status: u32) -> String {
    match status {
        11002 => "Destination network unreachable".into(),
        11003 => "Destination host unreachable".into(),
        11004 => "Destination prohibited or protocol unreachable".into(),
        11005 => "Destination port unreachable".into(),
        11009 => "Packet too big".into(),
        IP_HOP_LIMIT_EXCEEDED => "TTL expired in transit".into(),
        11050 => "General failure: no route to this address".into(),
        11001..=11050 => format!("ICMP error {status}"),
        _ => io::Error::from_raw_os_error(status as i32).to_string(),
    }
}

/// One echo request; blocks until the answer or the timeout (`Ok(None)`).
pub fn echo(target: IpAddr, ttl: u8, payload: &[u8], timeout: Duration) -> io::Result<Option<Echo>> {
    let options = IP_OPTION_INFORMATION { Ttl: ttl, ..Default::default() };
    let ms = timeout.as_millis().clamp(1, 60_000) as u32;
    let len = payload.len().min(65_500) as u16;
    // Room for the reply, the echoed data, an ICMP error (8) and an IO_STATUS_BLOCK (16).
    // u64 keeps the buffer aligned for the reply structures.
    let bytes = size_of::<ICMP_ECHO_REPLY>().max(size_of::<ICMPV6_ECHO_REPLY_LH>()) + usize::from(len) + 8 + 16;
    let mut buf = vec![0u64; bytes.div_ceil(8) + 4];
    let buf_len = (buf.len() * 8) as u32;

    // SAFETY: every pointer is to a live local of the size passed along, the calls are synchronous
    // (no event, no APC), and the handle is closed right after.
    unsafe {
        let handle = if target.is_ipv4() { IcmpCreateFile() } else { Icmp6CreateFile() };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let t0 = Instant::now();
        let n = match target {
            IpAddr::V4(ip) => IcmpSendEcho2(
                handle, null_mut(), None, null(), u32::from_ne_bytes(ip.octets()),
                payload.as_ptr().cast(), len, &options, buf.as_mut_ptr().cast(), buf_len, ms,
            ),
            IpAddr::V6(ip) => {
                let src = SOCKADDR_IN6 { sin6_family: AF_INET6, ..Default::default() };
                let mut dst = src;
                dst.sin6_addr.u.Byte = ip.octets();
                Icmp6SendEcho2(
                    handle, null_mut(), None, null(), &src, &dst,
                    payload.as_ptr().cast(), len, &options, buf.as_mut_ptr().cast(), buf_len, ms,
                )
            }
        };
        let error = if n == 0 { GetLastError() } else { 0 };
        let rtt_ms = t0.elapsed().as_secs_f64() * 1000.0;
        IcmpCloseHandle(handle);
        if n == 0 {
            return if error == IP_REQ_TIMED_OUT { Ok(None) } else { Err(io::Error::other(describe(error))) };
        }
        let echo = if target.is_ipv4() {
            let r = &*buf.as_ptr().cast::<ICMP_ECHO_REPLY>();
            Echo {
                from: IpAddr::V4(Ipv4Addr::from(r.Address.to_ne_bytes())),
                status: r.Status,
                rtt_ms,
                ttl: Some(r.Options.Ttl),
            }
        } else {
            Icmp6ParseReplies(buf.as_mut_ptr().cast(), buf_len);
            let r = &*buf.as_ptr().cast::<ICMPV6_ECHO_REPLY_LH>();
            let words = r.Address.sin6_addr; // packed: copy out, network byte order
            let mut octets = [0u8; 16];
            for (o, w) in octets.chunks_exact_mut(2).zip(words) {
                o.copy_from_slice(&w.to_ne_bytes());
            }
            Echo { from: IpAddr::V6(Ipv6Addr::from(octets)), status: r.Status, rtt_ms, ttl: None }
        };
        Ok(if echo.status == IP_REQ_TIMED_OUT { None } else { Some(echo) })
    }
}

/// `echo` on a small thread of its own, so many can wait at once without filling tokio's pool.
fn spawn(target: IpAddr, ttl: u8, payload: Vec<u8>, timeout: Duration, done: impl FnOnce(io::Result<Option<Echo>>) + Send + 'static) -> io::Result<()> {
    std::thread::Builder::new()
        .stack_size(128 * 1024)
        .spawn(move || done(echo(target, ttl, &payload, timeout)))
        .map(|_| ())
}

/// Ping once: `Ok(None)` is a timeout.
pub async fn ping(target: IpAddr, payload: Vec<u8>, timeout: Duration) -> io::Result<Option<Echo>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    spawn(target, 128, payload, timeout, move |r| {
        let _ = tx.send(r);
    })?;
    rx.await.unwrap_or_else(|_| Err(io::Error::other("ping thread stopped")))
}

/// One round towards `target`: a probe for every TTL up to `max_ttl` (fewer once the target answers).
pub fn round(target: IpAddr, max_ttl: u8, timeout: Duration) -> io::Result<Round> {
    let max_ttl = max_ttl.clamp(1, 64);
    let (tx, rx) = mpsc::channel();
    let mut got: Vec<Option<(IpAddr, f64)>> = vec![None; usize::from(max_ttl) + 1];
    let mut reached: Option<u8> = None;
    let mut error = None;
    let mut sent = 0u8;
    let mut finished = vec![false; usize::from(max_ttl) + 1];
    // The API times out by itself; the margin covers its coarse timer.
    let mut deadline = Instant::now() + timeout + Duration::from_secs(1);

    loop {
        let limit = reached.unwrap_or(max_ttl);
        if sent < limit {
            sent += 1;
            let (tx, ttl) = (tx.clone(), sent);
            spawn(target, ttl, b"ExoIPtools traceroute...".to_vec(), timeout, move |r| {
                let _ = tx.send((ttl, r));
            })?;
            if sent == max_ttl {
                deadline = Instant::now() + timeout + Duration::from_secs(1);
            }
        }
        let limit = reached.unwrap_or(max_ttl);
        if sent >= limit && (1..=limit).all(|t| finished[usize::from(t)]) {
            break;
        }
        let wait = if sent < limit { GAP } else { deadline.saturating_duration_since(Instant::now()) };
        if wait.is_zero() {
            break;
        }
        let Ok((ttl, res)) = rx.recv_timeout(wait) else { continue };
        finished[usize::from(ttl)] = true;
        match res {
            Ok(Some(e)) => {
                got[usize::from(ttl)] = Some((e.from, e.rtt_ms));
                // An echo reply, or the target itself saying "unreachable".
                if e.status == IP_SUCCESS || (e.from == target && e.status != IP_HOP_LIMIT_EXCEEDED) {
                    if reached.is_none() {
                        deadline = deadline.min(Instant::now() + GRACE);
                    }
                    reached = Some(reached.map_or(ttl, |r| r.min(ttl)));
                }
            }
            Ok(None) => {}
            Err(e) => error = Some(e),
        }
    }

    let last = reached.unwrap_or_else(|| (1..=max_ttl).rev().find(|t| got[usize::from(*t)].is_some()).unwrap_or(0));
    if last == 0 {
        if let Some(e) = error {
            return Err(e);
        }
    }
    Ok(((1..=last).map(|t| (t, got[usize::from(t)])).collect(), reached.is_some()))
}
