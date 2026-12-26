//! Wi-Fi channels: the networks around, their channel, width and signal.
//! The scan itself is per system (macOS and Windows here, Android in MainActivity.kt); reading the
//! beacon's elements is common.

use crate::lanscan::{parse_mac, vendor};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    /// None: hidden, or the system withholds names (no location permission).
    pub ssid: Option<String>,
    pub bssid: Option<String>,
    pub vendor: Option<String>,
    /// 2, 5 or 6 (GHz).
    pub band: u8,
    /// Primary channel.
    pub channel: u16,
    /// MHz.
    pub width: u16,
    /// Middle of the occupied range in MHz, when the beacon tells it.
    pub center: Option<u16>,
    pub rssi: i32,
    pub security: String,
    /// "Wi-Fi 6" and the like; empty = unknown.
    pub standard: String,
    /// Devices connected to the access point and how busy its channel is (%), by its own count.
    pub stations: Option<u16>,
    pub load: Option<u8>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Current {
    pub ssid: Option<String>,
    pub bssid: Option<String>,
    pub band: u8,
    pub channel: u16,
    pub width: u16,
    pub rssi: i32,
    pub noise: i32,
    pub rate_mbps: f64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    pub interface: String,
    /// Location permission: "granted", "ask" or "denied".
    pub names: &'static str,
    /// Bands of the adapter; empty = unknown.
    pub bands: Vec<u8>,
    pub current: Option<Current>,
    pub networks: Vec<Network>,
    /// How old the list is: systems answer from memory between real scans.
    pub age_ms: u64,
}

/// A network as Windows and Android describe it.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Raw {
    pub ssid: String,
    pub bssid: String,
    /// Primary channel, MHz.
    pub freq: u16,
    pub rssi: i32,
    /// Used when the beacon's elements are not available (0 = unknown).
    pub width: u16,
    pub center: u16,
    /// Android's summary, like "[WPA2-PSK-CCMP][ESS]".
    pub caps: String,
    /// The beacon's elements, base64.
    pub ie: String,
}

/// Band and channel of a frequency in MHz.
fn channel_of(f: u16) -> Option<(u8, u16)> {
    Some(match f {
        2484 => (2, 14),
        2412..=2472 => (2, (f - 2407) / 5),
        5160..=5895 => (5, (f - 5000) / 5),
        5935 => (6, 2),
        5955..=7115 => (6, (f - 5950) / 5),
        _ => return None,
    })
}

fn from_raw(r: Raw, ie: &[u8]) -> Option<Network> {
    let (band, channel) = channel_of(r.freq)?;
    let e = elements(ie, band, channel);
    let caps = |s: &str| r.caps.contains(s);
    let security = if !e.security.is_empty() {
        e.security
    } else if caps("WEP") {
        "WEP".into()
    } else if caps("OWE") {
        "Enhanced Open".into()
    } else if caps("SAE") {
        if caps("PSK") { "WPA2/WPA3" } else { "WPA3" }.into()
    } else if caps("EAP") {
        "WPA2 Enterprise".into()
    } else if caps("WPA2") || caps("RSN") {
        if caps("[WPA-") { "WPA/WPA2" } else { "WPA2" }.into()
    } else if caps("WPA") {
        "WPA".into()
    } else {
        "Open".into()
    };
    let ssid = r.ssid.trim_matches('\0');
    Some(Network {
        ssid: (!ssid.is_empty()).then(|| ssid.to_string()),
        vendor: parse_mac(&r.bssid).and_then(vendor).map(str::to_string),
        bssid: Some(r.bssid.to_lowercase()),
        band,
        channel,
        width: e.width.unwrap_or(if r.width > 0 { r.width } else { 20 }),
        center: e.center.or((r.center > 0).then_some(r.center)),
        rssi: r.rssi,
        security,
        standard: e.generation.map(|g| format!("Wi-Fi {g}")).unwrap_or_default(),
        stations: e.stations,
        load: e.load,
    })
}

