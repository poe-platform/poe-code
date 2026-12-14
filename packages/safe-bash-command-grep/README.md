# grep

Find relevant lines in virtual files and pipelines. Use literal or regular-expression matching, context lines, and recursive selection to narrow large text inputs.

```mermaid
flowchart LR
    Input["Text and search pattern"] --> Command["grep"]
    Command --> Output["Matching lines"]
```

| Task                  | Use                           |
| --------------------- | ----------------------------- |
| Show line numbers     | `grep -n error /log.txt`      |
| Use a literal pattern | `grep -F 'a.b[0]' /input.txt` |
| Include nearby lines  | `grep -C 2 error /log.txt`    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { grepCommands } from "@poe-platform/safe-bash/commands/grep";

shell.use(grepCommands());
const result = await shell.exec("grep -n alpha", {
  stdin: "alpha\nbeta\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default searches skip input containing NUL or invalid UTF-8; `-a` explicitly treats it as text. UTF-8 literals are supported, but case folding and word boundaries use ASCII rules. `-P` supports lookahead and fixed-length lookbehind, not variable-length lookbehind or backreferences.

Use `-F` for literal matching, `-E` for extended patterns, and `-r` for recursion. Regex and stream limits are configurable. Aliases are available as separate [egrep](../safe-bash-command-egrep/README.md) and [fgrep](../safe-bash-command-fgrep/README.md) plugins.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
