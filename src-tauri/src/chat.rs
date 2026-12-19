//! LAN Chat: a chat room for the copies of ExoIPtools on one local network. No server, no internet.
//!
//! Discovery: a small UDP datagram (random id + TCP port, no names) goes to the subnet's broadcast
//! address and, now and then, to every address of a small subnet (some Wi-Fi drops broadcasts, and
//! Android filters them). Whoever hears it answers, and connects over TCP: a full mesh, nobody relays.
//!
//! Every connection is encrypted with Noise (NNpsk0). The key comes from the room password through
//! Argon2, so a copy with another password cannot even finish the handshake. Without a password the
//! key is the same everywhere: eavesdroppers see nothing, but anyone on the network may join.
//! There are two suites. 0.10–0.12 know only the first one (BLAKE2s). iPhones know only the second one
//! (SHA-256), because there the algorithms must be the system's. Other copies know both.
//!
//! Blocked people do not notice it: the connection stays, but nothing they send is shown and nothing is
//! sent to them.
//!
//! Files are only offered. Nothing is sent or written until the receiver accepts.

use std::collections::{HashMap, HashSet};
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::{mpsc, watch, Semaphore};

const PORT: u16 = 47_800;
/// The encryption suites: what discovery datagrams start with, and the Noise protocol.
struct Suite {
    magic: &'static [u8; 8],
    noise: &'static str,
}
#[cfg(not(target_os = "ios"))]
static OLD: Suite = Suite { magic: b"EXOCHAT1", noise: "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s" };
static NEW: Suite = Suite { magic: b"EXOCHAT2", noise: "Noise_NNpsk0_25519_ChaChaPoly_SHA256" };
/// Best first.
#[cfg(not(target_os = "ios"))]
static SUITES: [&Suite; 2] = [&NEW, &OLD];
#[cfg(target_os = "ios")]
static SUITES: [&Suite; 1] = [&NEW];
const PROLOGUE: &[u8] = b"ExoIPtools LAN chat 1";
/// Largest plaintext piece in one Noise message (the limit is 65535 with a 16-byte tag).
const PIECE: usize = 60_000;
const FILE_CHUNK: usize = 48 * 1024;
pub const MAX_TEXT: usize = 200_000;
const MAX_MSG: usize = 1_000_000;
pub const MAX_FILE: u64 = 1 << 30;
const MAX_CONNS: usize = 100;

const K_MSG: u8 = 0;
const K_FILE: u8 = 1;
const K_PING: u8 = 2;

type Id = [u8; 16];

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn random_id() -> Id {
    let mut id = [0; 16];
    getrandom::fill(&mut id).expect("system random numbers");
    id
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub ip: String,
}

/// Someone we do not want to hear from. `device` outlives restarts; old versions do not have it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct BlockedPerson {
    pub device: Option<String>,
    pub ip: String,
    pub name: String,
}

impl BlockedPerson {
    fn is(&self, o: &BlockedPerson) -> bool {
        match (&self.device, &o.device) {
            (Some(a), Some(b)) => a == b,
            _ => self.ip == o.ip,
        }
    }
}

