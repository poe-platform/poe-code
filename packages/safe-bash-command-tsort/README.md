# tsort

Turn dependency pairs into an order that respects them. Use topological sorting to plan build steps, tasks, or other directed dependencies.

```mermaid
flowchart LR
    Input["Pairs of dependent names"] --> Command["tsort"]
    Command --> Output["Topological order or cycle diagnostic"]
```

| Task                    | Command                  |
| ----------------------- | ------------------------ |
| Order pairs from a file | `tsort dependencies.txt` |
| Read pairs from stdin   | `tsort`                  |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tsortCommands } from "@poe-platform/safe-bash/commands/tsort";

shell.use(tsortCommands());
const result = await shell.exec("tsort dependencies.txt");
console.log(result.stdout);
```

## Behavior and limits

Input is a whitespace-separated sequence of pairs. Cycles are reported as errors; a graph can have multiple valid orders. Configure the command’s graph and output limits for large inputs.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
