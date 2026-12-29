//! Network integration tests (need internet). Run: cargo test --lib -- --nocapture
use serde_json::json;

#[tokio::test]
async fn dns_a_and_mx() {
    for (name, t, srv) in [("example.com", "A", "cloudflare"), ("gmail.com", "MX", "system"), ("1.1.1.1", "PTR", "google"), ("google.com", "TXT", "8.8.8.8")] {
        let opts = serde_json::from_value(json!({"name": name, "recordType": t, "server": srv})).unwrap();
        let r = crate::dns::dns_lookup(opts).await.expect("dns");
        let v = serde_json::to_value(&r).unwrap();
        println!("{name} {t} @{srv}: {} records, {:.1} ms, first={}", v["records"].as_array().unwrap().len(), v["elapsedMs"].as_f64().unwrap(), v["records"][0]["data"]);
        assert!(!v["records"].as_array().unwrap().is_empty());
    }
}

#[tokio::test]
async fn whois_domain_ip_asn() {
    for q in ["github.com", "nic.ua", "8.8.8.8", "AS13335", "193.0.6.139"] {
        let steps = crate::whois::whois(q.into()).await.expect("whois");
        let v = serde_json::to_value(&steps).unwrap();
        let servers: Vec<_> = v.as_array().unwrap().iter().map(|s| s["server"].as_str().unwrap().to_string()).collect();
        println!("{q}: {servers:?} last len={}", v.as_array().unwrap().last().unwrap()["response"].as_str().unwrap().len());
        assert!(servers.len() >= 2);
    }
}

#[tokio::test]
async fn geo_batch() {
    let cache = crate::geo::GeoCache::default();
    let ips = ["8.8.8.8".parse().unwrap(), "192.168.1.1".parse().unwrap(), "1.1.1.1".parse().unwrap()];
    let r = cache.lookup(&ips).await;
    for (ip, g) in &r {
        println!("{ip}: {} {} {} {:?}", g.city, g.country_code, g.asn, g.special);
    }
    assert_eq!(r.len(), 3);
}

#[tokio::test]
async fn icmp_ping_socket() {
    let c = surge_ping::Client::new(&surge_ping::Config::default()).expect("icmp socket");
    let mut p = c.pinger("1.1.1.1".parse().unwrap(), surge_ping::PingIdentifier(7)).await;
    p.timeout(std::time::Duration::from_secs(2));
    let (pkt, rtt) = p.ping(surge_ping::PingSequence(0), &[0u8; 56]).await.expect("ping");
    println!("ping ok {rtt:?} {:?}", matches!(pkt, surge_ping::IcmpPacket::V4(_)));
}

#[tokio::test]
async fn ipconfig_dump() {
    let c = crate::ipconfig::ip_config().await.unwrap();
    let v = serde_json::to_value(&c).unwrap();
    println!("host={} default={} gw={} dns={}", v["hostname"], v["defaultInterface"], v["gateway"], v["dnsServers"]);
    for i in v["interfaces"].as_array().unwrap().iter().take(4) {
        println!("  {} {} mac={} v4={} mtu={} up={} state={}", i["name"], i["kind"], i["mac"], i["ipv4"], i["mtu"], i["up"], i["state"]);
    }
}

#[tokio::test]
async fn dns_server_by_name() {
    for (name, t) in [("exocrm.top", "NS"), ("exocrm.top", "A"), ("exokey.top", "SOA")] {
        let opts: crate::dns::DnsOpts = serde_json::from_value(serde_json::json!({
            "name": name, "recordType": t, "server": "hydrogen.ns.hetzner.com", "tcp": false
        }))
        .unwrap();
        match crate::dns::dns_lookup(opts).await {
            Ok(r) => {
                let v = serde_json::to_value(&r).unwrap();
                println!("{name} {t} @{}: {}", v["server"], v["records"]);
            }
            Err(e) => println!("{name} {t}: ERROR {e}"),
        }
    }
}

