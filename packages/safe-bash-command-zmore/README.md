# zmore

Keep a `more`-based reading workflow usable when a text file has been compressed. `zmore` handles gzip and plain input, removing the separate decompression command from a script that presents archived text for inspection.

It passes supported pager options through while leaving the source file unchanged. With multiple files, each file has a filename heading, including when output is redirected.

```mermaid
flowchart LR
    Need["Archived text used by a more workflow"] --> Action["zmore: decode and pass pager options"]
    Action --> Result["Text available through the same reading workflow"]
```

| Task                  | Command            |
| --------------------- | ------------------ |
| Read a compressed log | `zmore app.log.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zmoreCommands } from "@poe-platform/safe-bash/commands/zmore";

shell.use(zmoreCommands());
const result = await shell.exec("zmore app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Accepts the underlying pager options. When a named file is missing, it tries the same name with `.gz`, `.z`, then `.Z` appended. Decoded text is retained when a file is corrupt or truncated; gzip diagnostics appear in the pager output, and later files are still displayed. A cumulative `maxDecodedBytes` limit bounds decompression; source files remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