/// Android: the phone's code lists the networks, this reads them.
#[tauri::command]
pub fn wifi_decode(list: Vec<Raw>) -> Vec<Network> {
    use base64::Engine;
    list.into_iter()
        .filter_map(|r| {
            let ie = base64::engine::general_purpose::STANDARD.decode(&r.ie).unwrap_or_default();
            from_raw(r, &ie)
        })
        .collect()
}

/// What a beacon's information elements tell.
#[derive(Default, Debug, PartialEq)]
pub struct Elements {
    pub center: Option<u16>,
    pub width: Option<u16>,
    pub stations: Option<u16>,
    pub load: Option<u8>,
    /// 4, 5, 6, 7: the Wi-Fi generation.
    pub generation: Option<u8>,
    /// Empty: the beacon announces no WPA (open or WEP).
    pub security: String,
}

/// Middle of a 20 MHz channel in MHz (for 5/6 GHz also of a wide block, by its centre number).
pub fn freq(band: u8, ch: u16) -> u16 {
    match (band, ch) {
        (2, 14) => 2484,
        (2, _) => 2407 + 5 * ch,
        (6, 2) => 5935,
        (6, _) => 5950 + 5 * ch,
        _ => 5000 + 5 * ch,
    }
}

/// Walk the id/length/value list. Broken input ends the walk, never panics.
pub fn elements(mut b: &[u8], band: u8, primary: u16) -> Elements {
    let mut e = Elements::default();
    let mut generation = 0;
    let (mut wpa1, mut rsn) = (false, None);
    // The widest description wins: HT (40), then VHT / HE (80, 160), then EHT (320).
    let mut best: (u16, u16) = (0, 0);
    while b.len() >= 2 {
        let (id, len) = (b[0], b[1] as usize);
        let Some(v) = b.get(2..2 + len) else { break };
        b = &b[2 + len..];
        let mut range = |w: u16, center: u16| {
            if w > best.0 {
                best = (w, center);
            }
        };
        match id {
            // BSS Load
            11 if len >= 3 => {
                e.stations = Some(u16::from_le_bytes([v[0], v[1]]));
                e.load = Some((v[2] as u32 * 100 / 255) as u8);
            }
            // RSN: WPA2 and WPA3
            48 => rsn = Some(key_methods(v)),
            // The first WPA, a Microsoft extra
            221 if v.starts_with(&[0x00, 0x50, 0xf2, 1]) => wpa1 = true,
            // HT Operation: where the second 20 MHz are
            61 if len >= 2 => {
                generation = generation.max(4);
                let f = freq(band, v[0] as u16);
                match v[1] & 3 {
                    1 => range(40, f + 10),
                    3 => range(40, f - 10),
                    _ => range(20, f),
                }
            }
            // VHT Operation
            192 if len >= 3 => {
                generation = generation.max(5);
                wide(v, band, primary, &mut range);
            }
            255 if len >= 1 => match v[0] {
                // HE Operation
                36 if len >= 7 => {
                    generation = generation.max(6);
                    let params = u32::from_le_bytes([v[1], v[2], v[3], 0]);
                    let mut at = 7;
                    if params & (1 << 14) != 0 {
                        if let Some(vht) = v.get(at..at + 3) {
                            wide(vht, band, primary, &mut range);
                        }
                        at += 3;
                    }
                    if params & (1 << 15) != 0 {
                        at += 1;
                    }
                    if params & (1 << 17) != 0
                        && let Some(o) = v.get(at..at + 5)
                    {
                        let (s0, s1) = (o[2] as u16, o[3] as u16);
                        match o[1] & 3 {
                            0 => range(20, freq(band, s0)),
                            1 => range(40, freq(band, s0)),
                            2 => range(80, freq(band, s0)),
                            _ if s0.abs_diff(s1) == 8 => range(160, freq(band, s1)),
                            _ => range(80, freq(band, s0)),
                        }
                    }
                }
                // EHT Operation
                106 if len >= 6 => {
                    generation = generation.max(7);
                    if v[1] & 1 != 0
                        && let Some(o) = v.get(6..9)
                    {
                        let (s0, s1) = (o[1] as u16, o[2] as u16);
                        match o[0] & 7 {
                            0 => range(20, freq(band, s0)),
                            1 => range(40, freq(band, s0)),
                            2 => range(80, freq(band, s0)),
                            3 => range(160, freq(band, s1)),
                            4 => range(320, freq(band, s1)),
                            _ => {}
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    if best.0 > 0 {
        (e.width, e.center) = (Some(best.0), Some(best.1));
    }
    e.generation = (generation > 0).then_some(generation);
    e.security = security(wpa1, rsn.as_deref());
    e
}

/// Key management methods of an RSN element: version, group cipher, pairwise ciphers, then these.
fn key_methods(v: &[u8]) -> Vec<u8> {
    let count = |at: usize| v.get(at..at + 2).map_or(0, |c| u16::from_le_bytes([c[0], c[1]]) as usize);
    let at = 8 + 4 * count(6);
    let list = v.get(at + 2..).unwrap_or_default();
    list.chunks_exact(4).take(count(at)).filter(|s| s.starts_with(&[0x00, 0x0f, 0xac])).map(|s| s[3]).collect()
}

fn security(wpa1: bool, rsn: Option<&[u8]>) -> String {
    let Some(rsn) = rsn else {
        return if wpa1 { "WPA".into() } else { String::new() };
    };
    let any = |list: &[u8]| rsn.iter().any(|m| list.contains(m));
    let (psk, sae) = (any(&[2, 4, 6]), any(&[8, 9, 24, 25]));
    match () {
        _ if psk && sae => "WPA2/WPA3",
        _ if sae => "WPA3",
        _ if psk && wpa1 => "WPA/WPA2",
        _ if psk => "WPA2",
        _ if any(&[12, 13]) => "WPA3 Enterprise",
        _ if any(&[1, 3, 5, 11]) => "WPA2 Enterprise",
        _ if any(&[18]) => "Enhanced Open",
        // Methods this list does not know.
        _ => "WPA2",
    }
    .into()
}

/// The three bytes of VHT Operation Information: width, centre of 80 MHz, centre of 160 MHz.
fn wide(v: &[u8], band: u8, primary: u16, range: &mut impl FnMut(u16, u16)) {
    let (s0, s1) = (v[1] as u16, v[2] as u16);
    // 5 GHz only: in 2.4 GHz these bytes are vendor extras.
    if band != 5 || s0 == 0 {
        return;
    }
    match v[0] {
        1 if s1 != 0 && s0.abs_diff(s1) == 8 => range(160, freq(band, s1)),
        1 => range(80, freq(band, s0)),
        // Old style: s0 is the centre of the 160 MHz.
        2 if s0.abs_diff(primary) <= 14 => range(160, freq(band, s0)),
        _ => {}
    }
}

#[tauri::command]
pub async fn wifi_scan() -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(sys::scan)
        .await
        .map_err(|e| e.to_string())?
}

/// The network this device is on, without a scan: quick enough to ask several times a second.
#[tauri::command]
pub async fn wifi_now() -> Result<Option<Current>, String> {
    tauri::async_runtime::spawn_blocking(sys::now)
        .await
        .map_err(|e| e.to_string())?
}

/// Ask for the location permission (the system shows its question once).
#[tauri::command]
pub fn wifi_ask(app: tauri::AppHandle) -> Result<(), String> {
    app.run_on_main_thread(sys::ask).map_err(|e| e.to_string())
}

/// Open the page of the system settings where the permission is changed.
#[tauri::command]
pub fn wifi_settings() -> Result<(), String> {
    sys::settings()
}

#[cfg(target_os = "macos")]
mod sys {
    use super::*;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2_core_location::{CLAuthorizationStatus, CLLocationManager};
    use objc2_core_wlan::{CWChannel, CWChannelBand, CWChannelWidth, CWInterface, CWNetwork, CWPHYMode, CWSecurity, CWWiFiClient};
    use std::cell::RefCell;
    use std::sync::Mutex;
    use std::time::Instant;

    fn permission() -> &'static str {
        #[allow(deprecated)]
        match unsafe { CLLocationManager::authorizationStatus_class() } {
            CLAuthorizationStatus::AuthorizedAlways | CLAuthorizationStatus::AuthorizedWhenInUse => "granted",
            CLAuthorizationStatus::NotDetermined => "ask",
            _ => "denied",
        }
    }

    pub fn ask() {
        // The manager must outlive the question, on the main thread.
        thread_local!(static MANAGER: RefCell<Option<Retained<CLLocationManager>>> = const { RefCell::new(None) });
        MANAGER.with(|m| unsafe {
            m.borrow_mut().get_or_insert_with(|| CLLocationManager::new()).requestWhenInUseAuthorization();
        });
    }

    pub fn settings() -> Result<(), String> {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")
            .status()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn channel(c: Option<Retained<CWChannel>>) -> Option<(u8, u16, u16)> {
        let c = c?;
        let band = match unsafe { c.channelBand() } {
            CWChannelBand::Band2GHz => 2,
            CWChannelBand::Band5GHz => 5,
            CWChannelBand::Band6GHz => 6,
            _ => return None,
        };
        let width = match unsafe { c.channelWidth() } {
            CWChannelWidth::Width40MHz => 40,
            CWChannelWidth::Width80MHz => 80,
            CWChannelWidth::Width160MHz => 160,
            _ => 20,
        };
        Some((band, unsafe { c.channelNumber() } as u16, width))
    }

    /// Protection without WPA. For the WPA kinds the system answers "WPA2/WPA3" about nearly every
    /// network, so those are read from the beacon only.
    fn no_wpa(n: &CWNetwork) -> &'static str {
        let is = |s| unsafe { n.supportsSecurity(s) };
        if is(CWSecurity::None) {
            "Open"
        } else if is(CWSecurity::WEP) || is(CWSecurity::DynamicWEP) {
            "WEP"
        } else {
            ""
        }
    }

    fn standard(n: &CWNetwork, generation: Option<u8>) -> String {
        let g = generation.unwrap_or_else(|| {
            [(CWPHYMode::Mode11ax, 6), (CWPHYMode::Mode11ac, 5), (CWPHYMode::Mode11n, 4)]
                .iter()
                .find(|(m, _)| unsafe { n.supportsPHYMode(*m) })
                .map_or(0, |(_, g)| *g)
        });
        if g > 0 { format!("Wi-Fi {g}") } else { String::new() }
    }

    fn network(n: &CWNetwork) -> Option<Network> {
        let (band, ch, width) = channel(unsafe { n.wlanChannel() })?;
        let bssid = unsafe { n.bssid() }.map(|s| s.to_string());
        let e = unsafe { n.informationElementData() }.map(|d| elements(&d.to_vec(), band, ch)).unwrap_or_default();
        Some(Network {
            ssid: unsafe { n.ssid() }.map(|s| s.to_string()).filter(|s| !s.is_empty()),
            vendor: bssid.as_deref().and_then(parse_mac).and_then(vendor).map(str::to_string),
            bssid,
            band,
            channel: ch,
            width: e.width.unwrap_or(width),
            center: e.center,
            rssi: unsafe { n.rssiValue() } as i32,
            security: if e.security.is_empty() { no_wpa(n).into() } else { e.security },
            standard: standard(n, e.generation),
            stations: e.stations,
            load: e.load,
        })
    }

    fn current(i: &CWInterface) -> Option<Current> {
        unsafe {
            channel(i.wlanChannel()).filter(|_| i.rssiValue() != 0).map(|(band, ch, width)| Current {
                ssid: i.ssid().map(|s| s.to_string()),
                bssid: i.bssid().map(|s| s.to_string()),
                band,
                channel: ch,
                width,
                rssi: i.rssiValue() as i32,
                noise: i.noiseMeasurement() as i32,
                rate_mbps: i.transmitRate(),
            })
        }
    }

    pub fn now() -> Result<Option<Current>, String> {
        autoreleasepool(|_| unsafe {
            let i = CWWiFiClient::sharedWiFiClient().interface().ok_or("This computer has no Wi-Fi adapter")?;
            Ok(current(&i))
        })
    }

    pub fn scan() -> Result<Scan, String> {
        // One scan at a time: the adapter answers a second one with "busy".
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        autoreleasepool(|_| unsafe {
            let client = CWWiFiClient::sharedWiFiClient();
            let i = client.interface().ok_or("This computer has no Wi-Fi adapter")?;
            if !i.powerOn() {
                return Err("Wi-Fi is turned off".into());
            }
            let t0 = Instant::now();
            let found = i.scanForNetworksWithName_includeHidden_error(None, true).map_err(|e| e.localizedDescription().to_string())?;
            // A real scan of all channels takes seconds; an answer from memory comes at once.
            static LAST: Mutex<Option<Instant>> = Mutex::new(None);
            let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
            if t0.elapsed().as_millis() > 1000 || last.is_none() {
                *last = Some(Instant::now());
            }
            let age_ms = last.map_or(0, |l| l.elapsed().as_millis() as u64);
            let mut networks: Vec<Network> = found.iter().filter_map(|n| network(&n)).collect();
            // Strongest first, and one row per access point. Without addresses, equal rows are the same one.
            networks.sort_by_key(|n| std::cmp::Reverse(n.rssi));
            let mut seen = std::collections::HashSet::new();
            networks.retain(|n| {
                seen.insert(match &n.bssid {
                    Some(b) => b.clone(),
                    None => format!("{}/{}/{}/{}/{}", n.band, n.channel, n.width, n.rssi, n.security),
                })
            });
            let mut bands: Vec<u8> = i
                .supportedWLANChannels()
                .map(|s| s.iter().filter_map(|c| channel(Some(c))).map(|c| c.0).collect())
                .unwrap_or_default();
            bands.sort();
            bands.dedup();
            let current = current(&i);
            Ok(Scan {
                interface: i.interfaceName().map(|s| s.to_string()).unwrap_or_default(),
                // The addresses are proof enough, whatever the status says.
                names: if networks.iter().any(|n| n.bssid.is_some()) { "granted" } else { permission() },
                bands,
                current,
                networks,
                age_ms,
            })
        })
    }
}

#[cfg(windows)]
mod sys {
    use super::*;
    use std::ffi::c_void;
    use std::ptr::{addr_of, null, null_mut};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, HANDLE};
    use windows_sys::Win32::NetworkManagement::WiFi::*;
    use windows_sys::Win32::System::LibraryLoader::LoadLibraryW;

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { WlanCloseHandle(self.0, null()) };
        }
    }
    /// Memory handed out by the WLAN service.
    struct Owned<T>(*mut T);
    impl<T> Drop for Owned<T> {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { WlanFreeMemory(self.0 as *const c_void) };
            }
        }
    }

    pub fn ask() {
        let _ = settings();
    }

    pub fn settings() -> Result<(), String> {
        std::process::Command::new("explorer.exe")
            .arg("ms-settings:privacy-location")
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    fn name(s: &DOT11_SSID) -> String {
        String::from_utf8_lossy(&s.ucSSID[..(s.uSSIDLength as usize).min(32)]).into_owned()
    }
    fn mac(m: &[u8; 6]) -> String {
        m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
    }

    fn query<T>(h: &Handle, guid: &windows_sys::core::GUID, code: WLAN_INTF_OPCODE) -> Option<Owned<T>> {
        let (mut size, mut data) = (0u32, null_mut::<c_void>());
        let r = unsafe { WlanQueryInterface(h.0, guid, code, null(), &mut size, &mut data, null_mut()) };
        let data = Owned(data as *mut T);
        (r == 0 && !data.0.is_null() && size as usize >= size_of::<T>()).then_some(data)
    }

    pub fn scan() -> Result<Scan, String> {
        look(true)
    }

    pub fn now() -> Result<Option<Current>, String> {
        let s = look(false)?;
        if s.names == "denied" {
            return Err("Windows shows Wi-Fi only to apps with the location permission. Turn it on in the other tab.".into());
        }
        Ok(s.current)
    }

    /// `fresh`: tell the adapter to scan when the last scan is old.
    fn look(fresh: bool) -> Result<Scan, String> {
        /// When the adapter was last told to scan.
        static LAST: Mutex<Option<Instant>> = Mutex::new(None);
        const NONE: &str = "This computer has no Wi-Fi adapter";
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        unsafe {
            // Loaded on demand (see build.rs): calling into a missing library would end the app.
            let dll: Vec<u16> = "wlanapi.dll\0".encode_utf16().collect();
            if LoadLibraryW(dll.as_ptr()).is_null() {
                return Err(NONE.into());
            }
            let (mut version, mut h) = (0, null_mut());
            // The service is missing or stopped on computers without Wi-Fi.
            if WlanOpenHandle(2, null(), &mut version, &mut h) != 0 {
                return Err(NONE.into());
            }
            let h = Handle(h);
            let mut list = null_mut();
            if WlanEnumInterfaces(h.0, null(), &mut list) != 0 || list.is_null() {
                return Err(NONE.into());
            }
            let list = Owned(list);
            let all = std::slice::from_raw_parts(addr_of!((*list.0).InterfaceInfo) as *const WLAN_INTERFACE_INFO, (*list.0).dwNumberOfItems as usize);
            // The connected adapter, else the first one.
            let i = all.iter().find(|i| i.isState == wlan_interface_state_connected).or(all.first()).ok_or(NONE)?;
            if i.isState == wlan_interface_state_not_ready {
                return Err("Wi-Fi is turned off".into());
            }
            let guid = &i.InterfaceGuid;
            let end = i.strInterfaceDescription.iter().position(|c| *c == 0).unwrap_or(256);
            let mut scan = Scan { interface: String::from_utf16_lossy(&i.strInterfaceDescription[..end]), names: "granted", ..Default::default() };

            // Windows wants a scan within 4 seconds; the first time wait for it, later take what is there.
            if fresh && last.is_none_or(|l| l.elapsed() > Duration::from_secs(10)) {
                let r = WlanScan(h.0, guid, null(), null(), null());
                if r == ERROR_ACCESS_DENIED {
                    scan.names = "denied";
                    return Ok(scan);
                }
                if last.is_none() {
                    std::thread::sleep(Duration::from_secs(4));
                }
                if r == 0 {
                    *last = Some(Instant::now());
                }
            }
            let mut bss = null_mut();
            let r = WlanGetNetworkBssList(h.0, guid, null(), dot11_BSS_type_any, 0, null(), &mut bss);
            if r == ERROR_ACCESS_DENIED {
                scan.names = "denied";
                return Ok(scan);
            }
            if r != 0 || bss.is_null() {
                return Err(format!("Windows could not list the Wi-Fi networks (error {r})"));
            }
            let bss = Owned(bss);
            let total = (*bss.0).dwTotalSize as usize;
            let entries = std::slice::from_raw_parts(addr_of!((*bss.0).wlanBssEntries) as *const WLAN_BSS_ENTRY, (*bss.0).dwNumberOfItems as usize);
            let mut newest = 0;
            for e in entries {
                newest = newest.max(e.ullHostTimestamp);
                let at = e as *const WLAN_BSS_ENTRY as usize - bss.0 as usize + e.ulIeOffset as usize;
                let ie = if at + e.ulIeSize as usize <= total {
                    std::slice::from_raw_parts((bss.0 as *const u8).add(at), e.ulIeSize as usize)
                } else {
                    &[]
                };
                let raw = Raw {
                    ssid: name(&e.dot11Ssid),
                    bssid: mac(&e.dot11Bssid),
                    freq: (e.ulChCenterFrequency / 1000) as u16,
                    rssi: e.lRssi,
                    // The privacy bit without WPA elements means WEP.
                    caps: if e.usCapabilityInformation & 0x10 != 0 { "WEP".into() } else { String::new() },
                    ..Default::default()
                };
                scan.networks.extend(from_raw(raw, ie));
            }
            scan.networks.sort_by_key(|n| std::cmp::Reverse(n.rssi));
            // Host timestamps count 100 ns since 1601. Not every driver fills them in properly.
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64 + 11_644_473_600_000;
            let since_scan = last.map_or(0, |l| l.elapsed().as_millis() as u64);
            scan.age_ms = now.checked_sub(newest / 10_000).filter(|a| *a < 120_000).unwrap_or(since_scan);

            if let Some(c) = query::<WLAN_CONNECTION_ATTRIBUTES>(&h, guid, wlan_intf_opcode_current_connection) {
                let a = &(*c.0).wlanAssociationAttributes;
                let bssid = mac(&a.dot11Bssid);
                if let Some(n) = scan.networks.iter().find(|n| n.bssid.as_deref() == Some(&bssid)) {
                    scan.current = Some(Current {
                        ssid: n.ssid.clone().or(Some(name(&a.dot11Ssid))),
                        bssid: Some(bssid),
                        band: n.band,
                        channel: n.channel,
                        width: n.width,
                        rssi: query::<i32>(&h, guid, wlan_intf_opcode_rssi).map(|v| *v.0).filter(|v| (-120..0).contains(v)).unwrap_or(n.rssi),
                        noise: 0,
                        rate_mbps: a.ulTxRate as f64 / 1000.0,
                    });
                }
            }
            Ok(scan)
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod sys {
    const NO: &str = "Wi-Fi channels are not available on this system yet";
    pub fn scan() -> Result<super::Scan, String> {
        Err(NO.into())
    }
    pub fn now() -> Result<Option<super::Current>, String> {
        Err(NO.into())
    }
    pub fn ask() {}
    pub fn settings() -> Result<(), String> {
        Err(NO.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Prints the own signal ten times, without names.
    #[test]
    #[ignore]
    fn live_now() {
        for _ in 0..10 {
            let t = std::time::Instant::now();
            println!("{:?} {:?}", sys::now().map(|c| c.map(|c| (c.band, c.channel, c.width, c.rssi, c.noise, c.bssid.is_some()))), t.elapsed());
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }

    #[test]
    fn frequencies() {
        assert_eq!([freq(2, 1), freq(2, 13), freq(2, 14), freq(5, 36), freq(6, 1), freq(6, 2)], [2412, 2472, 2484, 5180, 5955, 5935]);
    }

    #[test]
    fn channels() {
        for (band, list) in [(2u8, vec![1u16, 13, 14]), (5, vec![36, 144, 177]), (6, vec![1, 2, 233])] {
            for ch in list {
                assert_eq!(channel_of(freq(band, ch)), Some((band, ch)));
            }
        }
        assert_eq!(channel_of(900), None);
    }

    #[test]
    fn android_list() {
        let raw = |caps: &str, ie: &str| Raw { bssid: "D0:21:F9:00:00:01".into(), freq: 5180, rssi: -50, width: 80, center: 5210, caps: caps.into(), ie: ie.into(), ..Default::default() };
        let n = wifi_decode(vec![raw("[WPA2-PSK-CCMP][RSN-PSK-CCMP][ESS]", ""), raw("[ESS]", ""), raw("[RSN-PSK+SAE-CCMP][ESS]", "!broken"), raw("[WPA-PSK-TKIP][WPA2-PSK-CCMP]", ""), raw("[ESS]", "CwUHAIAAAA==")]);
        assert_eq!(n.iter().map(|n| n.security.as_str()).collect::<Vec<_>>(), ["WPA2", "Open", "WPA2/WPA3", "WPA/WPA2", "Open"]);
        assert_eq!((n[0].width, n[0].center, n[0].vendor.as_deref(), &n[0].ssid), (80, Some(5210), Some("Ubiquiti"), &None));
        assert_eq!((n[4].stations, n[4].load), (Some(7), Some(50)));
    }

    #[test]
    fn beacon_elements() {
        // Load: 7 devices, half busy. HT: channel 6 with the second half below.
        let e = elements(&[11, 5, 7, 0, 128, 0, 0, 61, 2, 6, 3], 2, 6);
        assert_eq!((e.stations, e.load, e.width, e.center, e.generation), (Some(7), Some(50), Some(40), Some(2427), Some(4)));
        // Channel 36: HT 40 above, VHT 80 around 42; then 160 around 50.
        assert_eq!(elements(&[61, 2, 36, 1, 192, 3, 1, 42, 0], 5, 36).center, Some(5210));
        let e = elements(&[61, 2, 36, 1, 192, 3, 1, 42, 50], 5, 36);
        assert_eq!((e.width, e.center, e.generation), (Some(160), Some(5250), Some(5)));
        // 6 GHz, HE: params with bit 17, channel 101 in the 160 MHz block around 111.
        let he = [255, 12, 36, 0, 0, 2, 0, 0, 0, 101, 3, 103, 111, 0];
        let e = elements(&he, 6, 101);
        assert_eq!((e.width, e.center, e.generation), (Some(160), Some(6505), Some(6)));
        // EHT 320 around channel 95.
        let eht = [255, 9, 106, 1, 0, 0, 0, 0, 4, 111, 95];
        let e = elements(&eht, 6, 101);
        assert_eq!((e.width, e.center, e.generation), (Some(320), Some(6425), Some(7)));
    }

    #[test]
    fn protection() {
        // RSN with one pairwise cipher and the given key methods.
        let sec = |methods: &[u8], extra: &[u8]| {
            let mut v = vec![1, 0, 0, 0x0f, 0xac, 4, 1, 0, 0, 0x0f, 0xac, 4, methods.len() as u8, 0];
            for m in methods {
                v.extend([0, 0x0f, 0xac, *m]);
            }
            v.extend([0, 0]);
            let mut b = vec![48, v.len() as u8];
            b.extend(v);
            b.extend(extra);
            elements(&b, 2, 1).security
        };
        let wpa1 = [221, 4, 0, 0x50, 0xf2, 1];
        assert_eq!(sec(&[2], &[]), "WPA2");
        assert_eq!(sec(&[2], &wpa1), "WPA/WPA2");
        assert_eq!(sec(&[2, 8], &[]), "WPA2/WPA3");
        assert_eq!(sec(&[8, 24], &[]), "WPA3");
        assert_eq!(sec(&[1], &[]), "WPA2 Enterprise");
        assert_eq!(sec(&[18], &[]), "Enhanced Open");
        assert_eq!(elements(&wpa1, 2, 1).security, "WPA");
        assert_eq!(elements(&[], 2, 1).security, "");
    }

    #[test]
    fn broken_elements() {
        for n in 0..14 {
            elements(&[255, 12, 36, 0, 0, 2, 0, 0, 0, 101, 3, 103, 111, 0][..n], 6, 101);
        }
        for id in [11u8, 48, 61, 192, 221, 255] {
            for len in 0..40u8 {
                for fill in [0u8, 36, 106, 255] {
                    let mut b = vec![id, len];
                    b.extend(vec![fill; len as usize]);
                    for band in [2, 5, 6] {
                        elements(&b, band, 36);
                    }
                }
            }
        }
        assert_eq!(elements(&[61, 200, 1], 2, 1), Elements::default());
    }
}
