# xxd

Inspect bytes as hexadecimal, binary, or C data, and turn hex dumps back into bytes. Use xxd for binary debugging and small payload transformations.

```mermaid
flowchart LR
    Input["Bytes or hex dump"] --> Command["xxd"]
    Command --> Output["Readable dump or reconstructed bytes"]
```

| Task                    | Command                        |
| ----------------------- | ------------------------------ |
| Inspect bytes           | `xxd data.bin`                 |
| Print plain hexadecimal | `xxd -p data.bin`              |
| Reverse a hex dump      | `xxd -r dump.txt restored.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xxdCommands } from "@poe-platform/safe-bash/commands/xxd";

shell.use(xxdCommands());
const result = await shell.exec("xxd data.bin");
console.log(result.stdout);
```

## Behavior and limits

Reverse writes preserve existing bytes outside decoded ranges. Seekable files support out-of-order addresses; stdout fills forward gaps with zeros. Set `limits.maxInputBytes` to bound admitted data.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
