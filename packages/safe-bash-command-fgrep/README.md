# fgrep

Find literal text without treating punctuation as a regular expression. Search logs, source fragments, or identifiers containing characters such as brackets and dots.

```mermaid
flowchart LR
    Input["Text and literal pattern"] --> Command["fgrep"]
    Command --> Output["Matching lines"]
```

| Task                    | Use                             |
| ----------------------- | ------------------------------- |
| Find a literal fragment | `fgrep 'a.b[0]' /input.txt`     |
| Show line numbers       | `fgrep -n 'a.b[0]' /input.txt`  |
| Ignore case             | `fgrep -i 'warning' /input.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fgrepCommands } from "@poe-platform/safe-bash/commands/fgrep";

shell.use(fgrepCommands());
const result = await shell.exec("fgrep 'a.b[0]'", {
  stdin: "a.b[0]\nother\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

This alias selects fixed-string matching in the grep engine. It does not interpret the pattern as a regular expression. Matching still follows the engine's binary-input and case-folding rules. See [grep](../safe-bash-command-grep/README.md) for the shared options and limitations.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
