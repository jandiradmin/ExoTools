//! IP geolocation via ip-api.com (free, no key). Results are cached for the
//! lifetime of the app; private / special ranges are labeled locally and never
//! sent to the API.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const BATCH_URL: &str = "http://ip-api.com/batch?fields=status,message,country,countryCode,regionName,city,lat,lon,timezone,isp,org,as,asname,query";
/// Free tier allows 15 batch requests per minute.
const MIN_BATCH_GAP: Duration = Duration::from_millis(4200);

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Geo {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub country_code: String,
    #[serde(default)]
    pub region_name: String,
    #[serde(default)]
    pub city: String,
    #[serde(default)]
    pub lat: Option<f64>,
    #[serde(default)]
    pub lon: Option<f64>,
    #[serde(default)]
    pub timezone: String,
    #[serde(default)]
    pub isp: String,
    #[serde(default)]
    pub org: String,
    /// "as" in the answer of ip-api.com, "asn" for our own window.
    #[serde(default, rename(deserialize = "as"))]
    pub asn: String,
    #[serde(default)]
    pub asname: String,
    /// Set for private/reserved ranges that were not looked up.
    #[serde(default)]
    pub special: Option<String>,
}

#[derive(Default)]
pub struct GeoCache {
    inner: Mutex<GeoInner>,
}

#[derive(Default)]
struct GeoInner {
    data: HashMap<IpAddr, Geo>,
    last_request: Option<Instant>,
}

/// Returns a label for addresses that geolocation services cannot locate.
pub fn special_range(ip: &IpAddr) -> Option<&'static str> {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            if v4.is_loopback() {
                Some("Loopback")
            } else if v4.is_private() {
                Some("Private network")
            } else if o[0] == 100 && (64..128).contains(&o[1]) {
                Some("Carrier-grade NAT")
            } else if v4.is_link_local() {
                Some("Link-local")
            } else if v4.is_unspecified() || v4.is_broadcast() || v4.is_multicast() || o[0] >= 240 {
                Some("Reserved")
            } else {
                None
            }
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if v6.is_loopback() {
                Some("Loopback")
            } else if (s[0] & 0xfe00) == 0xfc00 {
                Some("Unique local (private)")
            } else if (s[0] & 0xffc0) == 0xfe80 {
                Some("Link-local")
            } else if v6.is_unspecified() || v6.is_multicast() {
                Some("Reserved")
            } else {
                None
            }
        }
    }
}

impl GeoCache {
    pub async fn cached(&self, ip: &IpAddr) -> Option<Geo> {
        self.inner.lock().await.data.get(ip).cloned()
    }

    /// Look up many addresses at once, using the cache and batching requests.
    pub async fn lookup(&self, ips: &[IpAddr]) -> HashMap<IpAddr, Geo> {
        let mut out = HashMap::new();
        let mut missing = Vec::new();
        {
            let mut inner = self.inner.lock().await;
            for ip in ips {
                if let Some(g) = inner.data.get(ip) {
                    out.insert(*ip, g.clone());
                } else if let Some(label) = special_range(ip) {
                    let g = Geo {
                        query: ip.to_string(),
                        status: "success".into(),
                        special: Some(label.into()),
                        ..Default::default()
                    };
                    inner.data.insert(*ip, g.clone());
                    out.insert(*ip, g);
                } else if !missing.contains(ip) {
                    missing.push(*ip);
                }
            }
        }
        if missing.is_empty() {
            return out;
        }
        for chunk in missing.chunks(100) {
            // Respect the rate limit: wait if the previous batch was too recent.
            let wait = {
                let inner = self.inner.lock().await;
                inner
                    .last_request
                    .map(|t| MIN_BATCH_GAP.saturating_sub(t.elapsed()))
                    .unwrap_or_default()
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            self.inner.lock().await.last_request = Some(Instant::now());
            let body: Vec<String> = chunk.iter().map(|i| i.to_string()).collect();
            let resp = crate::http_client()
                .post(BATCH_URL)
                .json(&body)
                .send()
                .await
                .and_then(|r| r.error_for_status());
            let Ok(resp) = resp else { continue };
            let Ok(list) = resp.json::<Vec<Geo>>().await else {
                continue;
            };
            let mut inner = self.inner.lock().await;
            for g in list {
                if let Ok(ip) = g.query.parse::<IpAddr>() {
                    inner.data.insert(ip, g.clone());
                    out.insert(ip, g);
                }
            }
        }
        out
    }
}

/// Geolocate a single host or IP (used by "My IP" and the Whois/Geo tab).
#[tauri::command]
pub async fn geo_lookup(
    cache: tauri::State<'_, GeoCache>,
    host: String,
) -> Result<Geo, String> {
    let ip = crate::resolve_host(&host, crate::Family::Any).await?;
    cache
        .lookup(&[ip])
        .await
        .remove(&ip)
        .ok_or_else(|| "Geolocation service unavailable".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_window_gets_asn() {
        let g: super::Geo = serde_json::from_str(r#"{"status":"success","as":"AS64500 Example"}"#).unwrap();
        assert_eq!(g.asn, "AS64500 Example");
        assert_eq!(serde_json::to_value(&g).unwrap()["asn"], "AS64500 Example");
    }
}
