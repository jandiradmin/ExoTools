#include "bindings/bindings.h"
#include <stddef.h>
#include <stdint.h>

extern "C" {
// Crypto.swift
bool exo_x25519_public(const uint8_t *, uint8_t *);
bool exo_x25519_shared(const uint8_t *, const uint8_t *, uint8_t *);
bool exo_chacha_seal(const uint8_t *, const uint8_t *, const uint8_t *, size_t, const uint8_t *, size_t, uint8_t *);
bool exo_chacha_open(const uint8_t *, const uint8_t *, const uint8_t *, size_t, const uint8_t *, size_t, uint8_t *);
// applecrypto.rs
void exo_crypto_set(decltype(&exo_x25519_public), decltype(&exo_x25519_shared), decltype(&exo_chacha_seal), decltype(&exo_chacha_open));
}

int main(int argc, char * argv[]) {
	exo_crypto_set(exo_x25519_public, exo_x25519_shared, exo_chacha_seal, exo_chacha_open);
	ffi::start_app();
	return 0;
}
