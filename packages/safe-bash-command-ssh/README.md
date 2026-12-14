# ssh

Manage SSH keys and signatures in a virtual workspace. Generate Ed25519 keys, inspect fingerprints and known hosts, and sign or verify SSHSIG payloads.

```mermaid
flowchart LR
    Input["Keys, signer rules and payloads"] --> Command["ssh"]
    Command --> Output["Fingerprints, keys or signatures"]
```

| Task                    | Command                                                           |
| ----------------------- | ----------------------------------------------------------------- |
| Generate an Ed25519 key | `ssh-keygen -t ed25519 -N "" -f id_ed25519 -C "user@example.org"` |
| Inspect a fingerprint   | `ssh-keygen -l -f id_ed25519.pub`                                 |
| Find a known host       | `ssh-keygen -F example.org -f known_hosts`                        |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sshCommands } from "@poe-platform/safe-bash/commands/ssh";

shell.use(sshCommands());
const result = await shell.exec('ssh-keygen -t ed25519 -N "" -f id_ed25519 -C "user@example.org"');
console.log(result.stdout);
```

## Behavior and limits

`ssh-keygen` performs the supported key and signature operations. The `ssh` command reports connection settings and the intended command; it does not open an SSH connection. Generation supports unencrypted Ed25519 keys at new paths; nonempty passphrases and replacement of existing files are rejected.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
