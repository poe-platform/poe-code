# diff

Show a reviewer what an edit changed without making them reread both versions. `diff` compares files or directory trees and produces contextual patches, side-by-side text, or a simple difference status for automation.

Use it after an agent edit or document generation step to turn the resulting workspace changes into something a person can assess.

```mermaid
flowchart LR
    Input["Workspace content before and after an edit"] --> Action["Compare files or directory trees"]
    Action --> Result["A change report for review or automation"]
```

| Task                  | Use                           |
| --------------------- | ----------------------------- |
| Create a unified diff | `diff -u /before /after`      |
| Compare directories   | `diff -r /old /new`           |
| Return a brief result | `diff --brief /before /after` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { diffCommands } from "@poe-platform/safe-bash/commands/diff";

shell.use(diffCommands());
const result = await shell.exec("diff -u /before /after");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Exit codes are 0 for equal inputs, 1 for differences, and 2 for errors. Unified and context headers include filesystem modification times with nanosecond precision in UTC. Missing files retain their requested names and use the Unix epoch; inputs without timestamp metadata also use the epoch. Explicit `--label` values replace the entire header name and timestamp. Output modes include unified, context, side-by-side, ed, RCS, conditional, and custom line/group formats. `--tabsize` controls comparison and display tab stops; `--suppress-blank-empty` omits padding on empty output lines. `--color=none` and `--color=never` disable color; `auto` also emits plain text because command sinks are byte streams. `--color=always` includes ANSI color bytes within the output limit. `--palette=hd=1:ln=36:de=31:ad=32` customizes headers, line numbers, deletions, and additions; `lc`, `rc`, and `rs` control the escape delimiters and reset. Malformed active palettes warn and fall back to plain output. `--help` shows usage without opening inputs; `--version` and `-v` report the Safe Bash command package version. Unique long-option prefixes are accepted. GNU search hints `--horizon-lines`, `--speed-large-files`, and `-H` are accepted while retaining the bounded comparison algorithm. Exact brief comparisons use retained reads, including binary input. `--binary` accepts the default byte-preserving I/O; it does not force text comparison or disable `--strip-trailing-cr`. Side-by-side padding and clipping follow `LC_CTYPE`: C/POSIX preserves non-ASCII bytes without counting them as display columns, while UTF-8 locales use Unicode display widths. Regex character classes follow `LC_CTYPE`; regex ranges and directory order follow `LC_COLLATE`, with `LC_ALL` taking precedence and `LANG` providing the fallback. Like GNU diff, case-insensitive content and filename comparisons fold ASCII bytes in UTF-8 locales. Filename folding also matches a file operand against a directory entry, preferring the exact spelling and otherwise the first folded match. Recursive comparisons preserve Unix filename bytes, including non-UTF-8 names, and quote special characters in patch headers. Exclusion files match filename bytes without requiring UTF-8.

Recursive comparisons spill pending paths and parent identities to the supplied filesystem as needed. Diff storage and line/LCS caches use the supplied filesystem and inherit SafeFS cache defaults. Independent caches add their resident pages, so the cache budget is not a command-wide memory cap. A memory filesystem still holds spilled data in RAM. Configure input, output, line, matrix, file, hunk, and work limits for the comparison sizes you accept.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
