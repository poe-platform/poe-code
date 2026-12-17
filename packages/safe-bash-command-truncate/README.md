# truncate

Set a file to the length a binary workflow expects. `truncate` can empty a scratch file, remove trailing bytes, or extend its logical size, saving a script from rewriting the whole file just to adjust its length.

Use exact sizes or supported relative adjustments when preparing virtual files for the next operation.

```mermaid
flowchart LR
    Need["File with an unwanted length"] --> Action["truncate: set or adjust size"]
    Action --> Result["File ready at the required length"]
```

| Task              | Command                     |
| ----------------- | --------------------------- |
| Empty a file      | `truncate -s 0 log.txt`     |
| Set an exact size | `truncate -s 1M disk.bin`   |
| Extend a file     | `truncate -s +128 disk.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { truncateCommands } from "@poe-platform/safe-bash/commands/truncate";

shell.use(truncateCommands());
const result = await shell.exec("truncate -s 0 log.txt");
console.log(result.stdout);
```

## Behavior and limits

Growing a file adds zero-filled space; shrinking removes trailing bytes. The operation uses the supplied filesystem and its write permissions.

Help documents GNU coreutils 9.7 size syntax, including R/Q and binary prefixes. `--version` identifies the Safe Bash implementation. Help and diagnostics are English; locale settings select diagnostic quoting, without loading GNU gettext translations.

File operands and reference files preserve Unix filename bytes, including names that are not valid UTF-8. Optional filesystem callbacks receive these names as `BytePath`; UTF-8 names remain strings.

The portable factories use filesystem resize and creation operations. The shell’s default command requires retained resize handles or atomic resize so the operation keeps the admitted file identity.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
