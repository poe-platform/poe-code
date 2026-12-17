# readlink

Find out where a symbolic link points before relying on it. `readlink` exposes the stored destination or resolves a canonical path, helping scripts diagnose stale links and understand indirection in a virtual workspace.

Use the stored value when reviewing the link itself, or resolve it when the next step needs the final location.

```mermaid
flowchart LR
    Need["Symbolic link with an unclear target"] --> Action["readlink: inspect or resolve"]
    Action --> Result["Target path for diagnosis or follow-up"]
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

Failed operands are silent by default and return status 1. `-v` reports them. Output failures stop processing and are reported even in quiet mode; a broken pipe exits with status 141. `POSIXLY_CORRECT` changes option ordering and error reporting; resolution stays within the supplied filesystem. Filename operands and stored targets preserve their original bytes when the filesystem supports byte names, including non-UTF-8 names and missing paths with `-m`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
