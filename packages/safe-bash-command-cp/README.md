# cp

Prepare a working copy before editing a file or assembling a set of deliverables. `cp` copies files and directory trees within the supplied filesystem, so a workflow can keep its inputs and outputs in the same virtual workspace.

Select the metadata and directory layout you need to preserve, and choose how existing destinations should be handled.

```mermaid
flowchart LR
    Input["Source files or a template directory"] --> Action["Copy the selected layout and metadata"]
    Action --> Result["A working copy or assembled deliverable"]
```

| Task                       | Use                              |
| -------------------------- | -------------------------------- |
| Copy a file                | `cp /source /copy`               |
| Copy a directory tree      | `cp -R /source-dir /copy-dir`    |
| Keep existing destinations | `cp --update=none /source /copy` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { cpCommands } from "@poe-platform/safe-bash/commands/cp";

shell.use(cpCommands());
const result = await shell.exec("cp /source /copy");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

New entries respect the shell umask. `-p` or `--preserve=mode` retains source permissions; recursive copies continue after per-entry errors and return status 1 if any entry failed. `--parents` retains source directories beneath an existing destination.

Source reads and destination publication require the filesystem's supported capabilities. Unsupported metadata preservation fails explicitly. `maxDirectoryEntries` and `maxRecursiveDirectoryDepth` default to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
