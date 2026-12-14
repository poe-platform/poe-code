# sponge

Read a complete pipeline before opening its destination for output. Use sponge when a transformation needs to read and then replace the same virtual file.

```mermaid
flowchart LR
    Input["Pipeline output"] --> Command["sponge"]
    Command --> Output["Replacement file"]
```

| Task                      | Command               |
| ------------------------- | --------------------- |
| Replace a file from stdin | `sponge notes.txt`    |
| Append collected input    | `sponge -a notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { spongeCommands } from "@poe-platform/safe-bash/commands/sponge";

shell.use(spongeCommands());
const result = await shell.exec("sponge notes.txt", { stdin: "Updated notes\n" });
console.log(result.stdout);
```

## Behavior and limits

`maxBufferedBytes` defaults to `Infinity`; choose a finite value to bound retained input. Regular files are replaced while preserving permissions. Symlinks are followed; `-a` through a symlink overwrites its target rather than retaining old content. A literal `-` is a filename, not stdout.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
