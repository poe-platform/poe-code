# timeout

Give a virtual command a deadline. Forward its output while requesting cancellation when the allotted duration expires.

```mermaid
flowchart LR
    Input["Duration and child command"] --> Command["timeout"]
    Command --> Output["Output with a deadline"]
```

| Task                            | Command                                 |
| ------------------------------- | --------------------------------------- |
| Limit a command to five seconds | `timeout 5s sleep 10`                   |
| Keep the child status           | `timeout --preserve-status 5s sleep 10` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { timeoutCommands } from "@poe-platform/safe-bash/commands/timeout";

shell.use(timeoutCommands());
const result = await shell.exec("timeout 5s sleep 10");
console.log(result.stdout);
```

The example also needs the `sleep` command registered in the shell.

## Behavior and limits

Timeout is cooperative and does not itself provide native process termination. Expiry normally returns 124; a zero duration disables the deadline. Nonzero `--kill-after` requires a trusted host policy. Register the child command separately.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
