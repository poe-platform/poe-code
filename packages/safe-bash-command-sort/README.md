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
| Read NUL-separated filenames | `sort --files0-from=files.list` |
| Inspect selected keys | `sort --debug -k2,2n records.txt` |
| Repeat a random order | `sort -R --random-source=seed.bin records.txt` |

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

With `_POSIX2_VERSION=199209`, legacy `+FIELD[.CHAR][OPTIONS] [-FIELD[.CHAR][OPTIONS]]` keys use zero-based positions and an exclusive end. For example, `sort +1 -3` selects the same fields as `sort -k2,3`. Modern `-k` keys remain available. Use `--` before a filename such as `+1` to keep it literal in this compatibility mode.

`-g` / `--general-numeric-sort` uses deterministic extended precision matching GNU's x86 long double: 64 significant binary bits with round-to-nearest, ties-to-even, and exponents from −16382 to 16383, including subnormal values. Decimal and hexadecimal inputs share this precision; infinities, NaNs, and nonnumeric keys retain their special ordering. Parsing uses bounded storage even for very long keys. Use `-n` when decimal values must be compared exactly without floating-point rounding.

`-c` / `--check[=diagnose-first]` reports the source name, record number, and first out-of-order record on stderr and exits with status 1. `-C` / `--check=quiet` (also `silent`) checks without the disorder message; input errors still report status 2. Records retain their original bytes and use a NUL terminator with `-z`.

`--files0-from=FILE` reads NUL-separated filenames without splitting spaces or newlines; use `-` to read the list from stdin. File operands cannot accompany a list. A named list can include `-` for stdin data, but a list read from stdin cannot. Empty lists and empty names fail with status 2. Lists stream through the existing bounded record reader, and listed data shares the normal input and record limits.

`--debug` prints each record followed by underlines for its selected keys and, where applicable, the whole-line tie breaker. It reports comparison rules and key warnings on stderr, displays tabs as `>`, and uses newline-delimited annotations even with `-z`. Debug positions follow the byte-based key rules above. It cannot be combined with `-c`, `-C`, or `-o`.

`--parallel=N` accepts a positive integer as an upper bound; sorting currently uses one worker within the existing memory budget. `--random-source=FILE` seeds random ordering from the first 16 bytes of a file in the supplied filesystem. The same seed and keys produce the same order, including spilled runs; duplicate keys remain grouped. Random permutations are implementation-specific and need not match GNU's permutation. Short or unreadable seed files fail before output replacement. The source is unused unless random ordering is selected.

General sorting spills runs through caller-authorized scratch storage. `-T DIR` / `--temporary-directory=DIR` selects a scratch directory in the supplied filesystem, relative to the working directory when needed, overriding `TMPDIR`. Repeated directories are used in turn for spill stores. Without `-T`, storage uses `TMPDIR` or the working directory. Directories must already exist; storage failures propagate and scratch handles are cleaned up. `--compress-program` is unsupported by the random-access spill store and fails with status 2 before reading input or changing output files; no compressor is launched. By default, live stores share SafeFS’s storage-cache allowance and the working budget is twice that allowance. `-S` / `--buffer-size` accepts bare KiB counts, `b` for bytes, and binary `K/M/G/T/P/E/Z/Y/R/Q` suffixes (case-insensitive). Percentages, including fractional percentages, use the caller’s `memoryBytes` budget or the default working budget, never host RAM. CLI sizes below 1 MiB round up to the storage minimum; explicit SDK budgets must be at least 1 MiB. Sizes must fit an exact JavaScript integer. Merge fan-in defaults to 16 and is restricted to 2–32; input bytes and records are unlimited unless capped. Working budgets control batching and caches, not total process memory.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
