//! Which operating system does a LAN device run? Put together from what the device shows by itself:
//! Bonjour / UPnP / NetBIOS records, the SSH and web server greetings, a few typical open ports, the
//! ping TTL and the maker of the network card. Nothing is logged in to and nothing is exploited.
//!
//! `sure` is true only when the device named its system; everything else is a guess and is shown as such.
//! When the signs say too little the answer is None ("unknown OS").

use serde::Serialize;
use std::net::Ipv4Addr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Os {
    /// Picks the logo: windows, apple, android, linux, router, nas, tv.
    pub logo: &'static str,
    pub name: String,
    pub sure: bool,
    /// What gave it away, e.g. "SSH: SSH-2.0-OpenSSH_9.6p1 Ubuntu-3".
    pub why: String,
}

/// Signs collected about one device.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Signs {
    /// TTL of its ping reply.
    pub ttl: Option<u8>,
    pub ssh: Option<String>,
    /// `Server:` header and page title of http://ip/.
    pub http_server: Option<String>,
    pub http_title: Option<String>,
    /// `SERVER:` line of its UPnP answer.
    pub upnp_server: Option<String>,
    /// Darwin major version from the Bonjour device-info record.
    pub darwin: Option<u32>,
    /// OS version an AirPlay device reports.
    pub os_version: Option<String>,
    /// Answered NetBIOS; true = with a real MAC (Windows), false = with zeros (Samba).
    pub netbios_mac: Option<bool>,
    pub open: Vec<u16>,
}

/// The rest of what is known about the device.
pub struct Known<'a> {
    pub vendor: &'a str,
    pub hostname: &'a str,
    pub friendly: &'a str,
    pub model: &'a str,
    pub services: &'a [String],
}

/// 443, 8080 and 8443 say nothing about the system: they are for the list's "Web" button.
const PORTS: [u16; 10] = [22, 80, 443, 8080, 8443, 135, 445, 3389, 8291, 62078];
const CONNECT: Duration = Duration::from_millis(1200);
const READ: Duration = Duration::from_millis(1500);

/// Try the typical ports and read the SSH / web greeting.
pub async fn probe(ip: Ipv4Addr) -> Signs {
    let one = |port: u16| async move {
        let mut s = tokio::time::timeout(CONNECT, TcpStream::connect((ip, port))).await.ok()?.ok()?;
        let text = match port {
            22 => read_some(&mut s, 255, |b| b.contains(&b'\n')).await,
            80 => {
                let q = format!("GET / HTTP/1.0\r\nHost: {ip}\r\nConnection: close\r\n\r\n");
                match tokio::time::timeout(READ, s.write_all(q.as_bytes())).await {
                    Ok(Ok(())) => read_some(&mut s, 16 * 1024, |b| b.windows(8).any(|w| w.eq_ignore_ascii_case(b"</title>"))).await,
                    _ => String::new(),
                }
            }
            _ => String::new(),
        };
        Some((port, text))
    };
    let mut out = Signs::default();
    for (port, text) in futures_util::future::join_all(PORTS.map(one)).await.into_iter().flatten() {
        out.open.push(port);
        if port == 22 {
            out.ssh = text.lines().find(|l| l.starts_with("SSH-")).map(clean);
        } else if port == 80 {
            (out.http_server, out.http_title) = parse_http(&text);
        }
    }
    out
}

async fn read_some(s: &mut TcpStream, max: usize, enough: impl Fn(&[u8]) -> bool) -> String {
    let mut buf = Vec::new();
    let _ = tokio::time::timeout(READ, async {
        let mut part = [0u8; 2048];
        while buf.len() < max && !enough(&buf) {
            match s.read(&mut part).await {
                Ok(n) if n > 0 => buf.extend_from_slice(&part[..n]),
                _ => break,
            }
        }
    })
    .await;
    String::from_utf8_lossy(&buf).into_owned()
}

/// Device text for the screen: one line, no control characters, not too long.
fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).take(100).collect::<String>().trim().to_string()
}

fn parse_http(text: &str) -> (Option<String>, Option<String>) {
    let head = text.split("\r\n\r\n").next().unwrap_or("");
    let server = head.lines().skip(1).find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case("server").then(|| clean(v))
    });
    // ASCII lower case keeps byte positions, so the original can be cut at the same places.
    let low = text.to_ascii_lowercase();
    let title = low.find("<title").and_then(|a| {
        let a = a + low[a..].find('>')? + 1;
        let b = a + low[a..].find("</title")?;
        Some(clean(&text[a..b]))
    });
    (server.filter(|s| !s.is_empty()), title.filter(|s| !s.is_empty()))
}