#[tokio::test]
async fn hosts_through_a_chosen_dns_server() {
    use crate::{resolve_host_via, Family};
    for server in ["", "1.1.1.1", "8.8.8.8:53", "dns.google"] {
        let ip = resolve_host_via("one.one.one.one", Family::V4, server).await.expect(server);
        assert!(["1.1.1.1", "1.0.0.1"].contains(&ip.to_string().as_str()), "{server}: {ip}");
    }
    assert!(resolve_host_via("one.one.one.one", Family::V6, "1.1.1.1").await.unwrap().is_ipv6());
    // An address needs no server, not even a wrong one.
    assert_eq!(resolve_host_via("9.9.9.9", Family::Any, "nonsense.invalid").await.unwrap().to_string(), "9.9.9.9");
    // The domain's own server gives the address; a server of other domains refuses, and says so.
    assert!(resolve_host_via("example.com", Family::V4, "hera.ns.cloudflare.com").await.is_ok());
    let e = resolve_host_via("google.com", Family::V4, "hydrogen.ns.hetzner.com").await.unwrap_err();
    println!("{e}");
    assert!(e.contains("refused"), "{e}");
}

#[tokio::test]
async fn common_names_of_a_domain() {
    let ask = |name: &'static str, server: &'static str| async move {
        let r = crate::dns::dns_common_names(name.into(), server.into(), false).await?;
        Ok::<_, String>(serde_json::to_value(&r).unwrap())
    };
    let (own, public, any, refused, ip) = tokio::join!(
        ask("exokey.top", "hydrogen.ns.hetzner.com"),
        ask("github.com", "1.1.1.1"),
        ask("github.io", "8.8.8.8"),
        ask("google.com", "hydrogen.ns.hetzner.com"),
        ask("1.1.1.1", ""),
    );
    for v in [own.unwrap(), public.unwrap()] {
        println!("{} ms, failed {} of {}, wildcard {}", v["elapsedMs"], v["failed"], v["checked"], v["wildcard"]);
        let rec = v["records"].as_array().unwrap();
        for r in rec {
            println!("  {} {} {:.60}", r["name"].as_str().unwrap(), r["recordType"].as_str().unwrap(), r["data"].as_str().unwrap());
        }
        assert!(rec.iter().any(|r| r["name"].as_str().unwrap().starts_with("www.")));
    }
    let any = any.unwrap();
    println!("github.io: {} records, wildcard {}", any["records"].as_array().unwrap().len(), any["wildcard"]);
    assert_eq!(any["wildcard"], true);
    assert!(refused.unwrap_err().contains("refused"));
    assert!(ip.is_err());
}

/// Some routers answer with more than 512 bytes whatever was asked, and list records twice.
#[tokio::test]
async fn long_and_repeated_dns_answers() {
    use hickory_proto::op::{Message, MessageType};
    use hickory_proto::rr::{rdata::TXT, RData, Record};
    let sock = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let server = sock.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        let mut buf = [0u8; 4096];
        while let Ok((n, from)) = sock.recv_from(&mut buf).await {
            let mut m = Message::from_vec(&buf[..n]).unwrap();
            let name = m.queries()[0].name().clone();
            m.set_message_type(MessageType::Response);
            for _ in 0..2 {
                m.add_answer(Record::from_rdata(name.clone(), 60, RData::TXT(TXT::new(vec!["k".repeat(250), "p".repeat(250)]))));
            }
            let out = m.to_vec().unwrap();
            assert!(out.len() > 512);
            sock.send_to(&out, from).await.unwrap();
        }
    });
    let opts = serde_json::from_value(serde_json::json!({ "name": "dkim._domainkey.example.com", "recordType": "TXT", "server": server })).unwrap();
    let t = std::time::Instant::now();
    let r = serde_json::to_value(crate::dns::dns_lookup(opts).await.unwrap()).unwrap();
    assert_eq!(r["records"].as_array().unwrap().len(), 1);
    assert!(t.elapsed().as_secs() < 2, "{:?}", t.elapsed());
}
