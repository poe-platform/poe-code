# safe-bash-command-openssl

Compute digests, encrypt files, generate keys, and create or inspect real certificates inside the `@poe-platform/safe-bash` virtual filesystem. The `openssl` command uses shared Rust/WebAssembly Base64 encoding, key DER normalization, certificate and CSR encoding, digests, HMAC, PBKDF2, AES and RSA/ECDSA/Ed25519 signatures alongside Web Crypto; it never launches a host executable or reads host files or environment variables.

The native runtime uses Rust for two-prime RSA keys from 512 through 4096 bits, PKCS#1/PKCS#8/SPKI imports, public-key extraction and PKCS#1 v1.5 signatures. Key generation and signing use host entropy, and malformed or oversized keys fail before output files change. Both runtimes use the same Rust signing and verification code for RSA and P-256/P-384/P-521 ECDSA, including MD5 and SHA digests. Portable RSA imports retain support for larger keys within the input-byte budget; `maxKeyBits` controls generation. Portable signing retains Web Crypto for valid RSA keys outside the Rust signing library’s exponent or prime-count bounds. Native EC keys accept SEC1/PKCS#8/SPKI imports, export PKCS#8/SPKI, and use host entropy for generation and signing. Curve parameters and public points are validated on import. Native `req` and `x509` use the same Rust key and digest implementations to create signed PKCS#10 requests and self-signed X.509 certificates. Imported certificates retain their subject, issuer, validity, serial and extensions; `req -verify` checks the request signature, including with DER output. Malformed certificates and invalid generation options fail before replacing output files.

## Features

| Commands | Supported workflows |
| --- | --- |
| `dgst`, `md5`, `sha1`, `sha256`, `sha384`, `sha512` | Digests/HMAC, `-binary`, `-hex`, `-r`, `-out`; RSA and ECDSA MD5/SHA signatures with `-sign`, `-verify`, `-signature` |
| `rand` | Secure raw bytes, `-hex`, `-base64`, `-out` |
| `enc`, `aes-128-cbc`, `aes-256-cbc`, `aes-256-ctr` | AES-128-CBC, AES-256-CBC, AES-256-CTR; cipher-free Base64 with `-a`/`-base64`; `-e`/`-d`, `-a`/`-base64`, `-A`, raw `-K`/`-iv`, passwords, salts, PBKDF2 |
| `base64` | Encode/decode binary stdin or `-in`, optionally write `-out`; `-A` disables wrapping |
| `genpkey`, `genrsa`, `ecparam`, `rsa`, `ec`, `pkey` | RSA, Ed25519, P-256/P-384/P-521 keys, PEM/DER, public extraction, `-noout`, `-text`, RSA `-modulus` |
| `req`, `x509` | Signed PKCS#10 CSRs and self-signed X.509 certificates; subject, issuer, validity, serial, fingerprint, extension and expiry inspection |
| `passwd` | MD5 crypt (`-1`), Apache MD5 (`-apr1`), SHA-256 crypt (`-5`), SHA-512 crypt (`-6`), supplied/random salt, `-stdin` |
| `pkeyutl` | RSA/ECDSA and Ed25519 signing and verification |
| `version` | Portable implementation banner and `-a`, `-v`, `-b`, `-o`, `-f`, `-p`, `-d` metadata |

## Usage

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell, opensslCommands } from "@poe-platform/safe-bash";

const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs }).use(opensslCommands());

await shell.exec("openssl rand -hex 16 > /secret.key");
await shell.exec("openssl dgst -sha256 /secret.key");
await shell.exec("openssl ecparam -name prime256v1 -genkey -out /tls.key");
await shell.exec("openssl req -new -x509 -nodes -key /tls.key -days 30 -subj /CN=example.test -addext subjectAltName=DNS:example.test -out /tls.pem");
await shell.exec("openssl x509 -in /tls.pem -noout -subject -dates -fingerprint");
await shell.dispose();
```

A cipher name can be used directly as the subcommand: `openssl aes-256-cbc ...` is equivalent to `openssl enc -aes-256-cbc ...`.

Use `-pass pass:value`, `-pass env:NAME`, `-pass file:/virtual/path`, or `-pass stdin` with `enc`. The environment is the Shell invocation's environment; a password file contributes its first line. `stdin` consumes one password line and leaves the remaining bytes for the payload. `-k value` supplies a literal password.

Encryption uses an 8-byte salt, a `Salted__` header, and SHA-256 derivation. `-pbkdf2` defaults to 10,000 iterations; `-iter` selects PBKDF2 and overrides that count. Without PBKDF2 the command supports the legacy EVP_BytesToKey format. `-S` supplies an explicit 8-byte hexadecimal salt and, like OpenSSL 3, omits the header; provide the same salt when decrypting. `-nosalt` omits both salt and header. CBC uses PKCS#7 padding. Newer native OpenSSL versions with a different default salt length need their 8-byte salt option when reading these encrypted files.

Keys are written as unencrypted PKCS#8 private keys or SPKI public keys. Traditional RSA PKCS#1 and EC SEC1 keys are also accepted in PEM/DER. EC names are `prime256v1`/`P-256`, `secp384r1`/`P-384`, and `secp521r1`/`P-521`. Encrypted private keys, arbitrary curves, engines, interactive prompts, and native provider configuration are outside this portable command's scope. Unsupported options fail explicitly.

`req -new` creates a CSR; add `-x509` for a self-signed certificate. `x509 -new -key ...` also creates a self-signed certificate. Supply `-subj /CN=...` and an existing `-key`, or generate a key with `-newkey rsa:2048` / `-newkey ec:prime256v1` and `-keyout`. Certificates default to 30 days. Repeat `-addext` for subject alternative names, basic constraints, key usage, extended key usage, or a hashed subject key identifier. Inspection supports `-inform PEM|DER`, `-text`, `-subject`, `-issuer`, `-dates`, `-startdate`, `-enddate`, `-serial`, `-fingerprint`, `-ext`, and `-checkend seconds`. `-checkend` returns status 1 when the certificate expires within the interval. `-noout` suppresses encoded certificate/key output.

Set `opensslCommands({ limits: { maxBufferedBytes, maxIterations, maxKeyBits, maxPasswordBytes } })` to control resource use. Defaults are 16 MiB of cumulative input/per-output bytes, 1,000,000 derivation iterations, 4,096 RSA generation bits, and 1,024 password bytes. Input collection owns stream fragments and observes cancellation; file and stream writes use Shell output accounting. PBKDF2, AES and crypt password hashes yield between bounded batches of Rust work and clear retained secret state on cancellation. Native `passwd` uses the same Rust crypt implementation and rejects passwords above 1,024 bytes or more than 1,000,000 rounds before hashing. Web Crypto key and certificate operations complete before cancellation is observed again. No native OpenSSL installation is needed to use the command.
