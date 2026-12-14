# unalias

Remove shell aliases when a script needs the underlying command name. Clear selected aliases or reset the current alias table.

```mermaid
flowchart LR
    Input["Alias names"] --> Command["unalias"]
    Command --> Output["Updated shell alias table"]
```

| Task               | Command      |
| ------------------ | ------------ |
| Remove an alias    | `unalias ll` |
| Remove all aliases | `unalias -a` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unaliasCommands } from "@poe-platform/safe-bash/commands/unalias";

shell.use(unaliasCommands({ aliases }));
const result = await shell.exec("unalias ll");
console.log(result.stdout);
```

`aliases` is the shell-owned alias map shared with alias registration.

## Behavior and limits

Safe Bash enables alias expansion with `shopt -s expand_aliases`. Use the shell-owned alias map for custom registration; argument and retained alias bytes are bounded by configured limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
