//! Traceroute without raw sockets, for iPhone and iPad (trippy does not build for iOS).
//!
//! Apple systems let any app open an unprivileged ICMP socket (`SOCK_DGRAM` + `IPPROTO_ICMP`),
//! the same kind ping uses. Echo requests go out with TTL 1, 2, 3…; each router on the way
//! answers "time exceeded" with the start of our request inside, and the target answers the
//! echo itself. The kernel hands both kinds of answer to this socket.

use std::io;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

use socket2::{Domain, Protocol, SockRef, Socket, Type};

/// Per TTL: `None` = sent but no answer. The bool: the target itself answered.
pub type Round = (Vec<(u8, Option<(IpAddr, f64)>)>, bool);

/// Gap between probes: routers rate-limit "time exceeded", so the probes are spread out a little.
const GAP: Duration = Duration::from_millis(8);

fn checksum(b: &[u8]) -> u16 {
    let mut sum: u32 = b.chunks(2).map(|c| u32::from(c[0]) << 8 | u32::from(*c.get(1).unwrap_or(&0))).sum();
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

fn echo_request(v6: bool, ident: u16, seq: u16) -> Vec<u8> {
    let mut p = vec![if v6 { 128 } else { 8 }, 0, 0, 0];
    p.extend_from_slice(&ident.to_be_bytes());
    p.extend_from_slice(&seq.to_be_bytes());
    p.extend_from_slice(b"ExoIPtools traceroute..."); // 24 bytes of payload
    if !v6 {
        // ICMPv6 checksums are filled in by the kernel (they cover the IPv6 pseudo-header).
        let c = checksum(&p);
        p[2..4].copy_from_slice(&c.to_be_bytes());
    }
    p
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*b.get(at)?, *b.get(at + 1)?]))
}

/// Skip an IPv4 header if the packet starts with one (Apple's ICMP sockets include it).
fn strip_ipv4(b: &[u8]) -> Option<&[u8]> {
    if b.first()? >> 4 == 4 {
        b.get(usize::from(b[0] & 0x0f) * 4..)
    } else {
        Some(b)
    }
}

/// What a received packet answers: (identifier, sequence, from the target itself?).
/// `None` for packets that are not an answer to an echo request.
pub fn parse(v6: bool, packet: &[u8]) -> Option<(u16, u16, bool)> {
    if v6 {
        match *packet.first()? {
            // Echo reply.
            129 => Some((be16(packet, 4)?, be16(packet, 6)?, true)),
            // Destination unreachable (1) or time exceeded (3): our IPv6 header + echo request inside.
            t @ (1 | 3) => {
                let inner = packet.get(8..)?;
                if *inner.get(6)? != 58 || *inner.get(40)? != 128 {
                    return None;
                }
                Some((be16(inner, 44)?, be16(inner, 46)?, t == 1))
            }
            _ => None,
        }
    } else {
        let icmp = strip_ipv4(packet)?;
        match *icmp.first()? {
            0 => Some((be16(icmp, 4)?, be16(icmp, 6)?, true)),
            // Destination unreachable (3) or time exceeded (11).
            t @ (3 | 11) => {
                let inner = icmp.get(8..)?;
                let req = inner.get(usize::from(*inner.first()? & 0x0f) * 4..)?;
                if *req.first()? != 8 {
                    return None;
                }
                Some((be16(req, 4)?, be16(req, 6)?, t == 3))
            }
            _ => None,
        }
    }
}

