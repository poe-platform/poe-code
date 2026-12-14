# mktemp

Create a uniquely named temporary file or directory in the virtual filesystem. Reserve a path atomically before another command writes to it.

```mermaid
flowchart LR
    Input["Template and virtual directory"] --> Command["mktemp"]
    Command --> Output["New temporary path"]
```

| Task               | Use                           |
| ------------------ | ----------------------------- |
| Create a file      | `mktemp /work/item.XXXXXX`    |
| Create a directory | `mktemp -d /work/item.XXXXXX` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { mktempCommands } from "@poe-platform/safe-bash/commands/mktemp";

shell.use(mktempCommands());
const result = await shell.exec("mktemp /work/item.XXXXXX");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Templates need an `XXX` run; `-t PREFIX` also accepts BSD-style prefixes. Explicit parent directories must already exist. Default temporary creation can create virtual `/tmp` when writable; this is inside the supplied filesystem. Exclusive creation uses private modes and requires filesystem permission support. Optional metadata and output quotas apply.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
