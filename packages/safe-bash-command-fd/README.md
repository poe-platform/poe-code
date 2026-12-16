# fd

Find the files worth opening before an agent starts reading a workspace. `fd` combines a concise name search with type and extension filters, so common tasks such as locating source files or documents do not need a full tree listing.

Its default hidden-file and ignore handling helps focus the search, with explicit switches when those entries are relevant too.

```mermaid
flowchart LR
    Input["A workspace and the kind of file needed"] --> Action["Search names, extensions, and types"]
    Action --> Result["A focused set of paths to inspect"]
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

Hidden files and applicable ignore rules are skipped by default. Rules in `.fdignore`, `.ignore`, `.gitignore`, and `.git/info/exclude` take precedence in that order over `--ignore-file` rules and the global fd ignore file. The global file is read from `$XDG_CONFIG_HOME/fd/ignore` or `$HOME/.config/fd/ignore` inside the virtual filesystem; `--no-global-ignore-file` disables it. `-H` includes hidden entries; `-I` disables automatic ignore files. Patterns can be Rust regular expressions, `-g` globs, or `-F` literals. Regular expressions support named captures and inline flags such as `(?x)`; lookarounds and backreferences are rejected. A dot matches newlines in filenames unless `(?-s)` disables that behavior. `-x` and `-X` invoke registered virtual commands.

Name and ordinary type searches use directory entries without fetching metadata for each file. Size, age, executable and empty-file filters fetch the attributes they need; `-L` resolves symlink targets before filtering.

Ignore files come from the virtual filesystem, not host Git configuration. Limits cover traversal, patterns, input/output, and work. Use explicit roots and depth limits for large trees.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
