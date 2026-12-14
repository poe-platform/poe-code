# safejs

Connect an explicit JavaScript runtime to Safe Bash’s Node command. Run scripts over virtual files while keeping interpreter budgets, host operations, and byte streams under application control.

```mermaid
flowchart LR
    Input["JavaScript and virtual files"] --> Command["SafeJS runtime bridge"]
    Command --> Output["Runtime output and file changes"]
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
