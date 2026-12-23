# df

Show a workflow how much space its configured virtual mounts report before it produces more files. `df` turns mount capacity and usage into a compact table, useful for workspace dashboards and scripts that need to explain a storage constraint.

Select byte or inode fields and human-readable output according to the decision the report needs to support.

```mermaid
flowchart LR
    Input["The virtual mounts assigned to a workflow"] --> Action["Read configured capacity and usage"]
    Action --> Result["A storage summary for planning output"]
```

| Task                  | Use       |
| --------------------- | --------- |
| Show readable sizes   | `df -h /` |
| Show filesystem types | `df -T /` |
| Inspect inode usage   | `df -i /` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dfCommands } from "@poe-platform/safe-bash/commands/df";

shell.use(dfCommands());
const result = await shell.exec("df -h /");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Human sizes round upward, including fractional units (`1025` bytes becomes `1.1K`) and transitions to the next unit. `-Bhuman-readable` and `-Bsi` select the same formats as `-h` and `-H`; their nonempty prefixes (`-Bhuman`, `-Bh`, `-Bs`) work too. The last size option wins, so `-Bh -k` selects 1K blocks and `-k -Bh` selects readable sizes. Numeric block sizes accept decimal, octal, and hexadecimal integers up to the unsigned 64-bit limit after scaling (`1E` is valid; `1Z` overflows).

Numeric output follows `LC_ALL`, `LC_NUMERIC`, then `LANG`. Prefix a block size with an apostrophe to group digits, for example `df -B"'1"` or `DF_BLOCK_SIZE="'human-readable"`. C/POSIX and unavailable locales use ungrouped numbers and a decimal point.

Tables align Unicode names by terminal display width and replace control characters with `?`. Long filesystem names stay on one line in both default and POSIX output, matching GNU coreutils 9.7.

Capacity and inode values come from configured virtual mount data. Mounts accept `availableBytes` and `availableInodes` independently of total and used values; omitted availability is total minus used. Use `null` for an unknown counter, displayed as `-`. Percentages use `used / (used + available)`, so reserved space affects the percentage and negative availability can exceed 100%. Totals sum known counters.

Without configured mounts, usage sums allocated bytes and unique inodes within each mount; unavailable allocation or identity metadata produces unknown counters instead of estimates. Backend quota and operational failures stop traversal and propagate without incomplete output. Missing or unreadable synthetic mount roots report unknown usage. Usage is never capped at the configured capacity. File counts and usage do not describe the host machine's disks.

Default listings omit pseudo mounts, zero-byte capacity, and duplicate filesystems before computing totals. Mounts share an identity when their `filesystemId` values match; this defaults to `source`. Set distinct IDs for independent filesystems with the same source name, or the same ID for differently named bind mounts. Duplicate selection follows GNU device-name and shorter-target preferences. `--all` includes every configured entry, and explicit operands can select otherwise omitted mounts.

Operands select the deepest containing mount regardless of mount order; paths outside every configured mount report an error. `-P` / `--portability` ignores `DF_BLOCK_SIZE`, `BLOCK_SIZE`, and `BLOCKSIZE`, using 1024-byte blocks (512 with `POSIXLY_CORRECT`). Explicit size options such as `-B`, `-k`, and `-h` still take precedence. `--output` selects columns, `--total` adds totals, and `-t` / `-F` / `-x` filter filesystem types. When `POSIXLY_CORRECT` is set (even to an empty value), option parsing stops at the first file operand; otherwise options can follow operands. `--` explicitly ends option parsing. Long options accept unambiguous prefixes such as `--out=source`; `-v` is accepted and ignored for compatibility. `limits.maxVisitedEntries` bounds visited entries and queued paths. Directory entries are streamed within the remaining budget, allowing for excluded mounts and bounded lookahead; a failure suppresses incomplete usage output. Omitted resource limits are unlimited. Configured mount parsing, selection, and table rendering check the owning execution budget throughout; a refusal propagates unchanged before table output.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
