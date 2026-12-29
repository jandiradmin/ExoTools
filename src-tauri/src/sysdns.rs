//! The DNS servers the system uses. iPhone and iPad have no /etc/resolv.conf: there libresolv is asked.

use hickory_resolver::config::{ResolverConfig, ResolverOpts};
use hickory_resolver::TokioAsyncResolver;

#[cfg(not(target_os = "ios"))]
pub fn config() -> Result<(ResolverConfig, ResolverOpts), String> {
    hickory_resolver::system_conf::read_system_conf().map_err(|e| e.to_string())
}

#[cfg(target_os = "ios")]
pub fn config() -> Result<(ResolverConfig, ResolverOpts), String> {
    apple::config()
}

pub fn resolver() -> Result<TokioAsyncResolver, String> {
    let (cfg, opts) = config()?;
    Ok(TokioAsyncResolver::tokio(cfg, opts))
}

// Also built on macOS for its test.
#[cfg(any(target_os = "ios", all(test, target_os = "macos")))]
mod apple {
    use super::*;
    use hickory_resolver::config::{NameServerConfig, Protocol};
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6};

    /// `struct __res_state` of <resolv.h>: 552 bytes on 64-bit, with room to spare.
    #[repr(C, align(16))]
    struct State([u8; 1024]);
    /// `union res_sockaddr_union`: 128 bytes.
    #[repr(C, align(8))]
    #[derive(Clone, Copy)]
    struct Addr([u8; 128]);
    const MAX: usize = 8;

    #[link(name = "resolv")]
    unsafe extern "C" {
        fn res_9_ninit(state: *mut State) -> libc::c_int;
        fn res_9_getservers(state: *mut State, set: *mut Addr, count: libc::c_int) -> libc::c_int;
        fn res_9_ndestroy(state: *mut State);
    }

    pub fn servers() -> Vec<SocketAddr> {
        let mut state = State([0; 1024]);
        let mut set = [Addr([0; 128]); MAX];
        // SAFETY: the state is zeroed and large enough, and destroyed only after it was set up;
        // `set` has as many places as the count says.
        let n = unsafe {
            if res_9_ninit(&mut state) != 0 {
                return Vec::new();
            }
            let n = res_9_getservers(&mut state, set.as_mut_ptr(), MAX as libc::c_int);
            res_9_ndestroy(&mut state);
            n
        };
        set.iter().take(n.max(0) as usize).filter_map(address).collect()
    }

    fn address(a: &Addr) -> Option<SocketAddr> {
        // SAFETY: the union is larger than both, and its family says which one it holds.
        let found: SocketAddr = match i32::from(a.0[1]) {
            libc::AF_INET => {
                let s: libc::sockaddr_in = unsafe { std::ptr::read_unaligned(a.0.as_ptr().cast()) };
                (Ipv4Addr::from(u32::from_be(s.sin_addr.s_addr)), u16::from_be(s.sin_port)).into()
            }
            libc::AF_INET6 => {
                let s: libc::sockaddr_in6 = unsafe { std::ptr::read_unaligned(a.0.as_ptr().cast()) };
                // The scope says which interface a link-local (fe80::) router is on.
                SocketAddrV6::new(Ipv6Addr::from(s.sin6_addr.s6_addr), u16::from_be(s.sin6_port), 0, s.sin6_scope_id).into()
            }
            _ => return None,
        };
        (!found.ip().is_unspecified()).then_some(found)
    }

    pub fn config() -> Result<(ResolverConfig, ResolverOpts), String> {
        let mut cfg = ResolverConfig::new();
        for mut s in servers() {
            if s.port() == 0 {
                s.set_port(53);
            }
            cfg.add_name_server(NameServerConfig::new(s, Protocol::Udp));
            cfg.add_name_server(NameServerConfig::new(s, Protocol::Tcp));
        }
        if cfg.name_servers().is_empty() {
            return Err("The system names no DNS server: enter one, for example 1.1.1.1".into());
        }
        Ok((cfg, ResolverOpts::default()))
    }

    #[cfg(test)]
    #[test]
    fn same_servers_as_resolv_conf() {
        let Ok((file, _)) = super::config() else { return };
        let mut want: Vec<_> = file.name_servers().iter().map(|n| n.socket_addr.ip()).collect();
        want.dedup();
        let mut got: Vec<_> = config().unwrap().0.name_servers().iter().map(|n| n.socket_addr.ip()).collect();
        got.dedup();
        assert_eq!(got, want);
    }
}
