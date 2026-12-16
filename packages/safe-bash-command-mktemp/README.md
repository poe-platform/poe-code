# mktemp

Give each processing step its own scratch path before it starts writing. `mktemp` creates a uniquely named file or directory in the virtual filesystem, avoiding hand-built names that can collide when a workflow runs more than once.

Choose a template under the working area to keep intermediate outputs grouped with the task that owns them.

```mermaid
flowchart LR
    Input["A processing step needing scratch storage"] --> Action["Reserve a unique file or directory"]
    Action --> Result["A path ready for that step to write"]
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

Long options accept unique prefixes such as `--dir` for `--directory`; ambiguous `--d` is rejected. `-V` and `--version` print implementation information.

Templates need an `XXX` run; `-t PREFIX` also accepts BSD-style prefixes. Explicit parent directories must already exist. Default temporary creation can create virtual `/tmp` when writable; this is inside the supplied filesystem. Exclusive creation uses private modes and requires filesystem permission support. Filename length limits come from the supplied filesystem, including with `-u`; there is no fixed 255-byte cap. Optional metadata and output quotas apply.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
