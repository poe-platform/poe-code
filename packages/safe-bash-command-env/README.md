# env

Run one command with the configuration it needs without leaving those settings behind for later steps. `env` can add or remove variables, or start from an empty environment when a workflow should make every input explicit.

It also prints the virtual invocation's environment to help explain why a command behaved differently between runs.

```mermaid
flowchart LR
    Input["A command needing specific configuration"] --> Action["Build its invocation environment"]
    Action --> Result["A run with scoped settings"]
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

Assignments replace existing values without changing their position; new names append in assignment order. `-i` starts from an empty environment and `-u` removes a name. Child execution uses the virtual invocation capability. Host process environment is not mutated. Argument and split-string limits are configurable. Invalid options and setup failures return status 125. A missing child command returns 127; other execution failures return 126. Completed child commands keep their own exit status.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
