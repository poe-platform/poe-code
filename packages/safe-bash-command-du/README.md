# du

Find which parts of a virtual workspace account for its size before deciding what to keep or remove. `du` summarizes files and directory trees, giving an agent or report a way to compare storage costs without opening file contents.

Choose apparent bytes for provider-reported entry sizes, or allocated space when the filesystem provides that metadata.

```mermaid
flowchart LR
    Input["A workspace whose storage needs explaining"] --> Action["Measure files and aggregate directory totals"]
    Action --> Result["The largest areas to inspect next"]
```

| Task                  | Use              |
| --------------------- | ---------------- |
| Count apparent bytes  | `du -b /payload` |
| Summarize a directory | `du -s /work`    |
| Show readable totals  | `du -h /work`    |
| Read a NUL-separated path list | `du -b --files0-from=paths` |
| Report newest modification time | `du -b --time --time-style=full-iso /work` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { duCommands } from "@poe-platform/safe-bash/commands/du";

shell.use(duCommands());
const result = await shell.exec("du -b /payload");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-b` and `--apparent-size` sum provider `size` metadata for files, links, and directories, including each directory’s own size. Providers reporting zero directory bytes retain content-only totals. Character devices, FIFOs, and sockets contribute zero apparent bytes and one inode under `--inodes`, without opening or reading their contents. Allocation reports require provider `allocatedBytes` metadata, including for FIFOs and sockets. Unknown allocation produces a diagnostic and suppresses incomplete totals. `-L` follows symlinks. Known filesystem identities deduplicate repeated entries, including mount aliases; `-l` counts each traversal.

`--inodes -h` formats entry counts in base 1024; `--inodes --si` uses base 1000. Fixed block sizes (`-k`, `-m`, `-B`) do not scale inode counts.

Byte totals, block sizes, and thresholds remain exact beyond JavaScript's safe integer range. Block sizes accept up to 18446744073709551615 bytes, including `E`, `EB`, and `EiB` units. `--threshold` filters every output row, including the `--total` row, using the unrounded byte or inode count. Thresholds accept decimal, leading-zero octal (`010` = 8), and hexadecimal (`0x10` = 16), with optional signs and size suffixes.

Prefix a block size with an apostrophe to group digits, for example `du --apparent-size --block-size="'1" /payload`. Numeric output honors `LC_ALL`, `LC_NUMERIC`, then `LANG`. Exclusions use byte matching in the C/POSIX locale and whole characters and Unicode classes in UTF-8 locales; range collation honors `LC_ALL`, `LC_COLLATE`, then `LANG`. Named numeric and collation locales use the runtime’s Intl locale data, with C behavior when unavailable.

`--files0-from=-` reads paths from stdin and cannot be combined with command-line paths. Empty input reports nothing. `--time=access` and `--time=status` select access and change timestamps; directory timestamps reflect the newest included entry. `--time-style` accepts `full-iso`, `long-iso`, `iso`, or `+` followed by a date format. `TZ` and `TIME_STYLE` configure timezone and default formatting. Unambiguous long-option abbreviations are accepted.

Optional limits cover arguments (including operand lists), entries, depth, paths, metadata, output, and work steps. Omitted limits are unbounded. When a shared memory budget is supplied, traversal metadata, exclusion matching, input lists, and output buffers reserve memory before allocation and release it after use, including cancellation.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
