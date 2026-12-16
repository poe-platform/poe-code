# expr

Handle a small calculation or string decision without turning a shell script into a larger program. `expr` can increment a counter, compare values, or extract part of a string directly from arguments.

Its result and exit status can feed the next assignment or branch in the workflow.

```mermaid
flowchart LR
    Input["A counter, string, or comparison to evaluate"] --> Action["Evaluate the argument expression"]
    Action --> Result["A value or status for the next shell step"]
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

Quote operators such as `*`, parentheses, and `|` so the shell passes them as arguments. A zero or empty result has a false exit status even when evaluation succeeds. UTF-8 locales count Unicode scalars for character operations; C/POSIX counts bytes. Anchored basic-regex matching supports GNU word and buffer escapes, backreferences, and repetition intervals, including omitted lower bounds such as `a\{,2\}`. Integer arithmetic, string operations, and regex matching have separate configured limits.

All comparison operators compare integers numerically when both operands are integers. Otherwise, C/POSIX and C.UTF-8 compare bytes; supported UTF-8 locales use ICU collation, including for equality and inequality. ICU collation can differ from host libc collation. Legacy non-UTF-8 locales are unsupported for character operations and string comparisons.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
