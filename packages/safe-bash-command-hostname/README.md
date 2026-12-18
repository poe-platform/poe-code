# hostname

Give scripts a predictable machine name to put in prompts, logs, or generated reports. `hostname` reads and updates the identity associated with the virtual filesystem, so a workspace can present its own name without changing the operating system's hostname.

This keeps identity-dependent script behavior attached to the workspace being used.

```mermaid
flowchart LR
    Input["A workspace that needs a recognizable identity"] --> Action["Read or set its virtual hostname"]
    Action --> Result["A consistent name for scripts and reports"]
```

| Task               | Use           |
| ------------------ | ------------- |
| Read the hostname  | `hostname`    |
| Read a short name  | `hostname -s` |
| Read the full name | `hostname -f` |
| Read the NIS domain | `hostname -y` |
| Set the NIS domain | `hostname -y example` |
| Set NIS from a file | `hostname -y -F /domain` |
| Initialize a hostname | `hostname --boot -F /etc/hostname` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { hostnameCommands } from "@poe-platform/safe-bash/commands/hostname";

shell.use(hostnameCommands());
const result = await shell.exec("hostname");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Hostname state belongs to the supplied filesystem, including read-only filesystems, and takes precedence over inherited `HOSTNAME` or older hostname-file content. An empty name, set with `hostname ''` or an empty `-F` file, remains empty when read back. `-b`/`--boot` tolerates missing or empty input files, preserves an existing name, and sets `localhost` when the current name is empty or `(none)`. Long options accept unambiguous abbreviations, such as `--bo` and `--fi`. The NIS/YP domain is separate from the hostname and DNS domain: `-y`, `--yp`, and `--nis` read or set it for the same filesystem, without writing `/etc/hostname`. Setters require a virtual root identity or `allowSet: true`. Display options (`-s`, `-f`, `-d`, `-a`, `-i`, `-A`, `-I`) keep the hostname unchanged even with a NAME, `-F` file, or `--boot`; argument and file limits still apply. With a virtual `/etc/hosts`, `-f` and `-d` use the canonical name of the matching hostname or alias, and `-a` (`--alias`, `--aliases`) lists that record's aliases. `-A` lists distinct canonical names for the configured virtual `ipAddress`; unrelated addresses are excluded. Missing hostname records fail with status 1. Without `/etc/hosts`, the configured virtual profile supplies the existing defaults (`sandbox.vfs.local`). Resolution never uses host DNS or the network. `-i` (`--ip-address`, `--ip-addresses`) reports the virtual profile's address metadata. Oversized hostname and hosts files fail explicitly. Argument, file, and output limits are optional and unbounded when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
