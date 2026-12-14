# fd

Find virtual files by name with a concise search command. Filter the tree by file type and extension for scripts or agent navigation.

```mermaid
flowchart LR
    Input["Directory tree and pattern"] --> Command["fd"]
    Command --> Output["Matching paths"]
```

| Task                | Use                    |
| ------------------- | ---------------------- |
| Find matching names | `fd report /work`      |
| Select files        | `fd -t f report /work` |
| Select an extension | `fd -e ts . /work`     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fdCommands } from "@poe-platform/safe-bash/commands/fd";

shell.use(fdCommands());
const result = await shell.exec("fd report /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Hidden files and applicable ignore rules are skipped by default. `-H` includes hidden entries; `-I` disables automatic ignore files. Patterns can be regular expressions, `-g` globs, or `-F` literals. `-x` and `-X` invoke registered virtual commands.

Ignore files come from the virtual filesystem, not host Git configuration. Limits cover traversal, patterns, input/output, and work. Use explicit roots and depth limits for large trees.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
