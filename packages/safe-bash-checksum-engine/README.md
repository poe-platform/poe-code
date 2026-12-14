# Hashes and cryptographic byte primitives

Compute digests over byte values or streams using the same Rust implementation in native and WebAssembly consumers. Safe Bash uses this engine for checksum commands, archive integrity, and cryptographic operations.

```mermaid
flowchart LR
    A["Bytes or streamed chunks"]
    B["Rust hash or cryptographic state"]
    C["Digest, signature, or transformed bytes"]
    A --> B --> C
```

| Need                            | API                                          |
| ------------------------------- | -------------------------------------------- |
| SHA-256, SHA-1, MD5             | Dedicated `/sha256`, `/sha1`, `/md5` imports |
| Other digests                   | `createHasher` from `/hash`                  |
| Keyed hashing                   | `hmac`, `createHmac`                         |
| ZIP/PNG and container checksums | `/crc32`, `/crc32-be`, `/adler32`            |
| Password derivation             | `RustHash.pbkdf2`, `RustHash.pbkdf2Async`    |
| Encryption and signatures       | AES and Ed25519 subpaths                     |

## Use it

Within a workspace that provides the engine:

```ts
import { sha256 } from "safe-bash-checksum-engine/sha256";

const digest = sha256(new TextEncoder().encode("hello"));
console.log(Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""));
```

For large inputs, use the hash function’s `.create()` method, call `update` per chunk, and finish with `digest`. Incremental hash objects also support `clone`, `digestInto`, and `destroy`.

## Behavior and limits

Input transfers use fixed 64 KiB buffers and do not access files or the network. Callers choose algorithms and own key material, quotas, and cancellation. CRC, MD5, and SHA-1 support compatibility workflows; they are not substitutes for a modern authentication scheme. AES-GCM requires a fresh 12-byte nonce for each encryption under a key. Close or destroy retained cryptographic state when finished.

See [sha256sum](../safe-bash-command-sha256sum/README.md), [openssl](../safe-bash-command-openssl/README.md), and [the package exports](package.json).
