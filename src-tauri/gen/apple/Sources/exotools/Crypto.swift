// The system's encryption for the LAN chat, called from Rust (src/applecrypto.rs).
import CryptoKit
import Foundation

private func data(_ p: UnsafePointer<UInt8>, _ n: Int) -> Data { n == 0 ? Data() : Data(bytes: p, count: n) }

@_cdecl("exo_x25519_public")
public func x25519Public(_ key: UnsafePointer<UInt8>, _ out: UnsafeMutablePointer<UInt8>) -> Bool {
  guard let k = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data(key, 32)) else { return false }
  k.publicKey.rawRepresentation.copyBytes(to: out, count: 32)
  return true
}

@_cdecl("exo_x25519_shared")
public func x25519Shared(_ key: UnsafePointer<UInt8>, _ other: UnsafePointer<UInt8>, _ out: UnsafeMutablePointer<UInt8>) -> Bool {
  guard let k = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data(key, 32)),
    let p = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: data(other, 32)),
    let s = try? k.sharedSecretFromKeyAgreement(with: p)
  else { return false }
  s.withUnsafeBytes { out.update(from: $0.bindMemory(to: UInt8.self).baseAddress!, count: 32) }
  return true
}

@_cdecl("exo_chacha_seal")
public func chachaSeal(
  _ key: UnsafePointer<UInt8>, _ nonce: UnsafePointer<UInt8>, _ auth: UnsafePointer<UInt8>, _ authLen: Int,
  _ input: UnsafePointer<UInt8>, _ len: Int, _ out: UnsafeMutablePointer<UInt8>
) -> Bool {
  guard let n = try? ChaChaPoly.Nonce(data: data(nonce, 12)),
    let box = try? ChaChaPoly.seal(data(input, len), using: SymmetricKey(data: data(key, 32)), nonce: n, authenticating: data(auth, authLen))
  else { return false }
  box.ciphertext.copyBytes(to: out, count: len)
  box.tag.copyBytes(to: out + len, count: 16)
  return true
}

@_cdecl("exo_chacha_open")
public func chachaOpen(
  _ key: UnsafePointer<UInt8>, _ nonce: UnsafePointer<UInt8>, _ auth: UnsafePointer<UInt8>, _ authLen: Int,
  _ input: UnsafePointer<UInt8>, _ len: Int, _ out: UnsafeMutablePointer<UInt8>
) -> Bool {
  guard len >= 16, let n = try? ChaChaPoly.Nonce(data: data(nonce, 12)),
    let box = try? ChaChaPoly.SealedBox(nonce: n, ciphertext: data(input, len - 16), tag: data(input + (len - 16), 16)),
    let plain = try? ChaChaPoly.open(box, using: SymmetricKey(data: data(key, 32)), authenticating: data(auth, authLen))
  else { return false }
  plain.copyBytes(to: out, count: plain.count)
  return true
}
