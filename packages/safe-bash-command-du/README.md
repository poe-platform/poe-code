# du

Measure the size of files and directory trees. Report apparent bytes, allocated space, or inode counts so agents can inspect the storage they have been given.

```mermaid
flowchart LR
    Input["Virtual filesystem tree"] --> Command["du"]
    Command --> Output["Usage totals"]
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
