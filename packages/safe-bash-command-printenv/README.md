# printenv

Read the environment visible to a shell command. Inspect selected variables or emit the whole environment for scripts and diagnostics.

```mermaid
flowchart LR
    Input["Shell environment"] --> Command["printenv"]
    Command --> Output["Variable values"]
```

| Task                      | Command                 |
| ------------------------- | ----------------------- |
| Read one variable         | `printenv PATH`         |
| List all variables        | `printenv`              |
| Emit NUL-delimited values | `printenv -0 PATH HOME` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { printenvCommands } from "@poe-platform/safe-bash/commands/printenv";

shell.use(printenvCommands());
const result = await shell.exec("printenv PATH");
console.log(result.stdout);
```

## Behavior and limits

Values come from the virtual command environment. A requested variable that is absent produces a nonzero exit status.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
