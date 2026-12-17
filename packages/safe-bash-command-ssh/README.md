# ssh

Handle SSH key material as part of a file workflow. This package generates RSA, ECDSA and Ed25519 keys, inspects fingerprints and known-host entries, and signs or verifies SSHSIG payloads, so scripts can prepare identities and check signatures within the virtual workspace.

Use it for key and signature operations. It does not establish remote SSH connections.

```mermaid
flowchart LR
    Need["Key material or a payload to verify"] --> Action["Inspect keys or create and check signatures"]
    Action --> Result["Fingerprints, keys, or a verification result"]
```

| Task                    | Command                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| Inspect connection settings | `ssh -G -F config -o User=alice alias` |
| List key algorithms | `ssh -Q key` |
| Generate an Ed25519 key | `ssh-keygen -t ed25519 -N "" -f id_ed25519 -C "user@example.org"` |
| Encrypt or change a passphrase | `ssh-keygen -p -P old -N new -f id_ed25519` |
| Change a key comment | `ssh-keygen -c -P password -C "new comment" -f id_ed25519` |
| Create missing host keys | `ssh-keygen -A -f /prefix` |
| Inspect a fingerprint   | `ssh-keygen -l -f id_ed25519.pub`                                 |
| Inspect all keys with MD5 or randomart | `ssh-keygen -l -E md5 -v -f authorized_keys` |
| Convert a public key | `ssh-keygen -e -m RFC4716 -f id_ed25519.pub` |
| Emit DNS SSHFP records | `ssh-keygen -r example.org -f id_ed25519.pub` |
| Create a user certificate | `ssh-keygen -s ca -I alice -n alice -V +1d id_ed25519.pub` |
| Inspect a certificate | `ssh-keygen -L -f id_ed25519-cert.pub` |
| Create or query a revocation list | `ssh-keygen -k -f revoked.krl id_ed25519.pub` / `ssh-keygen -Q -f revoked.krl id_ed25519.pub` |
| Find a known host       | `ssh-keygen -F example.org -f known_hosts`                        |
| Hash known hostnames    | `ssh-keygen -H -f known_hosts`                                   |
| Sign multiple files | `ssh-keygen -Y sign -f id_ed25519 -n file -O hashalg=sha256 first.txt second.txt` |
| Verify a signature | `ssh-keygen -Y verify -f allowed_signers -I user@example.org -n file -s first.txt.sig -r revoked_keys < first.txt` |
| Match signer identities | `ssh-keygen -Y match-principals -I user@example.org -f allowed_signers` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sshCommands } from "@poe-platform/safe-bash/commands/ssh";

