# uname

Report predictable platform information inside a virtual shell. Let scripts inspect the virtual environment’s kernel name, architecture, and operating-system identifiers.

```mermaid
flowchart LR
    Input["Virtual platform settings"] --> Command["uname"]
    Command --> Output["System identification"]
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
