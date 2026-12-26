# nproc

Give a ported script a processor-count value it can use when choosing how many workers to request. `nproc` reports the configured virtual profile and supports reserving units, so the script does not have to hard-code the same count for every run.

The result is a scheduling input supplied by the environment, not a promise of available host CPU capacity.

```mermaid
flowchart LR
    Input["A script choosing its requested worker count"] --> Action["Apply the virtual count and configured limits"]
    Action --> Result["A count for the script scheduling decision"]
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

Counts come from the configured virtual profile and respect `OMP_NUM_THREADS` / `OMP_THREAD_LIMIT` where applicable. `--ignore` keeps at least one usable unit. Counts retain exact 64-bit unsigned precision; `--ignore` rejects values above 18446744073709551615. OpenMP counts must start with a digit after C-locale whitespace (space, tab, newline, vertical tab, form feed, or carriage return), use the first comma-separated value, and clamp overflow to that maximum. The same whitespace is allowed after the count; Unicode spaces such as nonbreaking space invalidate the value. GNU long options accept unique prefixes, such as `--a` and `--i=1`. Options can follow operands unless `--` or `POSIXLY_CORRECT` stops option parsing. These values are inputs to script scheduling, not a guarantee of host CPU capacity. Argument and output limits are optional and unbounded when omitted.

When the caller supplies a shared memory budget, stdout and diagnostic UTF-8 buffers are admitted before encoding and remain accounted for until the output sink settles, including after cancellation. Admission and writer failures propagate unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
