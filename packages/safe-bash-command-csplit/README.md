# csplit

Break a combined log or generated report into separate files that can be processed independently. `csplit` uses line numbers or recognizable section markers, saving a script from manually tracking boundaries and writing each output.

Choose the filename pattern once and repeat the split rule across all matching sections.

```mermaid
flowchart LR
    Input["One report containing repeated sections"] --> Action["Split at line or pattern boundaries"]
    Action --> Result["Separate files for per-section processing"]
```

| Task                 | Use                                    |
| -------------------- | -------------------------------------- |
| Split before line 2  | `csplit -f /part /input.txt 2`         |
| Split at headings    | `csplit /input.txt '/^Chapter/' '{*}'` |
| Suppress byte counts | `csplit -s /input.txt 2`               |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csplitCommands } from "@poe-platform/safe-bash/commands/csplit";

shell.use(csplitCommands());
const result = await shell.exec("csplit -f part - 2", {
  stdin: "first\nsecond\nthird\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`/REGEXP/[OFFSET]` splits at a match; `%REGEXP%[OFFSET]` discards a section. `{N}` and `{*}` repeat boundaries. `-f`, `-n`, and `-b` choose output names; `-k` keeps created files after failure. Otherwise owned outputs are cleaned up.

BRE matching follows `LC_ALL`, then `LC_CTYPE` / `LC_COLLATE`, then `LANG`. C/POSIX use byte character classes; UTF-8 language locales use Unicode classes and locale collation for ranges and single-character equivalence classes. Language collation uses the runtime’s `Intl.Collator`.

The apostrophe flag in `-b` groups decimal suffixes using `LC_ALL`, then `LC_NUMERIC`, then `LANG`. C/POSIX locales leave digits ungrouped; language locales use the runtime’s `Intl.NumberFormat` with ASCII digits.

Patterns use basic regular expressions: unescaped `+` and `{}` are literal. The exported `evalSyncCsplit` handles help and version requests; splitting returns `undefined` before any file access so callers use the regular command with owned cleanup.

File operands, prefixes, and formatted output names preserve non-NUL filename bytes when the filesystem supports them. Backends that only support UTF-8 names still reject other names.

Sequential splits release consumed lines; negative regex offsets retain only the required lookbehind. The buffer budget measures live storage, while input-byte and line limits remain cumulative.

The filesystem must support guarded creation and owned cleanup. File, byte, line, pattern, path, work, and regex budgets are independent and unlimited when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