/// Who we are in the room.
pub struct Me {
    pub name: String,
    /// A random id of this copy, the same every time.
    pub device: String,
    pub blocked: Vec<BlockedPerson>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ChatEvent {
    /// Everyone in the room except us. `locked`: copies on this network that use another password.
    People { people: Vec<Person>, locked: usize },
    /// `from`: the person's id in this room.
    Message { from: String, name: String, ip: String, text: String, at_ms: u64 },
    File { file: String, from: String, name: String, ip: String, file_name: String, size: u64, at_ms: u64 },
    Progress { file: String, done: u64 },
    Saved { file: String, path: String },
    /// Receiving stopped: the other side left, the disk is full…
    Failed { file: String, message: String },
    /// One more person has the file we offered.
    Delivered { file: String, name: String },
    /// macOS refuses this app the local network.
    Blocked,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
enum Msg {
    Hello { id: String, name: String, #[serde(default, skip_serializing_if = "Option::is_none")] device: Option<String> },
    Text { text: String },
    Offer { file: String, name: String, size: u64 },
    Accept { file: String },
    /// All bytes of the file were sent.
    End { file: String },
    /// The receiver has written the file.
    Got { file: String },
    /// Either side gives up on the file.
    Stop { file: String },
}

type Packet = (u8, Vec<u8>);

#[derive(Clone)]
struct Link {
    n: u64,
    tx: mpsc::Sender<Packet>,
}

impl Link {
    async fn send(&self, m: &Msg) -> bool {
        let Ok(b) = serde_json::to_vec(m) else { return false };
        matches!(tokio::time::timeout(Duration::from_secs(10), self.tx.send((K_MSG, b))).await, Ok(Ok(())))
    }
}

struct Peer {
    name: String,
    ip: IpAddr,
    links: Vec<Link>,
}

struct OutFile {
    path: PathBuf,
    name: String,
    size: u64,
    written: u64,
    ready: bool,
    /// People who were here a moment ago and get the offer when they are back.
    waiting: HashSet<Id>,
}

/// A file someone offered us.
struct Offered {
    peer: Id,
    name: String,
    size: u64,
}

/// A file we are receiving.
struct InFile {
    link: u64,
    out: tokio::fs::File,
    part: PathBuf,
    name: String,
    size: u64,
    got: u64,
    reported: Instant,
}

pub struct Room {
    id: Id,
    name: String,
    device: String,
    psk: [u8; 32],
    port: AtomicU16,
    emit: Box<dyn Fn(ChatEvent) + Send + Sync>,
    /// Where accepted files go: the first folder that can be written to.
    downloads: Vec<PathBuf>,
    /// Copies of the files we offer, removed when we leave.
    outbox: PathBuf,
    stop: watch::Sender<bool>,
    /// Changes when all sockets must be opened again.
    wake: watch::Sender<u32>,
    /// Everyone met in this room, also those who left.
    seen: Mutex<HashMap<Id, BlockedPerson>>,
    blocked: Mutex<Vec<BlockedPerson>>,
    next_link: AtomicU64,
    conns: Arc<Semaphore>,
    peers: Mutex<HashMap<Id, Peer>>,
    busy: Mutex<HashSet<Id>>,
    retry_at: Mutex<HashMap<Id, Instant>>,
    locked: Mutex<HashMap<Id, Instant>>,
    /// When people dropped out. Phones do for a while: the system suspends the app behind the file picker.
    gone: Mutex<HashMap<Id, Instant>>,
    out: Mutex<HashMap<String, OutFile>>,
    offered: Mutex<HashMap<String, Offered>>,
    /// Taken out of the map while a chunk is being written.
    incoming: tokio::sync::Mutex<HashMap<String, InFile>>,
    /// Transfers to others that are running, by (file, link).
    sending: Mutex<HashMap<(String, u64), Arc<AtomicBool>>>,
}

// ---------------------------------------------------------------- names

/// Characters that could disguise a name: control characters and text-direction overrides.
fn disguise(c: char) -> bool {
    c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

pub fn clean_name(s: &str) -> String {
    let s: String = s.chars().filter(|c| !disguise(*c)).collect();
    s.trim().chars().take(40).collect::<String>().trim().to_string()
}

/// A bare file name that is safe to create on every system, whatever the other side sent.
pub fn clean_file_name(s: &str) -> String {
    let last = s.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = last.chars().filter(|c| !disguise(*c)).map(|c| if "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let s = s.trim().trim_start_matches('.').trim_end_matches(['.', ' ']);
    let (stem, ext) = match s.rsplit_once('.') {
        Some((a, b)) if !a.is_empty() && b.len() <= 16 => (a, format!(".{b}")),
        _ => (s, String::new()),
    };
    let mut stem: String = stem.chars().take(100).collect();
    // Windows device names, with any extension: CON, NUL, COM1…
    let base = stem.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let device = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.as_bytes()[3].is_ascii_digit());
    if stem.is_empty() {
        stem = "file".into();
    } else if device {
        stem.insert(0, '_');
    }
    format!("{stem}{ext}")
}

/// Create `name` in `dir`, or "name (2)", "name (3)"…: never overwrites.
pub fn create_unique(dir: &Path, name: &str) -> io::Result<PathBuf> {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((a, b)) if !a.is_empty() => (a, format!(".{b}")),
        _ => (name, String::new()),
    };
    for i in 1..1000 {
        let p = dir.join(if i == 1 { name.to_string() } else { format!("{stem} ({i}){ext}") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(_) => return Ok(p),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many files with this name"))
}

/// Mark the file as coming from another computer, as browsers do, so Gatekeeper / SmartScreen check it.
fn mark_downloaded(path: &Path) {
    #[cfg(target_os = "macos")]
    {
        let secs = now_ms() / 1000;
        let _ = std::process::Command::new("/usr/bin/xattr")
            .args(["-w", "com.apple.quarantine", &format!("0081;{secs:x};ExoIPtools;")])
            .arg(path)
            .status();
    }
    #[cfg(windows)]
    {
        let mut s = path.as_os_str().to_owned();
        s.push(":Zone.Identifier");
        let _ = std::fs::write(s, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = path;
}

// ---------------------------------------------------------------- network helpers

/// Our IPv4 networks: (address, prefix length).
fn networks() -> Vec<(Ipv4Addr, u8)> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(a) => Some((a.ip, u32::from(a.netmask).count_ones() as u8)),
            _ => None,
        })
        .collect()
}

fn mask(prefix: u8) -> u32 {
    if prefix == 0 { 0 } else { u32::MAX << (32 - u32::from(prefix.min(32))) }
}

/// Only devices on our own networks may talk to us.
fn on_link(ip: IpAddr) -> bool {
    let IpAddr::V4(ip) = ip else { return false };
    networks().iter().any(|(a, p)| *p >= 8 && u32::from(*a) & mask(*p) == u32::from(ip) & mask(*p))
}

async fn write_frame(w: &mut (impl AsyncWriteExt + Unpin), b: &[u8]) -> io::Result<()> {
    let mut v = Vec::with_capacity(b.len() + 2);
    v.extend_from_slice(&(b.len() as u16).to_be_bytes());
    v.extend_from_slice(b);
    w.write_all(&v).await
}

async fn read_frame(r: &mut (impl AsyncReadExt + Unpin)) -> io::Result<Vec<u8>> {
    let n = r.read_u16().await?;
    let mut b = vec![0; usize::from(n)];
    r.read_exact(&mut b).await?;
    Ok(b)
}

fn derive_key(password: &str) -> Result<[u8; 32], String> {
    let mut key = [0; 32];
    argon2::Argon2::default()
        .hash_password_into(password.as_bytes(), b"ExoIPtools LAN chat room", &mut key)
        .map_err(|e| e.to_string())?;
    Ok(key)
}

enum ConnError {
    /// The handshake failed: the other side uses another password.
    Password,
    Other,
}

impl From<io::Error> for ConnError {
    fn from(_: io::Error) -> Self {
        ConnError::Other
    }
}

fn open_udp() -> Result<UdpSocket, String> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).map_err(|e| e.to_string())?;
    // Two copies on one computer can both listen.
    let _ = s.set_reuse_address(true);
    #[cfg(unix)]
    let _ = s.set_reuse_port(true);
    s.set_broadcast(true).map_err(|e| e.to_string())?;
    s.set_nonblocking(true).map_err(|e| e.to_string())?;
    s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, PORT)).into())
        .map_err(|e| format!("UDP port {PORT} is not available: {e}"))?;
    UdpSocket::from_std(s.into()).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- the room

impl Room {
    /// Join: start listening and looking for others. Must run inside a tokio runtime.
    pub async fn join(
        me: Me,
        password: &str,
        downloads: Vec<PathBuf>,
        outbox: &Path,
        emit: impl Fn(ChatEvent) + Send + Sync + 'static,
    ) -> Result<Arc<Room>, String> {
        let room = Self::open(me, password, downloads, outbox, emit).await?;
        let mut udp = Arc::new(open_udp()?);
        let me = room.clone();
        room.spawn(async move {
            let mut wake = me.wake.subscribe();
            loop {
                tokio::select! {
                    _ = me.clone().announce(udp.clone()) => {}
                    _ = me.clone().hear(udp.clone()) => {}
                    _ = wake.changed() => {}
                }
                udp = loop {
                    match open_udp() {
                        Ok(u) => break Arc::new(u),
                        Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
                    }
                };
            }
        });
        Ok(room)
    }

    /// The room without discovery (tests connect by address).
    async fn open(
        me: Me,
        password: &str,
        downloads: Vec<PathBuf>,
        outbox: &Path,
        emit: impl Fn(ChatEvent) + Send + Sync + 'static,
    ) -> Result<Arc<Room>, String> {
        let name = clean_name(&me.name);
        if name.is_empty() {
            return Err("Enter your name".into());
        }
        let password = password.to_string();
        // Argon2 is slow on purpose.
        let psk = tokio::task::spawn_blocking(move || derive_key(&password)).await.map_err(|e| e.to_string())??;
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await.map_err(|e| format!("Cannot open a port: {e}"))?;
        let id = random_id();
        let room = Arc::new(Room {
            id,
            name,
            device: me.device,
            psk,
            port: listener.local_addr().map_err(|e| e.to_string())?.port().into(),
            emit: Box::new(emit),
            downloads,
            outbox: outbox.join(hex(&id)),
            stop: watch::channel(false).0,
            wake: watch::channel(0).0,
            seen: Mutex::default(),
            blocked: Mutex::new(me.blocked),
            next_link: AtomicU64::new(1),
            conns: Arc::new(Semaphore::new(MAX_CONNS)),
            peers: Mutex::default(),
            busy: Mutex::default(),
            retry_at: Mutex::default(),
            locked: Mutex::default(),
            gone: Mutex::default(),
            out: Mutex::default(),
            offered: Mutex::default(),
            incoming: Default::default(),
            sending: Mutex::default(),
        });
        room.spawn(room.clone().accept(listener));
        Ok(room)
    }

