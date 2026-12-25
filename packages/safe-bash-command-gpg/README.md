# gpg

Encrypt a file for a recipient, attach a verifiable signature, or check a received file against a public key in the virtual keyring. `gpg` exchanges supported OpenPGP messages and signatures with GnuPG.

The separate symmetric-encryption mode uses a Safe Bash-specific envelope; choose it only when both ends use that profile.

```mermaid
flowchart LR
    Input["File + recipient public key"] --> Encrypt["gpg --encrypt --recipient Alice"]
    Encrypt --> Message["Authenticated OpenPGP message"]
    Message --> Decrypt["gpg --decrypt + recipient secret key"]
    Decrypt --> Output["Verified plaintext"]
```

| Task               | Use                                        |
| ------------------ | ------------------------------------------ |
| List public keys   | `gpg --list-keys`                          |
| Sign a document    | `gpg --sign /report.txt`                   |
| Sign readable text | `gpg --clearsign /report.txt`              |
| Detached signature | `gpg --detach-sign /report.txt`            |
| Verify a signature | `gpg --verify /report.txt.sig /report.txt` |
| Encrypt a file     | `gpg -e -r Alice /report.txt`              |
| Decrypt a message  | `gpg -d /report.txt.gpg`                   |
| Print a digest    | `gpg --no-options --print-md SHA256 /report.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { gpgCommands } from "@poe-platform/safe-bash/commands/gpg";

shell.use(gpgCommands());
const result = await shell.exec("gpg --list-keys");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`--print-md ALGORITHM [FILES]` streams digests using MD5, SHA1, RIPEMD160, SHA224, SHA256, SHA384, SHA512, SHA512_224, SHA512_256, SHA3-224/256/384/512, BLAKE2B_160/256/384/512, SM3, or CRC32 (case-insensitive; choose one suffix for SHA3 or BLAKE2B). It reads stdin when no filenames are supplied; a listed `-` is a literal filename, as in GnuPG. Numeric algorithm spellings are rejected. Output uses GnuPG's uppercase grouping and filename indentation; `--with-colons` selects escaped filenames, algorithm numbers, and ungrouped hex. Missing files report exit code 2 while remaining files are processed. Digest mode never reads or creates a keyring. `--no-options` is accepted; configuration files are never loaded.

`--quick-generate-key USER-ID [ed25519 [sign [never|0]]]` creates an unencrypted Ed25519 signing key without expiry. The virtual keyring stores the private seed unencrypted in `keyring.json` under `--homedir DIR`, `GNUPGHOME`, or `HOME/.gnupg`, in that order (default home: `/home/user`). All paths stay in the virtual filesystem. Other algorithms, usages, expirations, nonempty passphrases, and passphrase file/descriptor inputs are rejected before creating a key. Interactive and batch `--gen-key` / `--full-generate-key`, key editing/deletion, secret-key export, and ownertrust management are unsupported.

Generated Ed25519 certificates and document signatures use OpenPGP packets; supported public certificates can be imported into GnuPG. Import v4 RSA, ECDSA (NIST P-256/P-384/P-521), or Ed25519 certificates, including multiple identities, bound signing/encryption subkeys, and revocations. Unprotected secret-key exports can be imported for signing; public exports never include secret material. Verification requires a certified signing key in the current virtual keyring, processes every concatenated detached signature, and reports revoked keys with `REVKEYSIG`. Import accepts multiple filenames and `-` for stdin; no filenames also reads stdin. Its summary counts new keys as imported and identical keys as unchanged. Reimporting an older certificate retains existing revocations and private keys. `--armor` selects text armor. `--status-fd=1` sends machine-readable verification status to stdout; `--status-fd=2` sends it to stderr alongside diagnostics. Missing signing keys report `ERRSIG` and `NO_PUBKEY` with exit code 2; altered signatures from known keys report `BADSIG` with exit code 1.

`--sign` / `-s` creates an attached `.gpg` message (or `.asc` with `--armor`). `--clearsign` / `--clear-sign` creates readable, dash-escaped signed text. Verify either form with `gpg --verify message` without a separate payload; supported attached inputs include ZIP/ZLIB-compressed GnuPG messages. `--textmode` / `-t` normalizes line endings for attached or detached signatures; cleartext verification also ignores trailing spaces and tabs. File signing respects `--output` and `--yes`; stdin signs to stdout.

Attached-message verification validates the entire packet envelope before classifying signatures. After bounded ZIP/ZLIB inflation, malformed or unsupported trailing packets are rejected with exit code 2 and `gpg: invalid or unsupported signed message`, without `BADSIG`, `GOODSIG`, or `VALIDSIG`. In the recorded ZIP example, a one-byte DEFLATE mutation expands the packet stream from 163 to 386 bytes with malformed trailing material: native GnuPG 2.4.4 / libgcrypt 1.10.3 reports `BADSIG` and exit code 1, while Safe Bash retains strict packet validation and exits 2. An altered payload inside a valid packet envelope still reports `BADSIG` and exit code 1. Inflation remains bounded by `maxBufferedBytes`, and virtual-filesystem authorization still applies.

Cleartext verification intentionally requires the exact armor footer `-----END PGP SIGNATURE-----`. A footer typo such as `-----END PGP SIGOATURE-----` is rejected with exit code 2 and `gpg: incomplete cleartext signature`, without `GOODSIG` or `VALIDSIG`, even when the payload and signature bytes are unchanged. Recorded native GnuPG 2.4.4 / libgcrypt 1.10.3 accepts that typo and verifies the signature; Safe Bash retains strict framing validation. This is a compatibility distinction, not a cryptographic verification failure. The `--version` banner advertises the Safe Bash GnuPG 2.4.5 / libgcrypt 1.11.0 profile; these recordings do not establish native GnuPG 2.4.5 or original GnuPG WASM behavior. Filesystem authorization and resource limits still apply.

Default `--quick-generate-key Alice` keys include a Curve25519 encryption subkey. Import a recipient's public certificate with `--import`, then use `--encrypt` / `-e` with `--recipient` / `-r` (repeat for multiple recipients). File encryption writes `.gpg`, or `.asc` with `--armor`; stdin writes to stdout. `--output` selects a destination and `--yes` permits replacement.

Recipient messages use v4 ECDH Curve25519 keys, AES key wrapping and AES-256 SEIPD encryption. Decryption also accepts GnuPG's v1 OCB messages and ZIP/ZLIB compression. Import unprotected Ed25519/Curve25519 secret-key exports to decrypt native messages. Authentication completes before plaintext is written, and decompressed data obeys the buffer limit. Other encryption algorithms, protected secret-key imports and signed-and-encrypted messages are unsupported; existing `PGPSYM1` symmetric messages remain readable.

Symmetric `-c` / `-d` uses the Safe Bash-specific `PGPSYM1` envelope with fixed PBKDF2-SHA256 and AES-256-GCM parameters. That envelope is not native GnuPG symmetric-message compatibility. Cipher and S2K overrides are rejected. `--pinentry-mode` accepts only `loopback`, using supplied passphrases without an interactive prompt. Unsupported key formats and options fail explicitly. Keys, input, output, and work remain subject to command limits.

Use `--help` / `-h` to see the supported commands and options. `--output FILE` and `--output=FILE` select a destination; `-` writes to stdout. All file outputs require `--yes` to replace an existing file, including symmetric encryption, decryption, and public-key export.

Identity trust and ownertrust are not computed. Listings and good-signature diagnostics report unknown trust even when the private key is present; revocation and expiration are still reported. A good signature proves the message matches the key, not the identity of its owner.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
