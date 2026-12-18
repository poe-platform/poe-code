# comm

Work out what was added, removed, or kept between two inventories. Given sorted lists of paths, identifiers, or records, `comm` separates shared entries from entries found on only one side.

Choose the columns you want to produce a change list directly, without writing set-comparison code around the two exports.

```mermaid
flowchart LR
    Input["Two sorted inventories"] --> Action["Separate shared and unique records"]
    Action --> Result["An additions, removals, or overlap list"]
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

Inputs must already be sorted with the same collation. Columns 1, 2, and 3 contain left-only, right-only, and common records; `-1`, `-2`, and `-3` suppress those columns. Locale precedence is `LC_ALL`, `LC_COLLATE`, then `LANG`; UTF-8 (also the default when no codeset is specified) and ISO-8859-1 / Latin-1 codesets use the selected language’s ICU collation. C/POSIX locales and unsupported locales or codesets use byte order. ICU ordering is not guaranteed to match every libc locale table; sort both inputs with the same collation implementation, or use `LC_ALL=C` for portable byte ordering. Use `--check-order` for full validation or `--nocheck-order` to disable it. Default checking starts with reads after the first unpaired record; it does not retroactively check earlier transitions.

Locale comparison prepares each live record once and releases its stored text as the merge advances. When supplied, `CommandContext.memoryBudget` admits this storage before decoding.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
