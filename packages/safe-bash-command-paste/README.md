# paste

Combine corresponding lines from several files into tabular rows. Join columns side by side or collapse a file into one delimited line.

```mermaid
flowchart LR
    Input["Line-oriented files"] --> Command["paste"]
    Command --> Output["Combined rows"]
```

| Task                | Use                                |
| ------------------- | ---------------------------------- |
| Combine two columns | `paste /names.txt /values.txt`     |
| Choose a delimiter  | `paste -d, /names.txt /values.txt` |
| Join lines serially | `paste -s -d, /names.txt`          |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { pasteCommands } from "@poe-platform/safe-bash/commands/paste";

shell.use(pasteCommands());
const result = await shell.exec("paste -s -d,", {
  stdin: "Alice\nBob\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default mode combines corresponding records; `-s` joins each input's records serially. Delimiters cycle through Unicode code points, and `-z` uses NUL records. Missing final newlines and empty serial inputs follow the supported command profile.

With `POSIXLY_CORRECT`, options must precede operands. Read failures preserve already admitted output and return status 1. Byte and record limits are available through the table-text options.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