shell.use(sshCommands());
const result = await shell.exec('ssh-keygen -t ed25519 -N "" -f id_ed25519 -C "user@example.org"');
console.log(result.stdout);
```

## Behavior and limits

`ssh-keygen` performs the supported key and signature operations. The `ssh` command reports connection settings and the intended command; it does not open an SSH connection. Generate RSA (`-t rsa -b 3072`), ECDSA (`-t ecdsa -b 256`) or Ed25519 keys in OpenSSH format. `-N` encrypts private keys with bcrypt and AES-256-CTR; `-P` unlocks imported OpenSSH keys for public-key extraction, signing, passphrase changes and comment changes. `-p -N ""` removes encryption. `-A` creates missing RSA, ECDSA and Ed25519 host keys below `/etc/ssh`, or below the prefix supplied with `-f`, and preserves existing identities.

Short flags may be bundled and values attached, for example `ssh-keygen -qted25519 -fkey -N ""`. `-q` suppresses generation and signing progress while preserving public-key and signature output. Default key and known-host paths use the virtual shell's `HOME`, as do quoted `~/` paths. Default key comments use `USER` (or `LOGNAME`) and `HOSTNAME`. When those values are absent, the sandbox defaults remain `/home/user` and `user@safe-bash`; no host identity or credentials are read. Explicit `-f` and `-C` values take precedence.

`ssh -G` resolves command-line settings, `$HOME/.ssh/config`, and `/etc/ssh/ssh_config` inside the virtual filesystem. `-F path` replaces the default files; `-F none` disables them. Settings use the first matching value, with command-line values taking priority; identity and certificate files accumulate. `Host` supports `*`, `?` and negated patterns. `Include` accepts paths and `*`/`?` globs, relative to the user or system SSH directory. `Match` supports `all`, `host`, `originalhost`, `user` and `localuser`.

The configuration dump includes authentication, forwarding, keepalive, timeout, proxy, algorithm and host-checking settings. `HostName` expands `%h` and `%%`. `-Q` lists keys, certificates, signatures, ciphers, MACs, key exchanges, compression and protocol versions; `-Q help` lists query names. Configuration-dependent commands always read the virtual files, including inside shell loops and substitutions. The virtual `USER`/`LOGNAME` and `HOME` supply local defaults, with `git` and `/home/user` as fallbacks; the default identity remains `$HOME/.ssh/id_ed25519`.

Proxy and local commands are reported as configuration data and never executed. `Match exec`, unsupported directives and malformed values fail instead of being silently ignored. DNS canonicalization, host agents, devices and network connections are unavailable. Configuration reads share the byte budget across includes, with at most 16 include levels and 1,024 files; configuration and query output also respect the buffer limit.

RSA generation accepts 2048–4096 bits; ECDSA accepts 256, 384 or 521 bits. Bcrypt work is bounded to 1–64 rounds (`-a`, default 16), including imported encrypted keys. Private keys require a filesystem with permission support and are written with mode 0600; updates also require atomic publication. Generation refuses to replace existing key files. Passphrases are supplied explicitly; there are no interactive password prompts.

Hardware-backed `ed25519-sk` and `ecdsa-sk` generation is intentionally unavailable: the sandbox exposes no FIDO authenticator, host device or agent access. Legacy PEM private-key conversion and DSA generation are outside this OpenSSH-format software-key interface. `-Y match-principals` prints matching principal lists from allowed-signer entries, including wildcard and negated patterns, without reading a signature or creating keys. Unknown `-Y` operations fail.

SSHSIG signing requires a key (`-f`) and nonempty namespace (`-n`). It signs every file in order, writes each `.sig`, and stops at the first failure while retaining earlier signatures. Omit file operands or use `-` to sign stdin; stdin cannot be mixed with paths. Progress goes to stderr and `-q` suppresses it. Existing signature files are preserved. Choose SHA-256 or SHA-512 with `-O hashalg=sha256` or `-O hashalg=sha512` (default). RSA, ECDSA and Ed25519 software keys and matching certificate files are supported.

Verification enforces signer identities, namespace restrictions, `valid-after`/`valid-before` windows and `cert-authority` entries, including certificate signatures, principals and validity. Use `-O verify-time=YYYYMMDDHHMMSSZ` to check at a specified time. `-r` accepts an OpenSSH KRL or a text list of revoked public keys. Unknown signer options and malformed revocation lists fail closed.

Fingerprint inspection scans public-key and known-host files containing RSA, DSA, ECDSA, Ed25519, security-key and certificate records. Use `-B` for bubblebabble fingerprints. Public-key import/export supports RFC4716, RSA PKCS#1 PEM, and RSA/ECDSA PKCS#8 public keys. Certificate signing uses an unencrypted Ed25519 CA; `-h`, `-n`, `-V`, `-z` and `-O` control host/user certificates, principals, validity, serials and restrictions. KRLs support keys, SHA1/SHA256 hashes, certificate serials and key IDs, with `-u` updates and `-Q -l` inspection. All files stay in the supplied filesystem and respect configured byte limits.

Known-host lookup (`-F`, optionally `-l`) supports RSA, ECDSA and Ed25519 fingerprints. `-H` replaces plain hostnames with salted OpenSSH hashes and keeps the original in `known_hosts.old`; delete that backup when it is no longer needed to avoid retaining the plain hostnames. Wildcard and marked records remain unchanged. Hashing and removal require hard links and atomic publication, and hashing enforces the configured buffer limit on expanded output.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
