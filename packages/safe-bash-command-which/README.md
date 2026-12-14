# which

Check which executable path a script can find before relying on its name. `which` searches the virtual environment’s PATH and filesystem, helping diagnose a missing command file or an unexpected lookup result.

Use the resolved path in a diagnostic report or when the next operation needs an explicit executable location.

```mermaid
flowchart LR
    Need["Command name with an uncertain location"] --> Action["which: search the virtual PATH"]
    Action --> Result["Executable path or a missing-file result"]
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
