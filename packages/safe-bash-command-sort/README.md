# sort

Put unordered records into a form the next step can compare or scan. `sort` orders text by whole lines or selected keys, making it useful for ranked reports, duplicate removal, and preparing inputs for ordered processing.

Choose numeric or version comparisons when ordinary character ordering would put the records in the wrong sequence.

```mermaid
flowchart LR
    Need["Unordered records or duplicate entries"] --> Action["sort: choose keys and comparison rules"]
    Action --> Result["An ordered list for review or processing"]
```

| Task                   | Command               |
| ---------------------- | --------------------- |
| Sort lines             | `sort names.txt`      |
| Sort numbers           | `sort -n numbers.txt` |
| Remove duplicate lines | `sort -u names.txt`   |
| Check ordering         | `sort -c names.txt`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sortCommands } from "@poe-platform/safe-bash/commands/sort";

shell.use(sortCommands());
const result = await shell.exec("sort names.txt");
console.log(result.stdout);
```

## Behavior and limits

Sorting supports `C`, `POSIX`, and `C.UTF-8` (also `C.utf8`, `C.UTF8`, and `C.utf-8`). Each of `LC_COLLATE`, `LC_CTYPE`, `LC_NUMERIC`, and `LC_TIME` resolves from `LC_ALL`, then its category setting, then `LANG`, defaulting to `C`; empty settings are ignored. Other locales fail with status 2 before input is read or output files are changed. Use `LC_ALL=C sort …` for deterministic byte ordering. Case folding, dictionary/printing filters, blanks, and key positions operate on bytes; numbers use a dot decimal point without grouping, and months use English abbreviations.

General sorting spills runs through caller-authorized scratch storage. By default, live stores share SafeFS’s storage-cache allowance and the working budget is twice that allowance. `-S` / `--buffer-size` accepts bare KiB counts, `b` for bytes, and binary `K/M/G/T/P/E/Z/Y/R/Q` suffixes (case-insensitive). Percentages, including fractional percentages, use the caller’s `memoryBytes` budget or the default working budget, never host RAM. CLI sizes below 1 MiB round up to the storage minimum; explicit SDK budgets must be at least 1 MiB. Sizes must fit an exact JavaScript integer. Merge fan-in defaults to 16 and is restricted to 2–32; input bytes and records are unlimited unless capped. Working budgets control batching and caches, not total process memory.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
