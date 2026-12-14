# seq

Generate numeric sequences for loops, labels, and pipeline input. Choose a starting value, step, separator, or numeric format.

```mermaid
flowchart LR
    Input["Range and increment"] --> Command["seq"]
    Command --> Output["Sequence of numbers"]
```

| Task                  | Command          |
| --------------------- | ---------------- |
| Count to five         | `seq 5`          |
| Count by twos         | `seq 2 2 10`     |
| Use a comma separator | `seq -s ',' 1 5` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { seqCommands } from "@poe-platform/safe-bash/commands/seq";

shell.use(seqCommands());
const result = await shell.exec("seq 5");
console.log(result.stdout);
```

## Behavior and limits

Numeric locale controls grouped formatting through `LC_ALL`, `LC_NUMERIC`, then `LANG`. Leading whitespace in numeric operands is accepted; trailing whitespace is rejected.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