/// Version of macOS by Darwin major version; newer ones than known here give no number.
fn macos_by_darwin(d: u32) -> Option<String> {
    match d {
        10..=19 => Some(format!("10.{}", d - 4)),
        20..=24 => Some((d - 9).to_string()),
        25 => Some("26".into()),
        27 => Some("27".into()),
        _ => None,
    }
}

/// Does `text` contain `word` as a whole word (ignoring case)?
fn has(text: &str, word: &str) -> bool {
    let t = text.to_ascii_lowercase();
    let w = word.to_ascii_lowercase();
    t.match_indices(&w).any(|(i, _)| {
        let edge = |c: Option<char>| !c.is_some_and(|c| c.is_alphanumeric());
        edge(t[..i].chars().next_back()) && edge(t[i + w.len()..].chars().next())
    })
}

fn os(logo: &'static str, name: impl Into<String>, sure: bool, why: String) -> Option<Os> {
    Some(Os { logo, name: name.into(), sure, why })
}

/// The system this program itself runs on.
pub fn this_device() -> Os {
    let (logo, name) = match std::env::consts::OS {
        "macos" => ("apple", "macOS"),
        "ios" => ("apple", "iOS"),
        "windows" => ("windows", "Windows"),
        "android" => ("android", "Android"),
        _ => ("linux", "Linux"),
    };
    Os { logo, name: name.into(), sure: true, why: "this device".into() }
}

