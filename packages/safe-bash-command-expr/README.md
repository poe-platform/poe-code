# expr

Evaluate a small expression directly from shell arguments. Do integer arithmetic, compare values, or extract a substring without starting another language runtime.

```mermaid
flowchart LR
    Input["Expression arguments"] --> Command["expr"]
    Command --> Output["Value and truth exit status"]
```

| Task                | Use                     |
| ------------------- | ----------------------- |
| Add integers        | `expr 2 + 3`            |
| Measure a string    | `expr length hello`     |
| Extract a substring | `expr substr hello 2 3` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { exprCommands } from "@poe-platform/safe-bash/commands/expr";

shell.use(exprCommands());
const result = await shell.exec("expr 2 + 3");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Quote operators such as `*`, parentheses, and `|` so the shell passes them as arguments. A zero or empty result has a false exit status even when evaluation succeeds. UTF-8 locales count Unicode scalars for character operations; C/POSIX counts bytes. Integer arithmetic, string operations, and anchored basic-regex matching have separate configured limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
