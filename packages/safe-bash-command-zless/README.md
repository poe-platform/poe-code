# zless

Read compressed logs through the virtual pager interface. Accept gzip or plain input without a separate unpacking command.

```mermaid
flowchart LR
    Input["Gzip or plain file"] --> Command["zless"]
    Command --> Output["Readable text"]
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
