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
| Find a known host       | `ssh-keygen -F example.org -f known_hosts`                        |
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

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
