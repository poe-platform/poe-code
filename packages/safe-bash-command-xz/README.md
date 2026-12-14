# xz

Compress, decompress, and inspect XZ or legacy LZMA data inside the virtual filesystem. Use binary pipelines or archive files without launching an external codec.

```mermaid
flowchart LR
    Input["Bytes or XZ/LZMA file"] --> Command["xz"]
    Command --> Output["Compressed or decoded bytes"]
```

| Task               | Command              |
| ------------------ | -------------------- |
| Compress to stdout | `xz -c data.txt`     |
| Decode to stdout   | `xzcat data.txt.xz`  |
| Inspect an archive | `xz -lv data.txt.xz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xzCommands } from "@poe-platform/safe-bash/commands/xz";

shell.use(xzCommands());
const result = await shell.exec("xz -c data.txt");
console.log(result.stdout);
```

## Behavior and limits

Registers `xz`, `unxz`, `xzcat`, `lzma`, `unlzma`, and `lzcat`. Execution is single-threaded. `maxDecodedBytes` is opt-in; listing requires a retained virtual-file handle. File output needs private staging and publication capabilities.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
