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

Supported workflows include MD5, RIPEMD-160, SHA-1/SHA-2, SHA-3, SHAKE and BLAKE2 digests, HMAC, AES-CMAC, random bytes, AES (128/192/256), ARIA, Camellia, Triple DES, SM4, ChaCha20, RSA/EC/Ed25519 keys and signatures, configured noninteractive CSRs, and self-signed or CA-signed X.509 certificates. Public-key operations support RSA PKCS#1/OAEP encryption, PSS signatures (digest, MGF1 and salt-length controls), signature recovery, ECDH on the supported P-256/P-384/P-521 curves, and HKDF/TLS1-PRF derivation. `dgst` accepts `-sigopt` and PEM/DER `-keyform`; `pkeyutl` accepts PEM/DER keys and peers. Private keys are written unencrypted; encrypted key formats, arbitrary curves, engines, and interactive prompts are outside the supported profile.

Base64 decoding follows OpenSSL 3 line handling: default mode needs a newline before decoding starts; use `-A` for an unbroken input line. Malformed input can return success with no decoded bytes.

Use `req -new -config /req.cnf -batch` with `prompt = no` and a `distinguished_name` section, or supply `-subj`. In slash-form subjects, `+` joins attributes in one RDN (`/UID=123+CN=Name`); `\+` keeps a literal plus sign. Request and certificate extension sections support `subjectAltName` section references. Sign a CSR with `x509 -req -in /request.pem -CA /ca.pem -CAkey /ca.key -CAcreateserial -out /certificate.pem`; use `-signkey` for self-signing, `-set_serial` for an explicit serial, or `-CAserial` for a serial file. `-copy_extensions copy` or `copyall` retains requested extensions unless explicitly replaced. CA signing checks the CSR signature and the CA key match; it does not establish certificate-chain trust.

Extract public keys with `-pubkey`, and format names with `-nameopt RFC2253`, `oneline`, `multiline`, or `compat`. Extension inputs include authority key identifiers, policy OIDs, CRL distribution-point URIs, numeric extended-key-usage OIDs, and custom OIDs with `DER:` or `ASN1:UTF8String:` values. Configuration variable expansion, includes, policy qualifiers, and arbitrary ASN.1 expression generation remain unsupported and fail explicitly.

`genpkey` generates RSA, EC, Ed25519, Ed448, DH and DSA keys. Use `-genparam` and `-paramfile` for reusable DH/DSA/EC parameters; DH also accepts `-pkeyopt group:ffdhe2048` (2048/3072/4096-bit FFDHE and MODP groups). RSA accepts `rsa_keygen_bits` and `rsa_keygen_pubexp`; `genrsa -3` selects exponent 3. DSA parameter generation accepts `dsa_paramgen_bits` and `dsa_paramgen_q_bits` (160/224/256); DH accepts `dh_paramgen_prime_len` and `dh_paramgen_generator` (2/3/5). Parameter searches obey `maxIterations`, and finite-field key generation obeys `maxKeyBits`; imported finite-field parameters are bounded to 8192 bits.

Keys default to PKCS#8 private and SPKI public output. Use `-traditional` for RSA PKCS#1, EC SEC1 or DSA private PEM/DER; `ec` defaults to SEC1 and `rsa -outform DER` to PKCS#1. `pkey -text -noout` prints OpenSSL's component layout, and `-pubout` exports public keys for all six algorithms. DH/DSA/Ed448 generation and inspection do not extend the signing, derivation or certificate profiles below.

`pkeyutl` signs by default. Without `-rawin`, RSA signs the supplied digest bytes with PKCS#1 padding and no DigestInfo prefix, and ECDSA signs the supplied digest directly (at most 64 bytes). Use `-rawin` for messages and Ed25519; RSA/ECDSA default to SHA-256, with `-digest` available only alongside `-rawin`. RSA encodings handled through Web Crypto alone support message signing, but reject prehashed operations.

`dgst` accepts `-mac HMAC` with `-macopt key:...` or `-macopt hexkey:...`, and `-mac CMAC` with an AES-CBC `-macopt cipher:...` and a matching key. Use `-xoflen` for bounded SHAKE output and `-c` for colon-separated hex. Signing retains its MD5/SHA-1/SHA-256/SHA-384/SHA-512 profile.

`passwd` supports MD5, Apache MD5, AIX-MD5 and SHA-crypt; use `-in` or `-stdin` for one password per line, and `-table` with optional `-reverse` for tab-separated password/hash output. Subcommands accept `-help` to list supported options.

Password inputs use the virtual invocation environment, files, or stdin. `enc -list` lists available cipher names and aliases. CBC and ECB support `-nopad`; CTR, CFB (including supported CFB1/CFB8 variants), OFB and ChaCha20 preserve input length. Select MD5, SHA-1, SHA-256 (default), SHA-384 or SHA-512 with `-md` for legacy or PBKDF2 password derivation. Use `-p` to print salt/key/IV while processing, or `-P` to print them without processing data.

Encryption defaults to OpenSSL 3.0's eight-byte salt. `-S` uses an explicit hexadecimal salt without adding a `Salted__` header; short values are zero-padded and excess digits are ignored with a warning. For newer PBKDF2 artifacts, specify `-saltlen` (1–16 bytes) on both encryption and decryption. Legacy-provider ciphers, key-wrap modes and AEAD modes are outside this profile. Configure input/output, key-size, and work limits. Unsupported options and malformed inputs fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
