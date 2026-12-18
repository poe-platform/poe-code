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
| Restore signal handling | `env --default-signal=TERM command` |
| Ignore or block signals | `env --ignore-signal=PIPE --block-signal=TERM command` |
| Report signal handling to stderr | `env --list-signal-handling command` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { envCommands } from "@poe-platform/safe-bash/commands/env";

shell.use(envCommands());
const result = await shell.exec("env");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Assignment and inherited values retain their original bytes when printed or passed to a child command. Assignments replace existing values without changing their position; new names append in assignment order. `-i` starts from an empty environment and `-u` removes a name. Child execution uses the virtual invocation capability. Host process environment is not mutated. Argument and split-string limits are configurable. Environment construction uses the invocation’s shared memory budget before allocating storage, and retains that reservation until listing or child execution finishes. Inherited values are shared rather than copied. Parsing, environment updates, and output check the invocation’s execution budget and yield during long work; a budget denial stops output and child dispatch while preserving the original reason.

Signal options use GNU/Linux names or numbers and accept comma-separated lists after `=`. Omitting a list selects all signals; an empty list selects none. Options apply in order, and `--default-signal` also unblocks the selected signals. Nested `env` calls inherit these settings. Explicitly resetting or ignoring KILL or STOP fails with status 125; selecting all skips them.

These settings control the invocation's explicit `processSignals` channel. Ignored and blocked signals are withheld from the child subscriber for that invocation; they are not replayed to a later invocation. Owner cancellation and resource limits remain active. No host process handlers or masks are changed. Reports describe this virtual signal state, and are emitted only when running a command. Invalid options and setup failures return status 125. A missing child command returns 127; other execution failures return 126. Completed child commands keep their own exit status.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
