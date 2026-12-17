# printenv

See the configuration a command actually receives. `printenv` reads the virtual shell’s environment, helping you diagnose a missing setting or pass a selected value to the next pipeline step without inspecting application internals.

Ask for individual variables when checking a specific configuration, or print the whole environment when reviewing the session setup.

```mermaid
flowchart LR
    Need["Question about a shell setting"] --> Action["printenv: read visible variables"]
    Action --> Result["The value available to the command"]
```

| Task                      | Command                 |
| ------------------------- | ----------------------- |
| Read one variable         | `printenv PATH`         |
| List all variables        | `printenv`              |
| Emit NUL-delimited values | `printenv -0 PATH HOME` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { printenvCommands } from "@poe-platform/safe-bash/commands/printenv";

shell.use(printenvCommands());
const result = await shell.exec("printenv PATH");
console.log(result.stdout);
```

## Behavior and limits

Long options accept unique abbreviations, such as `--nul` for `--null` and `--hel` for `--help`.

Values come from the virtual command environment. A requested variable that is absent produces exit status 1. An output write failure reports a diagnostic and exit status 2; cancellation and resource-limit failures remain errors.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
