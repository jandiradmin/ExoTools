//! Ports that LED Ping has switched off: if the app quits mid-cycle, switch them back on before exiting.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use crate::mikrotik::MtLogin;
use crate::snmp::SnmpLogin;

#[derive(Clone)]
pub enum Pending {
    Mikrotik { login: MtLogin, port: String },
    Snmp { login: SnmpLogin, oid: Vec<u32> },
}

static PENDING: Mutex<Vec<(u64, Pending)>> = Mutex::new(Vec::new());
static NEXT: AtomicU64 = AtomicU64::new(1);
static EXITING: AtomicBool = AtomicBool::new(false);

/// Remember a port that may be left off; returns a guard that forgets it when dropped.
pub fn track(p: Pending) -> Guard {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    PENDING.lock().unwrap().push((id, p));
    Guard(id)
}

pub struct Guard(u64);
impl Drop for Guard {
    fn drop(&mut self) {
        PENDING.lock().unwrap().retain(|(id, _)| *id != self.0);
    }
}

/// True once the app is quitting: link loops stop switching ports off.
pub fn exiting() -> bool {
    EXITING.load(Ordering::Relaxed)
}

async fn enable(p: &Pending) -> Result<(), String> {
    match p {
        Pending::Mikrotik { login, port } => crate::mikrotik::enable_port(login, port).await,
        Pending::Snmp { login, oid } => crate::snmp::enable_port(login, oid).await,
    }
}

/// Called on app exit: switch every tracked port back on (a few seconds at most).
pub fn restore_all() {
    EXITING.store(true, Ordering::Relaxed);
    let list: Vec<Pending> = PENDING.lock().unwrap().iter().map(|(_, p)| p.clone()).collect();
    if list.is_empty() {
        return;
    }
    tauri::async_runtime::block_on(async move {
        // Twice: a disable already in flight from the running loop could land after the first enable.
        for round in 0..2 {
            if round == 1 {
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            for p in &list {
                let _ = tokio::time::timeout(Duration::from_secs(3), enable(p)).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex as StdMutex};

    /// A fake RouterOS API that answers "!done" to every sentence and records what it got.
    #[test]
    fn exit_switches_tracked_port_back_on() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let seen = Arc::new(StdMutex::new(Vec::<u8>::new()));
        let seen2 = seen.clone();
        std::thread::spawn(move || {
            for c in l.incoming() {
                let Ok(mut c) = c else { break };
                let seen = seen2.clone();
                std::thread::spawn(move || {
                    let mut b = [0u8; 4096];
                    while let Ok(n) = c.read(&mut b) {
                        if n == 0 {
                            break;
                        }
                        seen.lock().unwrap().extend_from_slice(&b[..n]);
                        if b[..n].contains(&0) {
                            let _ = c.write_all(b"\x05!done\x00");
                        }
                    }
                });
            }
        });
        let login: MtLogin =
            serde_json::from_value(serde_json::json!({"router": "127.0.0.1", "user": "u", "password": "p", "port": port}))
                .unwrap();
        let guard = track(Pending::Mikrotik { login, port: "ether5".into() });
        restore_all();
        let got = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
        assert!(got.contains("/interface/ethernet/enable") && got.contains("=numbers=ether5"), "{got:?}");
        assert!(exiting());
        drop(guard);
        assert!(PENDING.lock().unwrap().is_empty());
    }
}
