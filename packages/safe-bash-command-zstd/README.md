# zstd

Prepare Zstandard artifacts or read ones supplied to your workflow. `zstd` compresses and decodes bytes within virtual shell pipelines, avoiding a separate host codec installation for these file-processing steps.

Use frame inspection and integrity checks when diagnosing a compressed input before handing its contents to another tool.

```mermaid
flowchart LR
    Need["Artifact to compress or verify"] --> Action["zstd: encode, decode, or inspect frames"]
    Action --> Result["Stored artifact or checked input for processing"]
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

Registers `zstd`, `unzstd`, and `zstdcat`. Choose levels `-1` through `-19`, enable `-20` through `-22` with `--ultra`, or use `--fast[=NUM]` for faster compression. The codec also supports the documented frame/window controls. Files are retained by default; `--rm` removes the compressed source after decompression. Decoded-byte limits are opt-in.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
