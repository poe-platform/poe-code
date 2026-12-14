# zless

Read a rotated log without first extracting it into the workspace. `zless` accepts gzip or plain files through the virtual pager interface, so a diagnostic workflow can keep the same reading command for either form.

The source stays unchanged while its decoded text becomes available for inspection.

```mermaid
flowchart LR
    Need["Rotated gzip log needing inspection"] --> Action["zless: decode for the virtual pager"]
    Action --> Result["Readable log text without an extracted copy"]
```

| Task                  | Command            |
| --------------------- | ------------------ |
| Read a compressed log | `zless app.log.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zlessCommands } from "@poe-platform/safe-bash/commands/zless";

shell.use(zlessCommands());
const result = await shell.exec("zless app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Accepts the underlying pager options. A cumulative `maxDecodedBytes` limit bounds decompression; source files remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
