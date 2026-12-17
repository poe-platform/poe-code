# ssh

Handle SSH key material as part of a file workflow. This package generates Ed25519 keys, inspects fingerprints and known-host entries, and signs or verifies SSHSIG payloads, so scripts can prepare identities and check signatures within the virtual workspace.

Use it for key and signature operations. It does not establish remote SSH connections.

```mermaid
flowchart LR
    Need["Key material or a payload to verify"] --> Action["Inspect keys or create and check signatures"]
    Action --> Result["Fingerprints, keys, or a verification result"]
```

| Task                    | Command                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| Generate an Ed25519 key | `ssh-keygen -t ed25519 -N "" -f id_ed25519 -C "user@example.org"` |
| Inspect a fingerprint   | `ssh-keygen -l -f id_ed25519.pub`                                 |
| Inspect all keys with MD5 or randomart | `ssh-keygen -l -E md5 -v -f authorized_keys` |
| Convert a public key | `ssh-keygen -e -m RFC4716 -f id_ed25519.pub` |
| Emit DNS SSHFP records | `ssh-keygen -r example.org -f id_ed25519.pub` |
| Create a user certificate | `ssh-keygen -s ca -I alice -n alice -V +1d id_ed25519.pub` |
| Inspect a certificate | `ssh-keygen -L -f id_ed25519-cert.pub` |
| Create or query a revocation list | `ssh-keygen -k -f revoked.krl id_ed25519.pub` / `ssh-keygen -Q -f revoked.krl id_ed25519.pub` |
| Find a known host       | `ssh-keygen -F example.org -f known_hosts`                        |
| Hash known hostnames    | `ssh-keygen -H -f known_hosts`                                   |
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

`ssh-keygen` performs the supported key and signature operations. The `ssh` command reports connection settings and the intended command; it does not open an SSH connection. Generation supports unencrypted Ed25519 keys at new paths; nonempty passphrases and replacement of existing files are rejected. `-Y match-principals` prints matching principal lists from supported Ed25519 allowed-signer entries, including wildcard and negated patterns, without reading a signature or creating keys. Entries with unsupported certificate or validity options are ignored. Unknown `-Y` operations fail.

Fingerprint inspection scans public-key and known-host files containing RSA, DSA, ECDSA, Ed25519, security-key and certificate records. Use `-B` for bubblebabble fingerprints. Public-key import/export supports RFC4716, RSA PKCS#1 PEM, and RSA/ECDSA PKCS#8 public keys. Certificate signing uses an unencrypted Ed25519 CA; `-h`, `-n`, `-V`, `-z` and `-O` control host/user certificates, principals, validity, serials and restrictions. KRLs support keys, SHA1/SHA256 hashes, certificate serials and key IDs, with `-u` updates and `-Q -l` inspection. All files stay in the supplied filesystem and respect configured byte limits.

Known-host lookup (`-F`, optionally `-l`) supports RSA, ECDSA and Ed25519 fingerprints. `-H` replaces plain hostnames with salted OpenSSH hashes and keeps the original in `known_hosts.old`; delete that backup when it is no longer needed to avoid retaining the plain hostnames. Wildcard and marked records remain unchanged. Hashing and removal require hard links and atomic publication, and hashing enforces the configured buffer limit on expanded output.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
