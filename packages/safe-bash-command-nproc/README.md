# nproc

Choose a worker count for virtual shell scripts. Report the configured processor count and account for OpenMP limits or processors the caller wants to reserve.

```mermaid
flowchart LR
    Input["Processor configuration"] --> Command["nproc"]
    Command --> Output["Usable processor count"]
```

| Task                 | Use                |
| -------------------- | ------------------ |
| Read available units | `nproc`            |
| Read the total       | `nproc --all`      |
| Reserve one unit     | `nproc --ignore=1` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { nprocCommands } from "@poe-platform/safe-bash/commands/nproc";

shell.use(nprocCommands());
const result = await shell.exec("nproc");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Counts come from the configured virtual profile and respect `OMP_NUM_THREADS` / `OMP_THREAD_LIMIT` where applicable. `--ignore` keeps at least one usable unit. These values are inputs to script scheduling, not a guarantee of host CPU capacity. Argument and output limits are optional and unbounded when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
