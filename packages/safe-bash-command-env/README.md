# env

Inspect or replace the environment passed to a virtual command. Keep configuration scoped to one invocation instead of changing the host process.

```mermaid
flowchart LR
    Input["Environment and command"] --> Command["env"]
    Command --> Output["Configured command invocation"]
```

| Task                            | Use                 |
| ------------------------------- | ------------------- |
| Print variables                 | `env`               |
| Start with an empty environment | `env -i NAME=value` |
| Remove a variable               | `env -u NAME`       |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { envCommands } from "@poe-platform/safe-bash/commands/env";

shell.use(envCommands());
const result = await shell.exec("env");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Assignments replace existing values without changing their position; new names append in assignment order. `-i` starts from an empty environment and `-u` removes a name. Child execution uses the virtual invocation capability. Host process environment is not mutated. Argument and split-string limits are configurable.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
