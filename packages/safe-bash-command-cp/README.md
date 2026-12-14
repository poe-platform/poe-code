# cp

Copy files and directory trees inside the configured virtual filesystem. Preserve the layout and metadata you need, and choose how existing destinations are handled.

```mermaid
flowchart LR
    Input["Source files and directories"] --> Command["cp"]
    Command --> Output["Copied files and directories"]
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
