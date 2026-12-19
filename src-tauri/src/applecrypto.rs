//! iPhone and iPad: the chat's encryption comes from the system (CryptoKit, CommonCrypto), not from code in the app.
//! CryptoKit is Swift only, so `Crypto.swift` wraps it and `main.mm` hands the functions over at start.

use snow::params::{CipherChoice, DHChoice, HashChoice};
use snow::resolvers::CryptoResolver;
use snow::types::{Cipher, Dh, Hash, Random};
use std::sync::OnceLock;

type Public = extern "C" fn(*const u8, *mut u8) -> bool;
type Shared = extern "C" fn(*const u8, *const u8, *mut u8) -> bool;
/// key, nonce (12 bytes), associated data, its length, input, its length, output
type Aead = extern "C" fn(*const u8, *const u8, *const u8, usize, *const u8, usize, *mut u8) -> bool;

struct System {
    public: Public,
    shared: Shared,
    seal: Aead,
    open: Aead,
}
static SYSTEM: OnceLock<System> = OnceLock::new();

#[unsafe(no_mangle)]
pub extern "C" fn exo_crypto_set(public: Public, shared: Shared, seal: Aead, open: Aead) {
    let _ = SYSTEM.set(System { public, shared, seal, open });
}

fn system() -> &'static System {
    SYSTEM.get().expect("main.mm sets the system's encryption")
}

unsafe extern "C" {
    fn CC_SHA256(data: *const u8, len: u32, md: *mut u8) -> *mut u8;
}

pub struct Apple;

impl CryptoResolver for Apple {
    fn resolve_rng(&self) -> Option<Box<dyn Random>> {
        Some(Box::new(Rng))
    }
    fn resolve_dh(&self, c: &DHChoice) -> Option<Box<dyn Dh>> {
        matches!(c, DHChoice::Curve25519).then(|| Box::new(X25519::default()) as _)
    }
    fn resolve_hash(&self, c: &HashChoice) -> Option<Box<dyn Hash>> {
        matches!(c, HashChoice::SHA256).then(|| Box::new(Sha256::default()) as _)
    }
    fn resolve_cipher(&self, c: &CipherChoice) -> Option<Box<dyn Cipher>> {
        matches!(c, CipherChoice::ChaChaPoly).then(|| Box::new(ChaCha::default()) as _)
    }
}

struct Rng;
impl Random for Rng {
    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), snow::Error> {
        getrandom::fill(dest).map_err(|_| snow::Error::Rng)
    }
}

#[derive(Default)]
struct X25519 {
    private: [u8; 32],
    public: [u8; 32],
}
impl X25519 {
    fn derive(&mut self) -> bool {
        (system().public)(self.private.as_ptr(), self.public.as_mut_ptr())
    }
}
impl Dh for X25519 {
    fn name(&self) -> &'static str {
        "25519"
    }
    fn pub_len(&self) -> usize {
        32
    }
    fn priv_len(&self) -> usize {
        32
    }
    fn set(&mut self, key: &[u8]) {
        self.private.copy_from_slice(&key[..32]);
        self.derive();
    }
    fn generate(&mut self, rng: &mut dyn Random) -> Result<(), snow::Error> {
        rng.try_fill_bytes(&mut self.private)?;
        if self.derive() { Ok(()) } else { Err(snow::Error::Dh) }
    }
    fn pubkey(&self) -> &[u8] {
        &self.public
    }
    fn privkey(&self) -> &[u8] {
        &self.private
    }
    fn dh(&self, public: &[u8], out: &mut [u8]) -> Result<(), snow::Error> {
        if public.len() < 32 || out.len() < 32 || !(system().shared)(self.private.as_ptr(), public.as_ptr(), out.as_mut_ptr()) {
            return Err(snow::Error::Dh);
        }
        Ok(())
    }
}

#[derive(Default)]
struct Sha256(Vec<u8>);
impl Hash for Sha256 {
    fn name(&self) -> &'static str {
        "SHA256"
    }
    fn block_len(&self) -> usize {
        64
    }
    fn hash_len(&self) -> usize {
        32
    }
    fn reset(&mut self) {
        self.0.clear();
    }
    fn input(&mut self, data: &[u8]) {
        self.0.extend_from_slice(data);
    }
    fn result(&mut self, out: &mut [u8]) {
        assert!(out.len() >= 32);
        unsafe { CC_SHA256(self.0.as_ptr(), self.0.len() as u32, out.as_mut_ptr()) };
        self.0.clear();
    }
}

#[derive(Default)]
struct ChaCha([u8; 32]);

fn nonce(n: u64) -> [u8; 12] {
    let mut b = [0; 12];
    b[4..].copy_from_slice(&n.to_le_bytes());
    b
}
impl Cipher for ChaCha {
    fn name(&self) -> &'static str {
        "ChaChaPoly"
    }
    fn set(&mut self, key: &[u8; 32]) {
        self.0 = *key;
    }
    fn encrypt(&self, n: u64, auth: &[u8], plain: &[u8], out: &mut [u8]) -> usize {
        let len = plain.len() + 16;
        assert!(out.len() >= len);
        let ok = (system().seal)(self.0.as_ptr(), nonce(n).as_ptr(), auth.as_ptr(), auth.len(), plain.as_ptr(), plain.len(), out.as_mut_ptr());
        assert!(ok, "the system could not encrypt");
        len
    }
    fn decrypt(&self, n: u64, auth: &[u8], sealed: &[u8], out: &mut [u8]) -> Result<usize, snow::Error> {
        let Some(len) = sealed.len().checked_sub(16).filter(|l| out.len() >= *l) else { return Err(snow::Error::Decrypt) };
        if (system().open)(self.0.as_ptr(), nonce(n).as_ptr(), auth.as_ptr(), auth.len(), sealed.as_ptr(), sealed.len(), out.as_mut_ptr()) {
            Ok(len)
        } else {
            Err(snow::Error::Decrypt)
        }
    }
}
