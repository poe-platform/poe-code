# comm

Find records shared by two sorted files, or records unique to either one. Use it for comparing inventories and producing additions or removals.

```mermaid
flowchart LR
    Input["Two sorted line sets"] --> Command["comm"]
    Command --> Output["Unique and shared records"]
```

| Task                      | Use                             |
| ------------------------- | ------------------------------- |
| Show all three columns    | `comm /left.txt /right.txt`     |
| Show only common lines    | `comm -12 /left.txt /right.txt` |
| Show only left-side lines | `comm -23 /left.txt /right.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { commCommands } from "@poe-platform/safe-bash/commands/comm";

shell.use(commCommands());
const result = await shell.exec("comm /left.txt /right.txt");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Inputs must already be sorted with the same collation. Columns 1, 2, and 3 contain left-only, right-only, and common records; `-1`, `-2`, and `-3` suppress those columns. Locale precedence is `LC_ALL`, `LC_COLLATE`, then `LANG`; unsupported locales fall back to byte order. Use `--check-order` for full validation or `--nocheck-order` to disable it. Default checking can reject some unsorted inputs that GNU comm accepts.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
