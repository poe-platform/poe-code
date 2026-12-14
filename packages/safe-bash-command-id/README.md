# id

Report the user and group identities available to virtual shell scripts. Inspect numeric IDs, account names, and supplementary groups from the configured virtual account data.

```mermaid
flowchart LR
    Input["Virtual account data"] --> Command["id"]
    Command --> Output["User and group identity"]
```

| Task              | Use      |
| ----------------- | -------- |
| Read the username | `id -un` |
| Read the user ID  | `id -u`  |
| Read group IDs    | `id -G`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { idCommands } from "@poe-platform/safe-bash/commands/id";

shell.use(idCommands());
const result = await shell.exec("id -un");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The virtual `/etc/passwd` and `/etc/group` data can supply accounts; missing files use fallback accounts such as `sandbox`. `-u`, `-g`, and `-G` select IDs, with `-n` selecting names. `-z` emits NUL delimiters for supported output modes. `maxPasswdBytes` bounds both account files; this is virtual identity information, not proof of host privileges.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
