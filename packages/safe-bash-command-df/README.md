# df

Report capacity and usage for the virtual filesystem's mounts. Give scripts a view of available blocks and inodes with human-readable or selected columns.

```mermaid
flowchart LR
    Input["Virtual mount metadata"] --> Command["df"]
    Command --> Output["Space and inode report"]
```

| Task                  | Use       |
| --------------------- | --------- |
| Show readable sizes   | `df -h /` |
| Show filesystem types | `df -T /` |
| Inspect inode usage   | `df -i /` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dfCommands } from "@poe-platform/safe-bash/commands/df";

shell.use(dfCommands());
const result = await shell.exec("df -h /");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Capacity and inode values come from configured virtual mount data. File counts and usage do not describe the host machine's disks. `--output` selects columns, `--total` adds totals, and `-t` / `-x` filter filesystem types. `limits.maxVisitedEntries` bounds counted entries; a failure suppresses incomplete usage output. Omitted resource limits are unlimited.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
