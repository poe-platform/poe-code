# openssl

Handle common cryptographic file tasks where the rest of the workflow already runs. `openssl` can inspect a certificate, compute a digest, generate supported keys, or sign data in the virtual workspace, avoiding a separate host-process integration for each operation.

Use the supported primitives and formats explicitly when preparing or checking artifacts for another system.

```mermaid
flowchart LR
    Input["An artifact, certificate, or key task"] --> Action["Apply a supported cryptographic operation"]
    Action --> Result["Inspection results or cryptographic files"]
```

| Task                  | Use                                                |
| --------------------- | -------------------------------------------------- |
| Hash a file           | `openssl dgst -sha256 /input.bin`                  |
| Encrypt with RSA      | `openssl pkeyutl -encrypt -pubin -inkey /public.pem -in /input.bin -out /cipher.bin -pkeyopt rsa_padding_mode:oaep` |
| Derive a shared key   | `openssl pkeyutl -derive -inkey /private.pem -peerkey /peer.pem -out /secret.bin` |
| Generate random bytes | `openssl rand -hex 16`                             |
| Inspect a certificate | `openssl x509 -in /tls.pem -noout -subject -dates` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { opensslCommands } from "@poe-platform/safe-bash/commands/openssl";

shell.use(opensslCommands());
const result = await shell.exec("openssl dgst -sha256 /input.bin");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Supported workflows include digests/HMAC, random bytes, AES (128/192/256), ARIA, Camellia, Triple DES, SM4, ChaCha20, RSA/EC/Ed25519 keys and signatures, CSRs, and self-signed X.509 certificates. Public-key operations support RSA PKCS#1/OAEP encryption, PSS signatures (digest, MGF1 and salt-length controls), signature recovery, ECDH on the supported P-256/P-384/P-521 curves, and HKDF/TLS1-PRF derivation. `dgst` accepts `-sigopt` and PEM/DER `-keyform`; `pkeyutl` accepts PEM/DER keys and peers. Private keys are written unencrypted; encrypted key formats, arbitrary curves, engines, and interactive prompts are outside the supported profile.

`pkeyutl` signs by default. Without `-rawin`, RSA signs the supplied digest bytes with PKCS#1 padding and no DigestInfo prefix, and ECDSA signs the supplied digest directly (at most 64 bytes). Use `-rawin` for messages and Ed25519; RSA/ECDSA default to SHA-256, with `-digest` available only alongside `-rawin`. RSA encodings handled through Web Crypto alone support message signing, but reject prehashed operations.

Password inputs use the virtual invocation environment, files, or stdin. `enc -list` lists available cipher names and aliases. CBC and ECB support `-nopad`; CTR, CFB (including supported CFB1/CFB8 variants), OFB and ChaCha20 preserve input length. Select MD5, SHA-1, SHA-256 (default), SHA-384 or SHA-512 with `-md` for legacy or PBKDF2 password derivation. Use `-p` to print salt/key/IV while processing, or `-P` to print them without processing data.

Encryption defaults to OpenSSL 3.0's eight-byte salt. `-S` uses an explicit hexadecimal salt without adding a `Salted__` header; short values are zero-padded and excess digits are ignored with a warning. For newer PBKDF2 artifacts, specify `-saltlen` (1–16 bytes) on both encryption and decryption. Legacy-provider ciphers, key-wrap modes and AEAD modes are outside this profile. Configure input/output, key-size, and work limits. Unsupported options and malformed inputs fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