    /// Run a task until it ends or we leave the room.
    fn spawn(self: &Arc<Self>, f: impl Future<Output = ()> + Send + 'static) {
        let mut stop = self.stop.subscribe();
        tokio::spawn(async move {
            tokio::select! {
                _ = async { let _ = stop.wait_for(|s| *s).await; } => {}
                _ = f => {}
            }
        });
    }

    pub fn leave(&self) {
        let _ = self.stop.send(true);
        self.peers.lock().unwrap().clear();
        self.out.lock().unwrap().clear();
        let _ = std::fs::remove_dir_all(&self.outbox);
        // Half-received files.
        if let Ok(mut inc) = self.incoming.try_lock() {
            for (_, f) in inc.drain() {
                let _ = std::fs::remove_file(f.part);
            }
        }
    }

    /// iOS takes the sockets of a suspended app away: open them again and reconnect.
    pub fn wake(&self) {
        self.retry_at.lock().unwrap().clear();
        self.wake.send_modify(|n| *n += 1);
    }

    // ---------------- blocked people

    fn is_blocked(&self, id: &Id) -> bool {
        let Some(p) = self.seen.lock().unwrap().get(id).cloned() else { return false };
        self.blocked.lock().unwrap().iter().any(|b| b.is(&p))
    }

    /// Block someone met in this room. Returns the entry to keep for the next time.
    pub async fn block(&self, id: &str) -> Result<BlockedPerson, String> {
        let id = parse_id(id).ok_or("Unknown person")?;
        let p = self.seen.lock().unwrap().get(&id).cloned().ok_or("Unknown person")?;
        if !self.is_blocked(&id) {
            self.blocked.lock().unwrap().push(p.clone());
        }
        let links: Vec<u64> = self.peers.lock().unwrap().get(&id).map(|x| x.links.iter().map(|l| l.n).collect()).unwrap_or_default();
        for ((_, l), stop) in self.sending.lock().unwrap().iter() {
            if links.contains(l) {
                stop.store(true, Ordering::Relaxed);
            }
        }
        let files: Vec<String> = self.offered.lock().unwrap().iter().filter(|(_, f)| f.peer == id).map(|(k, _)| k.clone()).collect();
        for f in files {
            self.file_cancel(&f).await;
            self.offered.lock().unwrap().remove(&f);
        }
        self.emit_people();
        Ok(p)
    }

    pub fn set_blocked(&self, list: Vec<BlockedPerson>) {
        *self.blocked.lock().unwrap() = list;
        self.emit_people();
    }

    // ---------------- discovery

    fn beacon(&self, suite: &Suite, kind: u8) -> Vec<u8> {
        let mut b = suite.magic.to_vec();
        b.push(kind);
        b.extend_from_slice(&self.id);
        b.extend_from_slice(&self.port.load(Ordering::Relaxed).to_be_bytes());
        b
    }

