# zcmp

Compare compressed files byte for byte without unpacking them into the workspace. Accept gzip-compressed or plain inputs through the same command.

```mermaid
flowchart LR
    Input["Gzip or plain files"] --> Command["zcmp"]
    Command --> Output["Byte comparison result"]
```

| Task              | Command              |
| ----------------- | -------------------- |
| Compare two files | `zcmp old.gz new.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zcmpCommands } from "@poe-platform/safe-bash/commands/zcmp";

shell.use(zcmpCommands());
const result = await shell.exec("zcmp old.gz new.gz");
console.log(result.stdout);
```

## Behavior and limits

Underlying comparison options are accepted. `maxDecodedBytes` bounds cumulative decompression work. The source files remain unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
