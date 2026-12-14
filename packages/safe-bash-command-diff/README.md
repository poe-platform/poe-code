# diff

Compare virtual files or directory trees and explain what changed. Produce patches, readable side-by-side output, or machine-oriented line formats.

```mermaid
flowchart LR
    Input["Old and new content"] --> Command["diff"]
    Command --> Output["Difference report or patch"]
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

Exit codes are 0 for equal inputs, 1 for differences, and 2 for errors. Output modes include unified, context, side-by-side, ed, RCS, conditional, and custom line/group formats. Exact brief comparisons use retained reads, including binary input.

Diff storage and line/LCS caches use the supplied filesystem and inherit SafeFS cache defaults. Independent caches add their resident pages, so the cache budget is not a command-wide memory cap. A memory filesystem still holds spilled data in RAM. Configure input, output, line, matrix, file, hunk, and work limits for the comparison sizes you accept.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