    async fn announce(self: Arc<Self>, udp: Arc<UdpSocket>) {
        let mut told_blocked = false;
        for round in 0u32.. {
            let (mut ok, mut refused) = (0, 0);
            for (ip, prefix) in networks() {
                if ip.is_loopback() || prefix >= 31 || prefix < 8 {
                    continue;
                }
                let (net, m) = (u32::from(ip) & mask(prefix), mask(prefix));
                let mut count = |r: io::Result<usize>| match r {
                    Ok(_) => ok += 1,
                    // EHOSTUNREACH: how Apple's systems say "no Local Network permission".
                    Err(e) if cfg!(target_vendor = "apple") && e.raw_os_error() == Some(65) => refused += 1,
                    Err(_) => {}
                };
                // iOS allows broadcasts only with a special permission from Apple.
                if !cfg!(target_os = "ios") {
                    for s in SUITES {
                        count(udp.send_to(&self.beacon(s, 0), (Ipv4Addr::from(net | !m), PORT)).await);
                    }
                }
                // Every address of a small network: at once, then every 30 s (15 s on iOS).
                if round % (if cfg!(target_os = "ios") { 5 } else { 10 }) == 0 && prefix >= 22 {
                    for a in net + 1..(net | !m) {
                        if a != u32::from(ip) {
                            for s in SUITES {
                                let r = udp.send_to(&self.beacon(s, 0), (Ipv4Addr::from(a), PORT)).await;
                                if cfg!(target_os = "ios") {
                                    count(r);
                                }
                            }
                        }
                        if a % 16 == 0 {
                            tokio::time::sleep(Duration::from_millis(5)).await;
                        }
                    }
                }
            }
            // On iOS the first round runs while the system is still asking the user.
            if refused > 0 && ok == 0 && !told_blocked && !(cfg!(target_os = "ios") && round == 0) {
                told_blocked = true;
                (self.emit)(ChatEvent::Blocked);
            }
            // Forget copies with another password once they are gone.
            let before = self.locked.lock().unwrap().len();
            self.locked.lock().unwrap().retain(|_, t| t.elapsed() < Duration::from_secs(45));
            if self.locked.lock().unwrap().len() != before {
                self.emit_people();
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }

    async fn hear(self: Arc<Self>, udp: Arc<UdpSocket>) {
        let mut b = [0u8; 64];
        loop {
            let Ok((n, from)) = udp.recv_from(&mut b).await else {
                // Windows reports "port unreachable" answers to our own datagrams here.
                tokio::time::sleep(Duration::from_millis(1)).await;
                continue;
            };
            let Some(suite) = SUITES.into_iter().find(|s| n == 27 && b[..8] == s.magic[..]) else { continue };
            let id: Id = b[9..25].try_into().unwrap();
            let port = u16::from_be_bytes([b[25], b[26]]);
            if id == self.id || !on_link(from.ip()) {
                continue;
            }
            if b[8] == 0 {
                let _ = udp.send_to(&self.beacon(suite, 1), from).await;
            }
            self.meet(id, SocketAddr::new(from.ip(), port), suite);
        }
    }

    /// Connect to a copy we heard of, unless we are connected (or tried just now).
    fn meet(self: &Arc<Self>, id: Id, at: SocketAddr, suite: &'static Suite) {
        if self.peers.lock().unwrap().contains_key(&id) {
            return;
        }
        if self.retry_at.lock().unwrap().get(&id).is_some_and(|t| *t > Instant::now()) {
            return;
        }
        {
            let mut busy = self.busy.lock().unwrap();
            if busy.len() >= 16 || !busy.insert(id) {
                return;
            }
        }
        let me = self.clone();
        self.spawn(async move {
            let stream = tokio::time::timeout(Duration::from_secs(4), TcpStream::connect(at)).await;
            let mut wait = 5;
            if let Ok(Ok(s)) = stream {
                let me2 = me.clone();
                if let Err(ConnError::Password) = me.clone().talk(s, at.ip(), Some(suite), move || { me2.busy.lock().unwrap().remove(&id); }).await {
                    wait = 15;
                    let new = me.locked.lock().unwrap().insert(id, Instant::now()).is_none();
                    if new {
                        me.emit_people();
                    }
                }
            }
            let mut retry = me.retry_at.lock().unwrap();
            retry.retain(|_, t| *t > Instant::now());
            retry.insert(id, Instant::now() + Duration::from_secs(wait));
            drop(retry);
            me.busy.lock().unwrap().remove(&id);
        });
    }

    async fn accept(self: Arc<Self>, mut listener: TcpListener) {
        let mut wake = self.wake.subscribe();
        loop {
            let next = tokio::select! {
                r = listener.accept() => r,
                _ = wake.changed() => {
                    if let Ok(l) = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await {
                        self.port.store(l.local_addr().map_or(0, |a| a.port()), Ordering::Relaxed);
                        listener = l;
                    }
                    continue;
                }
            };
            let Ok((s, from)) = next else {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            };
            if !on_link(from.ip()) {
                continue;
            }
            let me = self.clone();
            self.spawn(async move {
                let _ = me.talk(s, from.ip(), None, || {}).await;
            });
        }
    }

    // ---------------- one connection

    /// `start`: we open the conversation with this suite. Otherwise the other side chooses.
    async fn handshake(&self, s: &mut TcpStream, start: Option<&Suite>) -> Result<snow::StatelessTransportState, ConnError> {
        let build = |suite: &Suite| -> Result<snow::HandshakeState, snow::Error> {
            #[cfg(target_os = "ios")]
            let b = snow::Builder::with_resolver(suite.noise.parse()?, Box::new(crate::applecrypto::Apple));
            #[cfg(not(target_os = "ios"))]
            let b = snow::Builder::new(suite.noise.parse()?);
            let b = b.prologue(PROLOGUE)?.psk(0, &self.psk)?;
            if start.is_some() { b.build_initiator() } else { b.build_responder() }
        };
        let mut buf = vec![0u8; 1024];
        let mut hs;
        if let Some(suite) = start {
            hs = build(suite).map_err(|_| ConnError::Other)?;
            let n = hs.write_message(&[], &mut buf).map_err(|_| ConnError::Other)?;
            write_frame(s, &buf[..n]).await?;
            // The other side hangs up when it cannot read our first message.
            let m = read_frame(s).await.map_err(|_| ConnError::Password)?;
            hs.read_message(&m, &mut buf).map_err(|_| ConnError::Password)?;
        } else {
            let m = read_frame(s).await?;
            hs = SUITES
                .into_iter()
                .filter_map(|s| build(s).ok())
                .find_map(|mut h| h.read_message(&m, &mut buf).is_ok().then_some(h))
                .ok_or(ConnError::Password)?;
            let n = hs.write_message(&[], &mut buf).map_err(|_| ConnError::Other)?;
            write_frame(s, &buf[..n]).await?;
        }
        hs.into_stateless_transport_mode().map_err(|_| ConnError::Other)
    }

    async fn talk(self: Arc<Self>, mut s: TcpStream, ip: IpAddr, start: Option<&Suite>, connected: impl FnOnce() + Send) -> Result<(), ConnError> {
        let _permit = self.conns.clone().try_acquire_owned().map_err(|_| ConnError::Other)?;
        let mut wake = self.wake.subscribe();
        let _ = s.set_nodelay(true);
        let noise = tokio::time::timeout(Duration::from_secs(6), self.handshake(&mut s, start))
            .await
            .map_err(|_| ConnError::Other)??;
        let noise = Arc::new(noise);
        let (mut r, mut w) = s.into_split();

        let (tx, mut rx) = mpsc::channel::<Packet>(16);
        let link = Link { n: self.next_link.fetch_add(1, Ordering::Relaxed), tx };
        link.send(&Msg::Hello { id: hex(&self.id), name: self.name.clone(), device: Some(self.device.clone()) }).await;
        let seal = noise.clone();
        let writer = async move {
            let mut nonce = 0u64;
            let mut buf = vec![0u8; 65_535];
            loop {
                let (kind, data) = match tokio::time::timeout(Duration::from_secs(5), rx.recv()).await {
                    Ok(Some(p)) => p,
                    Ok(None) => break,
                    Err(_) => (K_PING, vec![]),
                };
                let mut pieces: Vec<&[u8]> = data.chunks(PIECE).collect();
                if pieces.is_empty() {
                    pieces.push(&[]);
                }
                let last = pieces.len() - 1;
                for (i, p) in pieces.into_iter().enumerate() {
                    let mut plain = Vec::with_capacity(p.len() + 2);
                    plain.extend_from_slice(&[kind, u8::from(i == last)]);
                    plain.extend_from_slice(p);
                    let Ok(n) = seal.write_message(nonce, &plain, &mut buf) else { return };
                    nonce += 1;
                    let sent = tokio::time::timeout(Duration::from_secs(20), write_frame(&mut w, &buf[..n])).await;
                    if !matches!(sent, Ok(Ok(()))) {
                        return;
                    }
                }
            }
        };

        let me = self.clone();
        let l = link.clone();
        let reader = async move {
            let mut nonce = 0u64;
            let mut plain = vec![0u8; 65_535];
            let mut whole: Vec<u8> = vec![];
            let mut who: Option<Id> = None;
            let mut connected = Some(connected);
            // Pings come every 5 s; silence means the other side is gone (or asleep).
            while let Ok(Ok(f)) = tokio::time::timeout(Duration::from_secs(20), read_frame(&mut r)).await {
                let Ok(n) = noise.read_message(nonce, &f, &mut plain) else { break };
                nonce += 1;
                if n < 2 {
                    break;
                }
                let (kind, fin, data) = (plain[0], plain[1] == 1, &plain[2..n]);
                match (kind, who) {
                    (K_PING, _) => {}
                    (K_MSG, _) => {
                        if whole.len() + data.len() > MAX_MSG {
                            break;
                        }
                        whole.extend_from_slice(data);
                        if !fin {
                            continue;
                        }
                        let msg = serde_json::from_slice::<Msg>(&std::mem::take(&mut whole));
                        match (msg, who) {
                            (Ok(Msg::Hello { id, name, device }), None) => {
                                let Some(id) = parse_id(&id).filter(|i| *i != me.id) else { break };
                                let name = clean_name(&name);
                                let name = if name.is_empty() { ip.to_string() } else { name };
                                let device = device.filter(|d| parse_id(d).is_some());
                                let seen = BlockedPerson { device, ip: ip.to_string(), name: name.clone() };
                                {
                                    let mut all = me.seen.lock().unwrap();
                                    if all.len() >= 10_000 && !all.contains_key(&id) {
                                        break;
                                    }
                                    all.entry(id).or_insert(seen);
                                }
                                me.add_peer(id, name, ip, l.clone());
                                who = Some(id);
                                if let Some(f) = connected.take() {
                                    f();
                                }
                            }
                            (Ok(m), Some(id)) => me.clone().on_msg(id, &l, m).await,
                            // Unknown messages come from newer versions.
                            (Err(_), Some(_)) => {}
                            _ => break,
                        }
                    }
                    (K_FILE, Some(_)) if data.len() > 16 => {
                        let id = hex(&data[..16]);
                        me.on_chunk(&l, &id, &data[16..]).await;
                    }
                    _ => break,
                }
            }
            who
        };

        // Whichever side of the connection ends first ends the other.
        tokio::pin!(writer);
        let who = tokio::select! {
            who = reader => who,
            _ = &mut writer => None,
            _ = wake.changed() => None,
        };
        self.drop_link(who, link.n).await;
        Ok(())
    }

    fn add_peer(self: &Arc<Self>, id: Id, name: String, ip: IpAddr, link: Link) {
        let mut peers = self.peers.lock().unwrap();
        let p = peers.entry(id).or_insert(Peer { name: name.clone(), ip, links: vec![] });
        p.links.push(link.clone());
        drop(peers);
        self.locked.lock().unwrap().remove(&id);
        self.gone.lock().unwrap().remove(&id);
        self.emit_people();
        if self.is_blocked(&id) {
            return;
        }
        let missed: Vec<Msg> = self
            .out
            .lock()
            .unwrap()
            .iter_mut()
            .filter_map(|(file, f)| f.waiting.remove(&id).then(|| Msg::Offer { file: file.clone(), name: f.name.clone(), size: f.size }))
            .collect();
        if !missed.is_empty() {
            self.spawn(async move {
                for m in missed {
                    link.send(&m).await;
                }
            });
        }
    }

    async fn drop_link(&self, _who: Option<Id>, n: u64) {
        {
            let mut peers = self.peers.lock().unwrap();
            for p in peers.values_mut() {
                p.links.retain(|l| l.n != n);
            }
            let before = peers.len();
            peers.retain(|id, p| {
                if p.links.is_empty() {
                    self.gone.lock().unwrap().insert(*id, Instant::now());
                }
                !p.links.is_empty()
            });
            if peers.len() == before {
                // Another connection to the same person is still open, or it never got that far.
                drop(peers);
            } else {
                drop(peers);
                self.emit_people();
            }
        }
        self.sending.lock().unwrap().retain(|(_, l), stop| {
            if *l == n {
                stop.store(true, Ordering::Relaxed);
            }
            *l != n
        });
        let lost: Vec<String> = self.incoming.lock().await.iter().filter(|(_, f)| f.link == n).map(|(k, _)| k.clone()).collect();
        for file in lost {
            self.fail(&file, "The connection was lost").await;
        }
    }

    fn emit_people(&self) {
        let hidden: HashSet<Id> = {
            let all: Vec<Id> = self.peers.lock().unwrap().keys().copied().collect();
            all.into_iter().filter(|id| self.is_blocked(id)).collect()
        };
        let peers = self.peers.lock().unwrap();
        let mut people: Vec<Person> =
            peers.iter().filter(|(id, _)| !hidden.contains(*id)).map(|(id, p)| Person { id: hex(id), name: p.name.clone(), ip: p.ip.to_string() }).collect();
        let locked = self.locked.lock().unwrap().keys().filter(|id| !peers.contains_key(*id)).count();
        drop(peers);
        people.sort_by(|a, b| (a.name.to_lowercase(), &a.id).cmp(&(b.name.to_lowercase(), &b.id)));
        (self.emit)(ChatEvent::People { people, locked });
    }

    fn link_to(&self, id: &Id) -> Option<Link> {
        self.peers.lock().unwrap().get(id)?.links.first().cloned()
    }

    /// Send to everyone; returns how many it was handed to.
    async fn broadcast(&self, m: Msg) -> usize {
        let mut links: Vec<(Id, Link)> = self.peers.lock().unwrap().iter().filter_map(|(id, p)| Some((*id, p.links.first()?.clone()))).collect();
        links.retain(|(id, _)| !self.is_blocked(id));
        futures_util::future::join_all(links.iter().map(|(_, l)| l.send(&m))).await.into_iter().filter(|ok| *ok).count()
    }

    pub async fn say(&self, text: &str) -> Result<usize, String> {
        if text.trim().is_empty() {
            return Ok(0);
        }
        if text.len() > MAX_TEXT {
            return Err("This message is too long. Send it as a file.".into());
        }
        Ok(self.broadcast(Msg::Text { text: text.into() }).await)
    }

    // ---------------- files we offer

    pub fn file_begin(&self, name: &str, size: u64) -> Result<String, String> {
        if size > MAX_FILE {
            return Err("Files up to 1 GB can be sent.".into());
        }
        std::fs::create_dir_all(&self.outbox).map_err(|e| e.to_string())?;
        let file = hex(&random_id());
        let path = self.outbox.join(&file);
        std::fs::File::create(&path).map_err(|e| e.to_string())?;
        self.out.lock().unwrap().insert(file.clone(), OutFile { path, name: clean_file_name(name), size, written: 0, ready: false, waiting: HashSet::new() });
        Ok(file)
    }

    pub fn file_chunk(&self, file: &str, data: &[u8]) -> Result<(), String> {
        use std::io::Write;
        let mut out = self.out.lock().unwrap();
        let f = out.get_mut(file).filter(|f| !f.ready).ok_or("Unknown file")?;
        if f.written + data.len() as u64 > f.size {
            return Err("The file changed while it was read".into());
        }
        let mut h = std::fs::OpenOptions::new().append(true).open(&f.path).map_err(|e| e.to_string())?;
        h.write_all(data).map_err(|e| e.to_string())?;
        f.written += data.len() as u64;
        Ok(())
    }

    /// Offer the file to everyone here, and to those who dropped out in the last minutes once they return.
    pub async fn file_offer(&self, file: &str) -> Result<usize, String> {
        let waiting;
        let (name, size) = {
            let mut out = self.out.lock().unwrap();
            let f = out.get_mut(file).ok_or("Unknown file")?;
            if f.written != f.size {
                return Err("The file changed while it was read".into());
            }
            f.ready = true;
            let mut gone = self.gone.lock().unwrap();
            gone.retain(|_, t| t.elapsed() < Duration::from_secs(300));
            f.waiting = gone.keys().copied().collect();
            waiting = f.waiting.len();
            (f.name.clone(), f.size)
        };
        Ok(waiting + self.broadcast(Msg::Offer { file: file.into(), name, size }).await)
    }

    async fn send_file(self: Arc<Self>, file: String, link: Link) {
        let path = match self.out.lock().unwrap().get(&file) {
            Some(f) if f.ready => Some(f.path.clone()),
            _ => None,
        };
        let stop = Arc::new(AtomicBool::new(false));
        let key = (file.clone(), link.n);
        match self.sending.lock().unwrap().entry(key.clone()) {
            std::collections::hash_map::Entry::Occupied(_) => return, // asked twice: keep the running one and its stop flag
            std::collections::hash_map::Entry::Vacant(e) => e.insert(stop.clone()),
        };
        let copy = async {
            let mut f = tokio::fs::File::open(path?).await.ok()?;
            let id = parse_id(&file)?;
            loop {
                let mut b = vec![0u8; 16 + FILE_CHUNK];
                b[..16].copy_from_slice(&id);
                let n = f.read(&mut b[16..]).await.ok()?;
                if n == 0 {
                    return Some(());
                }
                b.truncate(16 + n);
                if stop.load(Ordering::Relaxed) {
                    return None;
                }
                link.tx.send((K_FILE, b)).await.ok()?;
            }
        };
        let ok = copy.await.is_some();
        self.sending.lock().unwrap().remove(&key);
        link.send(&if ok { Msg::End { file } } else { Msg::Stop { file } }).await;
    }

    // ---------------- files we receive

    pub async fn file_accept(&self, file: &str) -> Result<(), String> {
        let (peer, name, size) = {
            let o = self.offered.lock().unwrap();
            let f = o.get(file).ok_or("This file is no longer available")?;
            (f.peer, f.name.clone(), f.size)
        };
        let link = self.link_to(&peer).ok_or("The sender has left the chat")?;
        let mut incoming = self.incoming.lock().await;
        if incoming.contains_key(file) {
            return Ok(());
        }
        let mut error = String::from("No folder for downloads");
        for dir in &self.downloads {
            let part = dir.join(format!("{}.part", &file[..12.min(file.len())]));
            let made = match std::fs::create_dir_all(dir) {
                Ok(()) => tokio::fs::File::create(&part).await,
                Err(e) => Err(e),
            };
            match made {
                Ok(out) => {
                    incoming.insert(file.into(), InFile { link: link.n, out, part, name, size, got: 0, reported: Instant::now() });
                    drop(incoming);
                    if !link.send(&Msg::Accept { file: file.into() }).await {
                        self.fail(file, "The connection was lost").await;
                    }
                    return Ok(());
                }
                Err(e) => error = e.to_string(),
            }
        }
        Err(error)
    }

    /// Stop receiving a file.
    pub async fn file_cancel(&self, file: &str) {
        let n = self.incoming.lock().await.get(file).map(|f| f.link);
        self.fail(file, "Cancelled").await;
        let link = n.and_then(|n| self.peers.lock().unwrap().values().flat_map(|p| &p.links).find(|l| l.n == n).cloned());
        if let Some(l) = link {
            l.send(&Msg::Stop { file: file.into() }).await;
        }
    }

    async fn fail(&self, file: &str, why: &str) {
        if let Some(f) = self.incoming.lock().await.remove(file) {
            drop(f.out);
            let _ = std::fs::remove_file(&f.part);
            (self.emit)(ChatEvent::Failed { file: file.into(), message: why.into() });
        }
    }

    async fn on_chunk(&self, link: &Link, file: &str, data: &[u8]) {
        let mut inc = self.incoming.lock().await;
        // Chunks still under way after a cancel end up here too.
        let Some(f) = inc.get_mut(file).filter(|f| f.link == link.n) else { return };
        f.got += data.len() as u64;
        let bad = if f.got > f.size {
            Some("The file is larger than announced".to_string())
        } else {
            f.out.write_all(data).await.err().map(|e| e.to_string())
        };
        if let Some(why) = bad {
            drop(inc);
            self.fail(file, &why).await;
            link.send(&Msg::Stop { file: file.into() }).await;
            return;
        }
        if f.reported.elapsed() > Duration::from_millis(150) {
            f.reported = Instant::now();
            (self.emit)(ChatEvent::Progress { file: file.into(), done: f.got });
        }
    }

    async fn finish(&self, link: &Link, file: &str) {
        let mut inc = self.incoming.lock().await;
        if !inc.get(file).is_some_and(|f| f.link == link.n) {
            return;
        }
        let mut f = inc.remove(file).unwrap();
        drop(inc);
        let saved = async {
            if f.got != f.size {
                return Err(io::Error::other("The file arrived incomplete"));
            }
            f.out.flush().await?;
            f.out.sync_all().await?;
            drop(f.out);
            let path = create_unique(f.part.parent().unwrap_or(Path::new(".")), &f.name)?;
            if let Err(e) = std::fs::rename(&f.part, &path) {
                let _ = std::fs::remove_file(&path);
                return Err(e);
            }
            mark_downloaded(&path);
            Ok(path)
        };
        match saved.await {
            Ok(path) => {
                (self.emit)(ChatEvent::Progress { file: file.into(), done: f.size });
                (self.emit)(ChatEvent::Saved { file: file.into(), path: path.to_string_lossy().into_owned() });
                link.send(&Msg::Got { file: file.into() }).await;
            }
            Err(e) => {
                let _ = std::fs::remove_file(&f.part);
                (self.emit)(ChatEvent::Failed { file: file.into(), message: e.to_string() });
            }
        }
    }

    // ---------------- messages

    async fn on_msg(self: Arc<Self>, from: Id, link: &Link, m: Msg) {
        let Some((name, ip)) = self.peers.lock().unwrap().get(&from).map(|p| (p.name.clone(), p.ip.to_string())) else { return };
        if self.is_blocked(&from) {
            return;
        }
        let id = hex(&from);
        match m {
            Msg::Hello { .. } => {}
            Msg::Text { text } => {
                if text.len() <= MAX_TEXT {
                    (self.emit)(ChatEvent::Message { from: id, name, ip, text, at_ms: now_ms() });
                }
            }
            Msg::Offer { file, name: file_name, size } => {
                if parse_id(&file).is_none() || size > MAX_FILE {
                    return;
                }
                let file_name = clean_file_name(&file_name);
                {
                    let mut o = self.offered.lock().unwrap();
                    // Ids are random: a known one is a repeat, not a new file.
                    if o.len() >= 1000 || o.contains_key(&file) {
                        return;
                    }
                    o.insert(file.clone(), Offered { peer: from, name: file_name.clone(), size });
                }
                (self.emit)(ChatEvent::File { file, from: id, name, ip, file_name, size, at_ms: now_ms() });
            }
            Msg::Accept { file } => {
                let (me, link) = (self.clone(), link.clone());
                self.spawn(async move { me.send_file(file, link).await });
            }
            Msg::End { file } => self.finish(link, &file).await,
            Msg::Got { file } => {
                if self.out.lock().unwrap().contains_key(&file) {
                    (self.emit)(ChatEvent::Delivered { file, name });
                }
            }
            Msg::Stop { file } => {
                if let Some(s) = self.sending.lock().unwrap().get(&(file.clone(), link.n)) {
                    s.store(true, Ordering::Relaxed);
                }
                let ours = self.incoming.lock().await.get(&file).is_some_and(|f| f.link == link.n);
                if ours {
                    self.fail(&file, "The sender could not send the file").await;
                }
            }
        }
    }
}

fn parse_id(s: &str) -> Option<Id> {
    if s.len() != 32 || !s.is_ascii() {
        return None;
    }
    let mut id = [0; 16];
    for (i, b) in id.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Side {
        room: Arc<Room>,
        ev: mpsc::UnboundedReceiver<ChatEvent>,
        dir: PathBuf,
    }

    async fn side(name: &str, password: &str) -> Side {
        let dir = std::env::temp_dir().join(format!("exochat-{}", hex(&random_id())));
        let (tx, ev) = mpsc::unbounded_channel();
        let room = Room::open(Me { name: name.into(), device: hex(&random_id()), blocked: vec![] }, password, vec![dir.join("in")], &dir.join("out"), move |e| { let _ = tx.send(e); }).await.unwrap();
        Side { room, ev, dir }
    }

    impl Side {
        fn meet(&self, o: &Side) {
            self.meet_with(o, &NEW);
        }
        fn meet_with(&self, o: &Side, suite: &'static Suite) {
            self.room.meet(o.room.id, (Ipv4Addr::LOCALHOST, o.room.port.load(Ordering::Relaxed)).into(), suite);
        }
        async fn wait<T>(&mut self, f: impl Fn(&ChatEvent) -> Option<T>) -> T {
            tokio::time::timeout(Duration::from_secs(20), async {
                loop {
                    let e = self.ev.recv().await.expect("room closed");
                    if let Some(v) = f(&e) {
                        return v;
                    }
                }
            })
            .await
            .expect("event in time")
        }
        async fn people(&mut self, n: usize) -> Vec<Person> {
            self.wait(|e| match e { ChatEvent::People { people, .. } if people.len() == n => Some(people.clone()), _ => None }).await
        }
    }

    impl Drop for Side {
        fn drop(&mut self) {
            self.room.leave();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn chat_between_three() {
        let (mut a, mut b, mut c) = tokio::join!(side("Anna", "pw"), side("Борис", "pw"), side("C", "pw"));
        a.meet(&b);
        b.meet(&a); // both at once: two connections, one person
        c.meet_with(&a, &OLD); // as 0.12 does
        c.meet(&b);
        a.people(2).await;
        b.people(2).await;
        assert_eq!(c.people(2).await[0].name, "Anna");
        // Longer than one Noise message, and not ASCII.
        let long = "маршрут → ".repeat(9000);
        assert_eq!(a.room.say(&long).await.unwrap(), 2);
        for s in [&mut b, &mut c] {
            let (n, t) = s.wait(|e| match e { ChatEvent::Message { name, text, .. } => Some((name.clone(), text.clone())), _ => None }).await;
            assert_eq!((n.as_str(), t == long), ("Anna", true));
        }
        assert!(a.room.say(&"x".repeat(MAX_TEXT + 1)).await.is_err());
        // Leaving is noticed by the others.
        c.room.leave();
        a.people(1).await;
        b.people(1).await;
        assert_eq!(b.room.say("bye").await.unwrap(), 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn other_password_stays_out() {
        let (mut a, b) = tokio::join!(side("A", "one"), side("B", "two"));
        a.meet(&b);
        let n = a.wait(|e| match e { ChatEvent::People { people, locked } => Some((people.len(), *locked)), _ => None }).await;
        assert_eq!(n, (0, 1));
        assert!(b.room.peers.lock().unwrap().is_empty());
        assert_eq!(a.room.say("hello").await.unwrap(), 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn file_goes_only_to_who_accepts() {
        let (mut a, mut b, mut c) = tokio::join!(side("A", ""), side("B", ""), side("C", ""));
        b.meet(&a);
        c.meet(&a);
        a.people(2).await;
        let data: Vec<u8> = (0..5_000_003u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect();
        let f = a.room.file_begin("../../отчёт.txt", data.len() as u64).unwrap();
        for p in data.chunks(700_000) {
            a.room.file_chunk(&f, p).unwrap();
        }
        assert!(a.room.file_chunk(&f, b"more").is_err());
        assert_eq!(a.room.file_offer(&f).await.unwrap(), 2);
        let offer = |e: &ChatEvent| match e { ChatEvent::File { file, file_name, size, .. } => Some((file.clone(), file_name.clone(), *size)), _ => None };
        assert_eq!(b.wait(offer).await, (f.clone(), "отчёт.txt".into(), data.len() as u64));
        c.wait(offer).await;
        for want in ["отчёт.txt", "отчёт (2).txt"] {
            b.room.file_accept(&f).await.unwrap();
            // While a file is on its way, messages still get through.
            assert_eq!(a.room.say("during").await.unwrap(), 2);
            let path = b.wait(|e| match e { ChatEvent::Saved { path, .. } => Some(path.clone()), ChatEvent::Failed { message, .. } => panic!("{message}"), _ => None }).await;
            assert!(path.ends_with(want), "{path}");
            assert!(std::fs::read(&path).unwrap() == data);
            assert_eq!(a.wait(|e| match e { ChatEvent::Delivered { name, .. } => Some(name.clone()), _ => None }).await, "B");
        }
        assert!(!c.dir.join("in").exists());
        assert_eq!(std::fs::read_dir(b.dir.join("in")).unwrap().count(), 2, "no .part left");
        // An empty file, and a file whose sender is gone.
        let empty = a.room.file_begin("empty", 0).unwrap();
        a.room.file_offer(&empty).await.unwrap();
        b.wait(offer).await;
        b.room.file_accept(&empty).await.unwrap();
        b.wait(|e| matches!(e, ChatEvent::Saved { .. }).then_some(())).await;
        a.room.leave();
        c.people(0).await;
        assert!(c.room.file_accept(&f).await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cancelled_file_leaves_nothing() {
        let (mut a, mut b) = tokio::join!(side("A", ""), side("B", ""));
        b.meet(&a);
        a.people(1).await;
        let size = 200_000_000;
        let f = a.room.file_begin("big.bin", size).unwrap();
        for _ in 0..200 {
            a.room.file_chunk(&f, &vec![7; 1_000_000]).unwrap();
        }
        a.room.file_offer(&f).await.unwrap();
        b.wait(|e| matches!(e, ChatEvent::File { .. }).then_some(())).await;
        b.room.file_accept(&f).await.unwrap();
        b.wait(|e| matches!(e, ChatEvent::Progress { .. }).then_some(())).await;
        b.room.file_cancel(&f).await;
        b.wait(|e| matches!(e, ChatEvent::Failed { .. }).then_some(())).await;
        assert_eq!(std::fs::read_dir(b.dir.join("in")).unwrap().count(), 0);
        // The connection survives.
        a.room.say("still here").await.unwrap();
        b.wait(|e| matches!(e, ChatEvent::Message { .. }).then_some(())).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn offer_waits_for_who_dropped_out() {
        let (mut a, mut b) = tokio::join!(side("A", ""), side("B", ""));
        a.meet(&b);
        a.people(1).await;
        let n = a.room.link_to(&b.room.id).unwrap().n;
        a.room.drop_link(None, n).await;
        a.people(0).await;
        let f = a.room.file_begin("photo.jpg", 3).unwrap();
        a.room.file_chunk(&f, b"abc").unwrap();
        assert_eq!(a.room.file_offer(&f).await.unwrap(), 1);
        let c = side("C", "").await; // a newcomer does not get it
        c.meet(&a);
        a.people(1).await;
        b.meet(&c);
        b.room.peers.lock().unwrap().remove(&a.room.id);
        b.meet(&a);
        b.wait(|e| matches!(e, ChatEvent::File { .. }).then_some(())).await;
        assert!(c.room.offered.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn blocked_people_are_not_heard() {
        let (mut a, mut b, mut c) = tokio::join!(side("A", ""), side("B", ""), side("C", ""));
        b.meet(&a);
        c.meet(&a);
        c.meet(&b);
        a.people(2).await;
        b.people(2).await;
        c.people(2).await;
        let text = |e: &ChatEvent| match e { ChatEvent::Message { from, text, .. } => Some((from.clone(), text.clone())), ChatEvent::File { file_name, .. } => Some(("file".into(), file_name.clone())), _ => None };
        b.room.say("bad").await.unwrap();
        let (bid, _) = a.wait(text).await;
        assert_eq!(bid, hex(&b.room.id));
        let entry = a.room.block(&bid).await.unwrap();
        assert_eq!((entry.name.as_str(), entry.device.as_deref()), ("B", Some(b.room.device.as_str())));
        assert_eq!(a.people(1).await[0].name, "C");
        // B talks and offers a file, then C talks: A hears only C. A talks: only C hears it.
        b.room.say("again").await.unwrap();
        let f = b.room.file_begin("x.txt", 0).unwrap();
        b.room.file_offer(&f).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        c.room.say("hello").await.unwrap();
        assert_eq!(a.wait(text).await.1, "hello");
        assert_eq!(a.room.say("for C").await.unwrap(), 1);
        // The same device is still blocked after a restart of both, and by address when it has no id.
        assert!(entry.is(&BlockedPerson { device: entry.device.clone(), ip: "10.0.0.9".into(), name: "new name".into() }));
        assert!(!entry.is(&BlockedPerson { device: Some("0".repeat(32)), ..entry.clone() }));
        assert!(entry.is(&BlockedPerson { device: None, ..entry.clone() }));
        a.room.set_blocked(vec![]);
        a.people(2).await;
        b.room.say("sorry").await.unwrap();
        assert_eq!(a.wait(text).await.1, "sorry");
        assert!(a.room.block("nobody").await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn wakes_up_with_new_sockets() {
        let (mut a, mut b) = tokio::join!(side("A", ""), side("B", ""));
        b.meet(&a);
        a.people(1).await;
        b.people(1).await;
        let port = a.room.port.load(Ordering::Relaxed);
        a.room.wake();
        a.people(0).await;
        b.people(0).await;
        tokio::time::timeout(Duration::from_secs(5), async { while a.room.port.load(Ordering::Relaxed) == port { tokio::time::sleep(Duration::from_millis(10)).await } }).await.unwrap();
        b.room.retry_at.lock().unwrap().clear();
        b.room.busy.lock().unwrap().clear();
        b.meet(&a);
        b.people(1).await;
        assert_eq!(b.room.say("back").await.unwrap(), 1);
        a.wait(|e| matches!(e, ChatEvent::Message { .. }).then_some(())).await;
    }

    /// Someone to talk to when testing a phone: `cargo test --lib chat_partner -- --ignored --nocapture`
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn chat_partner() {
        let dir = std::env::temp_dir().join("exochat-partner");
        let (tx, mut ev) = mpsc::unbounded_channel();
        let me = Me { name: "Partner".into(), device: "ab".repeat(16), blocked: vec![] };
        let room = Room::join(me, "", vec![dir.join("in")], &dir.join("out"), move |e| { let _ = tx.send(e); }).await.unwrap();
        let end = Instant::now() + Duration::from_secs(1500);
        while let Ok(Some(e)) = tokio::time::timeout_at(end.into(), ev.recv()).await {
            println!("{e:?}");
            match e {
                ChatEvent::Message { text, .. } if text == "file" => {
                    let f = room.file_begin("hello.txt", 3_000_000).unwrap();
                    room.file_chunk(&f, &vec![b'x'; 3_000_000]).unwrap();
                    room.file_offer(&f).await.unwrap();
                }
                ChatEvent::Message { text, .. } => {
                    room.say(&format!("You wrote: {text}")).await.unwrap();
                }
                ChatEvent::File { file, .. } => room.file_accept(&file).await.unwrap(),
                _ => {}
            }
        }
    }

    #[test]
    fn hello_of_old_versions_is_understood() {
        let m = serde_json::from_str::<Msg>(r#"{"t":"hello","id":"x","name":"Old"}"#).unwrap();
        assert!(matches!(m, Msg::Hello { device: None, .. }));
    }

    #[tokio::test]
    async fn strangers_bytes_are_ignored() {
        let mut a = side("A", "").await;
        for junk in [&b"GET / HTTP/1.1\r\n\r\n"[..], &[0xff; 3000], &[0, 0], &[]] {
            let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, a.room.port.load(Ordering::Relaxed))).await.unwrap();
            let _ = s.write_all(junk).await;
        }
        let b = side("B", "").await;
        b.meet(&a);
        a.people(1).await;
    }

    #[test]
    fn names_are_made_safe() {
        for (i, o) in [
            ("report.txt", "report.txt"),
            ("../../etc/passwd", "passwd"),
            ("C:\\Windows\\x.dll", "x.dll"),
            (".bashrc", "bashrc"),
            ("con.txt", "_con.txt"),
            ("LPT1", "_LPT1"),
            ("a:b?.txt", "a_b_.txt"),
            ("..", "file"),
            ("", "file"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
            ("nul.tar.gz", "_nul.tar.gz"),
            ("end. . ", "end"),
        ] {
            assert_eq!(clean_file_name(i), o, "{i:?}");
        }
        assert_eq!(clean_file_name(&"я".repeat(500)).chars().count(), 100);
        assert_eq!(clean_name("  Ян\n\u{202e} "), "Ян");
    }
}
