# sleep

Pause a virtual shell script between operations. Use familiar duration suffixes for polling intervals and paced workflows.

```mermaid
flowchart LR
    Input["Duration"] --> Command["sleep"]
    Command --> Output["Delayed completion"]
```

| Task               | Command     |
| ------------------ | ----------- |
| Wait one second    | `sleep 1`   |
| Wait half a second | `sleep 0.5` |
| Wait one minute    | `sleep 1m`  |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sleepCommands } from "@poe-platform/safe-bash/commands/sleep";

shell.use(sleepCommands());
const result = await shell.exec("sleep 1");
console.log(result.stdout);
```

## Behavior and limits

Waiting participates in the command’s cancellation signal. It does not launch a host sleep process.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
