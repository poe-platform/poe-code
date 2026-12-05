# safe-bash-checksum-engine

Portable Rust/WebAssembly digests shared with native Safe Bash: MD5, SHA-1, SHA-2 (including SHA-512/224 and SHA-512/256), SHA-3, BLAKE2b, SM3, RIPEMD-128/160/256/320, POSIX CRC, CRC32, BSD and SysV checksums. Inputs stream through a fixed 64 KiB buffer without filesystem or network access. Import `sha256` from `safe-bash-checksum-engine/sha256`, `sha1` from `safe-bash-checksum-engine/sha1`, or `md5` from `safe-bash-checksum-engine/md5` for hashing without command registration, or use `createHasher("sha512")` or `createHasher("ripemd160")` from `safe-bash-checksum-engine` for another digest; call the function with bytes, or use `.create()` for incremental `update`, `clone`, `digest`, `digestInto` and `destroy`. Use `hmac("sha256", key, input)` from `safe-bash-checksum-engine` for keyed MD5, SHA-1, SHA-256, SHA-384 or SHA-512 digests with the same Rust core as native Safe Bash. Use `createHmac("sha256", key)` for incremental keyed digests, or `RustHash.pbkdf2("sha256", password, salt, iterations, length)` to derive password-based keys with that same core.

Use `crc32(bytes, previous = 0)` from `safe-bash-checksum-engine/crc32` for ZIP and PNG checksums. Pass the previous result to continue over chunks; the unsigned result matches zlib and uses the same Rust core as native CRC32 checksums.

Use `crc32Be(bytes, previous = 0)` from `safe-bash-checksum-engine/crc32-be` for non-reflected CRC32 without a final XOR. MPEG-2 starts at `0xffffffff`; Ogg and NUT start at zero. Pass the previous result to continue over chunks. POSIX checksums share this Rust calculation before their length suffix and final complement.

Use `adler32(bytes, previous = 1)` from `safe-bash-checksum-engine/adler32` for zlib and FFmpeg checksums. Pass zero initially for FFmpeg frame CRCs, or the previous result to continue over chunks. Native compression and WebAssembly share the same Rust implementation.

Use `createHasher("murmur3")` for FFmpeg-compatible MurmurHash3 x64/128. It uses FFmpeg's fixed 64-bit seed and little-endian digest words, with the same incremental and clone APIs as the other hashes.

`RustAes` from `safe-bash-checksum-engine/aes` applies WinZip AES counters to byte chunks with `xorZipCtr(bytes, position)`. Use `encryptCbc(bytes, iv)` and `decryptCbc(bytes, iv)` for CBC with PKCS#7 padding, or pass `false` as the third argument for complete unpadded blocks. These methods preserve caller buffers and share the native Rust AES core used by OpenSSL and PDF encryption. Call `destroy()` when finished to erase its key schedule.

`RustZipCrypto` from `safe-bash-checksum-engine/zip-crypto` shares traditional PKZIP encryption with native Safe Bash. Feed password bytes to `updateKey`, then call `transform(bytes, false)` to encrypt or `transform(bytes, true)` to decrypt while preserving the input. Call `destroy()` to erase the key state; archive callers validate the encryption header and payload CRC.
