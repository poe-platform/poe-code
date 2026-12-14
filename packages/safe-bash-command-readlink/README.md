# readlink

Read a symbolic link’s stored destination or resolve its canonical path. Use it to inspect virtual filesystem links before following them.

```mermaid
flowchart LR
    Input["Symlink or path"] --> Command["readlink"]
    Command --> Output["Stored target or canonical path"]
```

| Task                     | Command               |
| ------------------------ | --------------------- |
| Read a link target       | `readlink current`    |
| Resolve a canonical path | `readlink -f current` |
| Report failed operands   | `readlink -v missing` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { readlinkCommands } from "@poe-platform/safe-bash/commands/readlink";

shell.use(readlinkCommands());
const result = await shell.exec("readlink current");
console.log(result.stdout);
```

## Behavior and limits

Failed operands are silent by default and return status 1. `-v` reports them. `POSIXLY_CORRECT` changes option ordering and error reporting; resolution stays within the supplied filesystem.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
