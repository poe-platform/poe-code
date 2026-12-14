# uname

Give a script a standard way to ask which virtual platform it is running in. `uname` reports the configured kernel, architecture, and system identifiers, so environment checks can stay in the script instead of becoming application-specific calls.

These values describe the virtual shell; they are not evidence about the host kernel or hardware.

```mermaid
flowchart LR
    Need["Script asks about its environment"] --> Action["uname: report virtual platform identifiers"]
    Action --> Result["Values for the script’s environment check"]
```

| Task                 | Command    |
| -------------------- | ---------- |
| Print all fields     | `uname -a` |
| Read the kernel name | `uname -s` |
| Read architecture    | `uname -m` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unameCommands } from "@poe-platform/safe-bash/commands/uname";

shell.use(unameCommands());
const result = await shell.exec("uname -a");
console.log(result.stdout);
```

## Behavior and limits

The command reports virtual identifiers such as `Sandbox` and `VFS-ish/GNU`; it is not a probe of the host kernel. Quotas are unlimited unless configured.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
