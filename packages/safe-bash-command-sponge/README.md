# sponge

Transform a file through a pipeline and write the result back to that same file. `sponge` waits until it has read the pipeline before opening the destination, avoiding the early truncation caused by ordinary redirection to an input file.

Use it for cleanup commands that should replace their source, such as sorting a list and keeping the result under the original name.

```mermaid
flowchart LR
    Need["File being read by a transformation"] --> Action["sponge: collect output before opening destination"]
    Action --> Result["Transformed content written back"]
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
