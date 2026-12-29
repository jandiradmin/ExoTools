mod chat;
mod check;
mod chatcmd;
#[cfg(target_os = "ios")]
mod applecrypto;
mod dns;
mod geo;
mod ipconfig;
mod lanid;
mod lanscan;
mod mapfile;
mod myip;
mod netmon;
mod osguess;
mod ledping;
mod mikrotik;
mod snmp;
mod ping;
mod restore;
mod portscan;
mod speedtest;
// Android: no traceroute yet (its ICMP sockets report routers' answers differently); a stub answers.
#[cfg_attr(target_os = "android", path = "trace_android.rs")]
mod trace;
// iPhone/iPad traceroute engine (also built on macOS for its tests).
#[cfg(any(target_os = "ios", all(test, target_os = "macos")))]
mod icmptrace;
#[cfg(windows)]
mod winicmp;
mod whois;
// Not on iPhone: iOS gives apps no list of networks.
#[cfg_attr(target_os = "ios", allow(dead_code))]
mod wifi;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Long-running jobs (ping, mtr, speedtest) are tracked by an id chosen by the UI
/// so that they can be cancelled with `cancel_job`.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<u32, Arc<AtomicBool>>>);

impl Jobs {
    pub fn start(&self, id: u32) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.0.lock().unwrap().insert(id, flag.clone());
        flag
    }
    pub fn finish(&self, id: u32) {
        self.0.lock().unwrap().remove(&id);
    }
}

#[tauri::command]
fn cancel_job(jobs: tauri::State<'_, Jobs>, job_id: u32) {
    if let Some(flag) = jobs.0.lock().unwrap().get(&job_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Keep the phone's screen on while a long scan runs: the system suspends the app once it locks.
/// iOS only; Android does it in MainActivity.kt, computers do not need it.
#[tauri::command]
fn keep_awake(app: tauri::AppHandle, on: bool) {
    #[cfg(target_os = "ios")]
    let _ = app.run_on_main_thread(move || unsafe {
        use objc2::{class, msg_send, runtime::AnyObject};
        let ui: *mut AnyObject = msg_send![class!(UIApplication), sharedApplication];
        if !ui.is_null() {
            let _: () = msg_send![ui, setIdleTimerDisabled: on];
        }
    });
    #[cfg(not(target_os = "ios"))]
    let _ = (app, on);
}

/// macOS gives an app 256 open files and sockets, and scanning a home with fifty devices needs about
/// that many: names went missing and pings failed. Ask for more; returns the limit now in force.
#[cfg(unix)]
pub(crate) fn more_files() -> u64 {
    unsafe {
        let mut l = std::mem::zeroed::<libc::rlimit>();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut l) != 0 {
            return 0;
        }
        let want = l.rlim_max.min(4096);
        if l.rlim_cur < want {
            let more = libc::rlimit { rlim_cur: want, rlim_max: l.rlim_max };
            if libc::setrlimit(libc::RLIMIT_NOFILE, &more) == 0 {
                return want as u64;
            }
        }
        l.rlim_cur as u64
    }
}

/// IP family preference coming from the UI.
#[derive(serde::Deserialize, Clone, Copy, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    #[default]
    Any,
    V4,
    V6,
}

/// Turn whatever the user pasted into a bare host / IP:
/// `https://user@Example.com:8443/path?q#x` -> `example.com`, `[2001:db8::1]:80` -> `2001:db8::1`.
pub fn clean_host(input: &str) -> String {
    let mut s = input.trim();
    if let Some(i) = s.find("://") {
        s = &s[i + 3..];
    }
    // Cut path, query and fragment.
    if let Some(i) = s.find(['/', '?', '#']) {
        s = &s[..i];
    }
    // Drop user:password@
    if let Some(i) = s.rfind('@') {
        s = &s[i + 1..];
    }
    let s = if let Some(rest) = s.strip_prefix('[') {
        // [IPv6]:port
        rest.split(']').next().unwrap_or("")
    } else if s.matches(':').count() == 1 {
        // host:port (a bare IPv6 address has several colons and is left alone)
        s.split(':').next().unwrap_or("")
    } else {
        s
    };
    s.trim().trim_end_matches('.').to_lowercase()
}

