/*
 * bl_crypto.h - CRC-32 (routes, run files) and HMAC-SHA256 (the shared key, PROTOCOL.md 4).
 * Plain C, no board calls: the PC unit tests run it with the protocol's test values.
 */
#ifndef BL_CRYPTO_H
#define BL_CRYPTO_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* CRC-32 as in zlib: start with crc = 0, feed the bytes in as many calls as you like. */
uint32_t bl_crc32(uint32_t crc, const void *data, size_t len);

/* The CRC as 8 lowercase hex digits plus '\0'. */
void bl_crc_hex(uint32_t crc, char out[9]);

/* HMAC-SHA256(key, msg): the full 32-byte answer. */
void bl_hmac_sha256(const char *key, size_t key_len, const char *msg, size_t msg_len, uint8_t out[32]);

/* The answer to a challenge (auth.mac): first 16 lowercase hex digits of the HMAC, plus '\0'. */
void bl_auth_mac(const char *key, const char *nonce, char out[17]);

#ifdef __cplusplus
}
#endif

#endif /* BL_CRYPTO_H */
