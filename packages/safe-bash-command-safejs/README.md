# safejs

Let a shell workflow use JavaScript for transformations that need more than text filters. This package connects the `node` command to an application-supplied runtime, so scripts can work with virtual files and shell streams through the runtime you already control.

The bridge carries interpreter budgets and declared host operations into execution. Your application supplies those hooks once instead of rebuilding the shell integration for each script.

```mermaid
flowchart LR
    Need["Shell task needing JavaScript"] --> Action["node command and supplied runtime hooks"]
    Action --> Result["Script results in the existing workflow"]
```

| Task                | Command                     |
| ------------------- | --------------------------- |
| Evaluate JavaScript | `node -e "console.log(42)"` |
| Run a script        | `node script.js`            |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { nodeCommands } from "@poe-platform/safe-bash/commands/node";

shell.use(nodeCommands({ runtime, limits: { maxSourceBytes: 1024 * 1024 } }));
const result = await shell.exec('node -e "console.log(42)"');
console.log(result.stdout);
```

`runtime` supplies `run`, `createBudget`, `makeFsModule`, and `declareHostOperation`.

## Behavior and limits

This package is the bridge behind the Node command; it does not add a separate `safejs` command. Supply runtime hooks explicitly. Cancellation is cooperative, quotas are separate, and completed filesystem effects are not rolled back.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