/// Resolve a host name (or literal IP) into a single address.
pub async fn resolve_host(host: &str, family: Family) -> Result<IpAddr, String> {
    let host = clean_host(host);
    let host = host.as_str();
    if host.is_empty() {
        return Err("Enter a host name or IP address".into());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Ok(ip);
    }
    let addrs: Vec<IpAddr> = tokio::net::lookup_host((host, 0))
        .await
        .map_err(|e| format!("Cannot resolve {host}: {e}"))?
        .map(|a| a.ip())
        .collect();
    let pick = match family {
        Family::Any => addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.first()),
        Family::V4 => addrs.iter().find(|a| a.is_ipv4()),
        Family::V6 => addrs.iter().find(|a| a.is_ipv6()),
    };
    pick.copied()
        .ok_or_else(|| format!("No suitable address found for {host}"))
}

/// The same, but asking the DNS server that the user typed; an empty one means the system's.
pub async fn resolve_host_via(host: &str, family: Family, server: &str) -> Result<IpAddr, String> {
    let name = clean_host(host);
    let server = server.trim();
    if server.is_empty() || name.is_empty() || name.parse::<IpAddr>().is_ok() {
        return resolve_host(host, family).await;
    }
    dns::resolve(server, &name, family).await
}

/// reqwest client builder with TLS roots that work on every platform.
/// Android: the OS verifier needs JNI initialisation (it panics without it), so use bundled Mozilla roots.
pub fn http_builder() -> reqwest::ClientBuilder {
    let b = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let b = b.tls_certs_only(
        webpki_root_certs::TLS_SERVER_ROOT_CERTS
            .iter()
            .filter_map(|c| reqwest::Certificate::from_der(c.as_ref()).ok()),
    );
    b
}

pub fn http_client() -> reqwest::Client {
    http_builder()
        .user_agent(concat!("ExoIPtools/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("http client")
}

#[cfg(test)]
mod clean_tests {
    use super::clean_host;
    #[test]
    fn cleans() {
        for (i, o) in [
            ("https://Google.com/search?q=1", "google.com"),
            ("http://user:pw@example.com:8080/x", "example.com"),
            ("example.com.", "example.com"),
            ("  8.8.8.8  ", "8.8.8.8"),
            ("1.1.1.1:53", "1.1.1.1"),
            ("[2001:db8::1]:443", "2001:db8::1"),
            ("2001:db8::1", "2001:db8::1"),
            ("https://[2606:4700::1111]/", "2606:4700::1111"),
            ("ftp://files.example.org", "files.example.org"),
            ("AS13335", "as13335"),
        ] {
            assert_eq!(clean_host(i), o, "{i}");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(unix)]
    more_files();
    use tauri::Manager;
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    // Restores window position and size from the previous session.
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let builder = builder
        .plugin(tauri_plugin_window_state::Builder::default().build())
        // In-app updates from GitHub Releases (latest.json, signed with ~/.tauri/exotools-updater.key).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .manage(Jobs::default())
        .manage(chatcmd::Chat::default())
        .manage(mapfile::Saved::default())
        .manage(geo::GeoCache::default())
        .manage(netmon::SigningCache::default())
        .invoke_handler(tauri::generate_handler![
            cancel_job,
            keep_awake,
            myip::my_ip,
            ping::ping,
            ledping::led_ping,
            mikrotik::mt_ports,
            mikrotik::mt_blink,
            snmp::snmp_ports,
            snmp::snmp_blink,
            dns::dns_lookup,
            dns::dns_common_names,
            whois::whois,
            trace::trace,
            speedtest::speedtest,
            check::net_check,
            geo::geo_lookup,
            ipconfig::ip_config,
            portscan::port_scan,
            lanscan::lan_scan,
            lanscan::lan_network,
            netmon::net_monitor,
            netmon::app_signing,
            netmon::geo_batch,
            netmon::reverse_names,
            chatcmd::chat_join,
            chatcmd::chat_leave,
            chatcmd::chat_wake,
            chatcmd::chat_block,
            chatcmd::chat_set_blocked,
            chatcmd::chat_send,
            chatcmd::chat_file_begin,
            chatcmd::chat_file_chunk,
            chatcmd::chat_file_offer,
            chatcmd::chat_file_accept,
            chatcmd::chat_file_cancel,
            chatcmd::chat_reveal,
            wifi::wifi_scan,
            wifi::wifi_now,
            wifi::wifi_decode,
            wifi::wifi_ask,
            wifi::wifi_settings,
            mapfile::map_save,
            mapfile::map_save_picture,
            mapfile::map_reveal,
        ])
        .build(tauri::generate_context!())
        .expect("error while running ExoIPtools")
        .run(|app, event| {
            // LED Ping "port off/on": never leave a switch port off when the app quits mid-cycle.
            if let tauri::RunEvent::Exit = event {
                restore::restore_all();
                // Say goodbye and remove the copies of files offered in the chat.
                app.state::<chatcmd::Chat>().leave();
            }
        });
}
