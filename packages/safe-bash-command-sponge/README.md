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

`sponge` keeps a bounded page cache and spills larger input to anonymous temporary storage in the supplied filesystem. It uses `TMPDIR` (relative to the working directory when needed), or the working directory when `TMPDIR` is unset or empty. Small input needs no temporary storage. The default cache is 8 MiB; a shell memory budget reduces it to one 16 KiB page. A memory-backed filesystem still holds spilled bytes in RAM; use an external backing provider for large streams. Temporary handles are released on success, failure, or cancellation.

`maxBufferedBytes` defaults to `Infinity`; choose a finite value to cap total input, including spilled bytes. It also bounds combined output when appending to regular files. Regular files are replaced while preserving permissions. When the filesystem cannot replace a file, `sponge` writes to it directly after collecting stdin; this fallback also updates hard links and is not atomic. Conflicts and quota failures still stop the write. Symlinks are followed; `-a` through a symlink overwrites its target rather than retaining old content. A literal `-` is a filename, not stdout. I/O failures return status 1 with the failed operation and a filesystem error description; cancellation and shell budget failures propagate to the shell.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