pub fn guess(s: &Signs, k: &Known) -> Option<Os> {
    // 1. Apple devices give their model identifier.
    let version = |name: &str| match &s.os_version {
        Some(v) => format!("{name} {v}"),
        None => name.to_string(),
    };
    let model_why = || format!("model: {}", k.model);
    for (prefix, name) in [
        ("MacBook", "macOS"),
        ("Mac mini", "macOS"),
        ("Mac Pro", "macOS"),
        ("Mac Studio", "macOS"),
        ("iMac", "macOS"),
        ("Mac (", "macOS"),
        ("iPhone", "iOS"),
        ("iPad", "iPadOS"),
        ("Apple TV", "tvOS"),
        ("Apple Watch", "watchOS"),
        ("Apple Vision Pro", "visionOS"),
        ("HomePod", "HomePod OS"),
    ] {
        if k.model.starts_with(prefix) {
            let name = match s.darwin.and_then(macos_by_darwin) {
                Some(v) if name == "macOS" && s.os_version.is_none() => format!("macOS {v}"),
                _ => version(name),
            };
            return os("apple", name, true, model_why());
        }
    }

    // 2. The device names its system in a greeting.
    let ssh = s.ssh.as_deref().unwrap_or("");
    let http = s.http_server.as_deref().unwrap_or("");
    let title = s.http_title.as_deref().unwrap_or("");
    let upnp = s.upnp_server.as_deref().unwrap_or("");
    let greetings = [("SSH", ssh), ("web server", http), ("web page", title), ("UPnP", upnp), ("UPnP", k.model)];
    let named: [(&str, &str, &str); 23] = [
        ("ROSSSH", "router", "RouterOS"),
        ("RouterOS", "router", "RouterOS"),
        ("OpenWrt", "router", "OpenWrt"),
        ("LuCI", "router", "OpenWrt"),
        ("pfSense", "router", "pfSense"),
        ("OPNsense", "router", "OPNsense"),
        ("FRITZ!Box", "router", "FRITZ!OS"),
        ("Cisco", "router", "Cisco IOS"),
        ("DSM", "nas", "Synology DSM"),
        ("Synology", "nas", "Synology DSM"),
        ("QNAP", "nas", "QNAP QTS"),
        ("TrueNAS", "nas", "TrueNAS"),
        ("OpenSSH_for_Windows", "windows", "Windows"),
        ("Microsoft-Windows", "windows", "Windows"),
        ("Microsoft-IIS", "windows", "Windows"),
        ("Microsoft-HTTPAPI", "windows", "Windows"),
        ("Raspbian", "linux", "Raspberry Pi OS"),
        ("Ubuntu", "linux", "Ubuntu"),
        ("Debian", "linux", "Debian"),
        ("FreeBSD", "linux", "FreeBSD"),
        ("Tizen", "tv", "Tizen"),
        ("webOS", "tv", "webOS"),
        ("Roku", "tv", "Roku OS"),
    ];
    for (word, logo, name) in named {
        if let Some((from, text)) = greetings.iter().find(|(_, t)| has(t, word)) {
            // A page title or "Cisco" in a greeting names the maker, not always the system.
            let sure = *from != "web page" && !matches!(word, "Cisco" | "QNAP" | "Synology");
            return os(logo, name, sure, format!("{from}: {text}"));
        }
    }

    // 3. Services only one system offers.
    let offers = |x: &str| k.services.iter().any(|s| s == x);
    if offers("Amazon Fire TV") {
        return os("android", "Fire OS", true, "service: Amazon Fire TV".into());
    }
    if offers("Android TV") {
        return os("android", "Android TV", true, "service: Android TV".into());
    }

    // 4. Names people's devices give themselves.
    for name in [k.hostname, k.friendly] {
        for (word, logo, sys) in [
            ("iPhone", "apple", "iOS"),
            ("iPad", "apple", "iPadOS"),
            ("MacBook", "apple", "macOS"),
            ("iMac", "apple", "macOS"),
            ("Macmini", "apple", "macOS"),
            ("android", "android", "Android"),
            ("Galaxy", "android", "Android"),
            ("Pixel", "android", "Android"),
            ("Redmi", "android", "Android"),
            ("raspberrypi", "linux", "Raspberry Pi OS"),
        ] {
            // "MacBookPro", "iPhone15", "android-3f2a"
            if name.to_ascii_lowercase().split(|c: char| !c.is_alphanumeric()).any(|p| p.starts_with(&word.to_ascii_lowercase())) {
                return os(logo, sys, false, format!("name: {name}"));
            }
        }
    }

    // Windows makes up such names at setup: DESKTOP-4F7K2QA, LAPTOP-…, WIN-….
    let host = k.hostname.split('.').next().unwrap_or("").to_ascii_uppercase();
    let made_up = ["DESKTOP-", "LAPTOP-", "WIN-"].iter().filter_map(|p| host.strip_prefix(p)).any(|r| r.len() >= 7 && r.chars().all(|c| c.is_ascii_alphanumeric()));
    if made_up {
        return os("windows", "Windows", false, format!("name: {}", k.hostname));
    }

    // 5. Typical open ports.
    let open = |p: u16| s.open.contains(&p);
    let apple = has(k.vendor, "Apple");
    if open(8291) {
        return os("router", "RouterOS", false, "open port 8291 (WinBox)".into());
    }
    if open(62078) {
        return os("apple", "iOS / iPadOS", false, "open port 62078".into());
    }
    if open(135) && !apple {
        return os("windows", "Windows", false, "open port 135 (Windows RPC)".into());
    }
    // Windows starts at TTL 128, Linux, Android and Apple at 64, network gear often at 255.
    let ttl128 = s.ttl.is_some_and(|t| (65..=128).contains(&t));
    if ttl128 && (open(445) || open(3389) || s.netbios_mac == Some(true)) {
        return os("windows", "Windows", false, "file sharing or remote desktop, ping TTL 128".into());
    }

    // 6. A greeting that only says "some Linux".
    if let Some((from, text)) = greetings.iter().find(|(_, t)| has(t, "Linux") || has(t, "dropbear")) {
        return os("linux", "Linux", false, format!("{from}: {text}"));
    }

    // 7. The maker of the network card.
    let by_vendor = [
        ("Routerboard", "router", "RouterOS"),
        ("MikroTik", "router", "RouterOS"),
        ("Synology", "nas", "Synology DSM"),
        ("QNAP", "nas", "QNAP QTS"),
        ("Raspberry", "linux", "Raspberry Pi OS"),
        ("Ubiquiti", "linux", "Linux (Ubiquiti)"),
        ("Sonos", "linux", "Linux (Sonos)"),
        ("Apple", "apple", "macOS / iOS"),
    ];
    for (word, logo, name) in by_vendor {
        if has(k.vendor, word) || k.vendor.starts_with(word) {
            return os(logo, name, false, format!("vendor: {}", k.vendor));
        }
    }
    if s.netbios_mac == Some(false) && !ttl128 {
        return os("linux", "Linux", false, "Samba file sharing".into());
    }
    if ttl128 {
        return os("windows", "Windows", false, "ping TTL 128".into());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOBODY: Known = Known { vendor: "", hostname: "", friendly: "", model: "", services: &[] };

    fn name(s: &Signs, k: &Known) -> Option<(String, bool)> {
        guess(s, k).map(|o| (o.name, o.sure))
    }

    #[tokio::test]
    async fn finds_an_open_port() {
        // Taken by another program: then it is open as well.
        let _l = tokio::net::TcpListener::bind("127.0.0.1:8443").await;
        assert!(probe(Ipv4Addr::LOCALHOST).await.open.contains(&8443));
    }

    #[test]
    fn named_by_the_device() {
        let mac = Known { model: "MacBook Pro (MacBookPro18,3)", ..NOBODY };
        assert_eq!(name(&Signs { darwin: Some(24), ..Default::default() }, &mac), Some(("macOS 15".into(), true)));
        assert_eq!(name(&Signs { darwin: Some(99), ..Default::default() }, &mac), Some(("macOS".into(), true)));
        let tv = Known { model: "Apple TV (AppleTV11,1)", ..NOBODY };
        assert_eq!(name(&Signs { os_version: Some("18.2".into()), ..Default::default() }, &tv), Some(("tvOS 18.2".into(), true)));
        let ssh = |b: &str| Signs { ssh: Some(b.into()), ..Default::default() };
        assert_eq!(name(&ssh("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5"), &NOBODY), Some(("Ubuntu".into(), true)));
        assert_eq!(name(&ssh("SSH-2.0-OpenSSH_for_Windows_9.5"), &NOBODY), Some(("Windows".into(), true)));
        assert_eq!(name(&ssh("SSH-2.0-ROSSSH"), &NOBODY), Some(("RouterOS".into(), true)));
        assert_eq!(name(&ssh("SSH-2.0-dropbear_2022.83"), &NOBODY), Some(("Linux".into(), false)));
        assert_eq!(name(&ssh("SSH-2.0-OpenSSH_9.9"), &NOBODY), None);
    }

    #[test]
    fn guessed() {
        let ttl = |t: u8| Signs { ttl: Some(t), ..Default::default() };
        assert_eq!(name(&ttl(128), &NOBODY), Some(("Windows".into(), false)));
        assert_eq!(name(&ttl(64), &NOBODY), None);
        assert_eq!(name(&ttl(255), &NOBODY), None);
        assert_eq!(name(&Signs::default(), &NOBODY), None);
        let phone = Known { hostname: "Annas-iPhone.local", ..NOBODY };
        assert_eq!(name(&ttl(64), &phone), Some(("iOS".into(), false)));
        assert_eq!(name(&Signs::default(), &Known { hostname: "DESKTOP-4F7K2QA.lan", ..NOBODY }), Some(("Windows".into(), false)));
        assert_eq!(name(&Signs::default(), &Known { hostname: "desktop-anna", ..NOBODY }), None);
        let pixel = Known { hostname: "pixelated", ..NOBODY };
        assert!(name(&ttl(64), &Known { hostname: "megapixel", ..NOBODY }).is_none());
        assert!(name(&ttl(64), &pixel).is_some()); // accepted: shown as a guess
        assert_eq!(name(&ttl(64), &Known { vendor: "Apple", ..NOBODY }), Some(("macOS / iOS".into(), false)));
        assert_eq!(name(&Signs { netbios_mac: Some(false), ttl: Some(64), ..Default::default() }, &NOBODY), Some(("Linux".into(), false)));
    }

    #[test]
    fn http_greeting() {
        let page = "HTTP/1.1 200 OK\r\nServer: nginx/1.18.0 (Ubuntu)\r\n\r\n<html><TITLE>Привет\n</TITLE>";
        assert_eq!(parse_http(page), (Some("nginx/1.18.0 (Ubuntu)".into()), Some("Привет".into())));
        assert_eq!(parse_http(""), (None, None));
        assert_eq!(parse_http("HTTP/1.0 200 OK\r\n\r\n<title>"), (None, None));
    }

    #[test]
    fn words() {
        assert!(has("Apache/2.4 (Debian)", "debian"));
        assert!(!has("Windsmith", "DSM"));
        assert!(has("Synology/DSM/192.168.1.5", "DSM"));
        assert!(has("SSH-2.0-OpenSSH_for_Windows_9.5", "OpenSSH_for_Windows"));
    }
}
