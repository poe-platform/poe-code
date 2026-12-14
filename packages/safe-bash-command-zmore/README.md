# zmore

Read gzip-compressed or plain files through the virtual more command. Use familiar pager syntax when examining archived text.

```mermaid
flowchart LR
    Input["Gzip or plain file"] --> Command["zmore"]
    Command --> Output["Readable text"]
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

Accepts the underlying pager options. A cumulative `maxDecodedBytes` limit bounds decompression; source files remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
