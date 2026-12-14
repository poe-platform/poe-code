# install

Copy a file into place with the required permissions and parent directories. Useful for preparing virtual application layouts and script inputs in one operation.

```mermaid
flowchart LR
    Input["Source file, destination and mode"] --> Command["install"]
    Command --> Output["Installed virtual file"]
```

| Task                        | Use                                     |
| --------------------------- | --------------------------------------- |
| Create parents and set mode | `install -D -m 640 /source /app/config` |
| Create directories          | `install -d /app/data`                  |
| Preserve timestamps         | `install -p /source /copy`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { installCommands } from "@poe-platform/safe-bash/commands/install";

shell.use(installCommands());
const result = await shell.exec("install -D -m 640 /source /app/config");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-D` creates parents, `-m` sets permissions, and `-p` preserves timestamps. Backup and comparison options control replacement behavior. The destination remains inside the supplied virtual filesystem.

Ownership changes, stripping, security contexts, and exclusive rename need supported filesystem or explicit host hooks. No native install/strip process is started automatically. `limits.maxFileBytes` and legacy `maxFileBytes` both apply; the smaller value wins and defaults to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
