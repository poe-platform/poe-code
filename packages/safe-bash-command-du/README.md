# du

Find which parts of a virtual workspace account for its size before deciding what to keep or remove. `du` summarizes files and directory trees, giving an agent or report a way to compare storage costs without opening file contents.

Choose apparent bytes for content size, or allocated space when the filesystem provides that metadata.

```mermaid
flowchart LR
    Input["A workspace whose storage needs explaining"] --> Action["Measure files and aggregate directory totals"]
    Action --> Result["The largest areas to inspect next"]
```

| Task                  | Use              |
| --------------------- | ---------------- |
| Count apparent bytes  | `du -b /payload` |
| Summarize a directory | `du -s /work`    |
| Show readable totals  | `du -h /work`    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { duCommands } from "@poe-platform/safe-bash/commands/du";

shell.use(duCommands());
const result = await shell.exec("du -b /payload");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-b` measures apparent bytes; allocation reports require provider `allocatedBytes` metadata. Unknown allocation produces a diagnostic and suppresses incomplete totals. `-L` follows symlinks. Known filesystem identities deduplicate repeated entries, including mount aliases; `-l` counts each traversal.

Optional limits cover arguments, entries, depth, paths, metadata, output, and work steps. Omitted limits are unbounded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