/// One round towards `target`: a probe for every TTL up to `max_ttl` (fewer once the target answers),
/// then answers are collected until `timeout` after the last probe.
pub fn round(target: IpAddr, max_ttl: u8, ident: u16, timeout: Duration) -> io::Result<Round> {
    let v6 = target.is_ipv6();
    let (domain, proto) = if v6 { (Domain::IPV6, Protocol::ICMPV6) } else { (Domain::IPV4, Protocol::ICMPV4) };
    let sock: UdpSocket = Socket::new(domain, Type::DGRAM, Some(proto))?.into();
    sock.set_read_timeout(Some(Duration::from_millis(5)))?;
    let to = SocketAddr::new(target, 0);
    let max_ttl = max_ttl.clamp(1, 64);

    // The sequence number carries the TTL; the identifier tells this round apart from others.
    let mut sent: Vec<Option<Instant>> = vec![None; usize::from(max_ttl) + 1];
    let mut got: Vec<Option<(IpAddr, f64)>> = vec![None; usize::from(max_ttl) + 1];
    let mut reached: Option<u8> = None;
    let mut next_ttl = 1u8;
    let mut last_send = Instant::now();
    let mut buf = [0u8; 1500];

    loop {
        let limit = reached.unwrap_or(max_ttl);
        if next_ttl <= limit && last_send.elapsed() >= GAP {
            let s = SockRef::from(&sock);
            if v6 {
                s.set_unicast_hops_v6(u32::from(next_ttl))?;
            } else {
                s.set_ttl_v4(u32::from(next_ttl))?;
            }
            sock.send_to(&echo_request(v6, ident, u16::from(next_ttl)), to)?;
            last_send = Instant::now();
            sent[usize::from(next_ttl)] = Some(last_send);
            next_ttl += 1;
        }
        let all_sent = next_ttl > limit;
        let all_answered = (1..=limit).all(|t| got[usize::from(t)].is_some());
        if all_sent && (all_answered || last_send.elapsed() >= timeout) {
            break;
        }

        let (n, from) = match sock.recv_from(&mut buf) {
            Ok(r) => r,
            Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => continue,
            Err(e) => return Err(e),
        };
        let now = Instant::now();
        let Some((id, seq, final_answer)) = parse(v6, &buf[..n]) else { continue };
        if id != ident || seq == 0 || seq > u16::from(max_ttl) {
            continue;
        }
        let ttl = seq as u8;
        let (Some(t0), None) = (sent[usize::from(ttl)], got[usize::from(ttl)]) else { continue };
        let ip = from.ip();
        got[usize::from(ttl)] = Some((ip, now.duration_since(t0).as_secs_f64() * 1000.0));
        if final_answer && ip == target {
            reached = Some(reached.map_or(ttl, |r| r.min(ttl)));
        }
    }

    let last = reached.unwrap_or_else(|| (1..=max_ttl).rev().find(|t| got[usize::from(*t)].is_some()).unwrap_or(0));
    let hops = (1..=last).map(|t| (t, got[usize::from(t)])).collect();
    Ok((hops, reached.is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_answers() {
        // IPv4 time exceeded from a router, with our echo request (id 0x1234, seq 5) inside.
        let mut te = vec![0x45, 0, 0, 56, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 0, 1, 10, 0, 0, 2];
        te.extend_from_slice(&[11, 0, 0, 0, 0, 0, 0, 0]);
        te.extend_from_slice(&[0x45, 0, 0, 52, 0, 0, 0, 0, 1, 1, 0, 0, 10, 0, 0, 2, 1, 1, 1, 1]);
        te.extend_from_slice(&[8, 0, 0, 0, 0x12, 0x34, 0, 5]);
        assert_eq!(parse(false, &te), Some((0x1234, 5, false)));
        // Echo reply from the target, without and with an IPv4 header.
        let reply = [0, 0, 0, 0, 0x12, 0x34, 0, 9];
        assert_eq!(parse(false, &reply), Some((0x1234, 9, true)));
        let mut with_ip = vec![0x45, 0, 0, 28, 0, 0, 0, 0, 64, 1, 0, 0, 1, 1, 1, 1, 10, 0, 0, 2];
        with_ip.extend_from_slice(&reply);
        assert_eq!(parse(false, &with_ip), Some((0x1234, 9, true)));
        // Someone else's echo request is not an answer.
        assert_eq!(parse(false, &[8, 0, 0, 0, 0x12, 0x34, 0, 9]), None);
        // IPv6 time exceeded: 8 bytes ICMPv6, 40 bytes IPv6 header (next header 58), our echo request.
        let mut te6 = vec![3, 0, 0, 0, 0, 0, 0, 0];
        let mut ip6 = vec![0x60, 0, 0, 0, 0, 32, 58, 1];
        ip6.extend_from_slice(&[0; 32]);
        te6.extend_from_slice(&ip6);
        te6.extend_from_slice(&[128, 0, 0, 0, 0xab, 0xcd, 0, 3]);
        assert_eq!(parse(true, &te6), Some((0xabcd, 3, false)));
        assert_eq!(parse(true, &[129, 0, 0, 0, 0xab, 0xcd, 0, 7]), Some((0xabcd, 7, true)));
        assert_eq!(checksum(&echo_request(false, 1, 1)), 0);
    }

    /// Needs the network: the route to 1.1.1.1 through real routers.
    #[test]
    #[ignore]
    fn live_round() {
        let (hops, reached) = round("1.1.1.1".parse().unwrap(), 30, 0x4a21, Duration::from_secs(2)).unwrap();
        for h in &hops {
            println!("{h:?}");
        }
        println!("reached={reached}");
        assert!(reached && hops.len() >= 2 && hops[0].1.is_some());
    }

    /// Needs IPv6 internet.
    #[test]
    #[ignore]
    fn live_round_v6() {
        let (hops, reached) = round("2606:4700:4700::1111".parse().unwrap(), 30, 0x4a22, Duration::from_secs(2)).unwrap();
        for h in &hops {
            println!("{h:?}");
        }
        assert!(reached && hops.len() >= 2);
    }
}
