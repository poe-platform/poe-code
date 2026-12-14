# which

Find executable paths visible to the virtual shell. Check a command location before constructing a script or diagnosing a missing executable.

```mermaid
flowchart LR
    Input["Command name and virtual PATH"] --> Command["which"]
    Command --> Output["Executable path"]
```

| Task                     | Command           |
| ------------------------ | ----------------- |
| Find a command           | `which demo`      |
| Inspect an explicit path | `which /bin/demo` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { whichCommands } from "@poe-platform/safe-bash/commands/which";

shell.use(whichCommands());
const result = await shell.exec("which demo");
console.log(result.stdout);
```

## Behavior and limits

Lookup uses the virtual environment and filesystem. A file must satisfy the command’s executable lookup rules; this does not inspect the host PATH.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
