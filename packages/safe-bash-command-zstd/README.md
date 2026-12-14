# zstd

Compress and decode Zstandard files in virtual shell pipelines. Inspect frames, check integrity, or write compressed artifacts without a native codec executable.

```mermaid
flowchart LR
    Input["Bytes or Zstandard file"] --> Command["zstd"]
    Command --> Output["Compressed or decoded bytes"]
```

| Task               | Command                |
| ------------------ | ---------------------- |
| Compress to stdout | `zstd -c data.txt`     |
| Decode to stdout   | `zstdcat data.txt.zst` |
| Check integrity    | `zstd -t data.txt.zst` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zstdCommands } from "@poe-platform/safe-bash/commands/zstd";

shell.use(zstdCommands());
const result = await shell.exec("zstd -c data.txt");
console.log(result.stdout);
```

## Behavior and limits

Registers `zstd`, `unzstd`, and `zstdcat`. The codec supports levels 1–9 and the documented frame/window controls. Files are retained by default; `--rm` removes the compressed source after decompression. Decoded-byte limits are opt-in.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
