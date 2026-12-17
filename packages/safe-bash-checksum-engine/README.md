# Hashes and cryptographic byte primitives

Check whether an artifact's bytes match an expected digest, or compute a checksum as data arrives. Streaming input lets file and archive workflows calculate digests without first collecting the entire payload into one value.

Safe Bash's checksum commands and archive readers share the Rust implementation with native and WebAssembly consumers. The engine also exposes cryptographic byte primitives for callers that need more than a file digest.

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

Checksum manifests and byte-valued command operands preserve Unix filename bytes, including non-UTF-8 names when the filesystem backend supports them. Path length limits come from the filesystem; configured input budgets still apply to manifests and file contents.

Input transfers use fixed 64 KiB buffers and do not access files or the network. Callers choose algorithms and own key material, quotas, and cancellation. CRC, MD5, and SHA-1 support compatibility workflows; they are not substitutes for a modern authentication scheme. AES-GCM requires a fresh 12-byte nonce for each encryption under a key. Close or destroy retained cryptographic state when finished.

See [sha256sum](../safe-bash-command-sha256sum/README.md), [openssl](../safe-bash-command-openssl/README.md), and [the package exports](package.json).
