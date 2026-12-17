# xz

Consume an XZ-compressed input or prepare one for storage without leaving the virtual shell. `xz` handles compression, decompression, and inspection, so an archive pipeline can pass bytes directly between its existing steps.

Legacy LZMA (`--format=lzma` or `--format=alone`) and lzip decoding (`--format=lzip`) let the same workflow accept older compressed inputs. XZ automatically detects these formats when decoding; lzip encoding is not supported.

```mermaid
flowchart LR
    Need["Artifact to store or compressed input to read"] --> Action["xz: encode, decode, or inspect"]
    Action --> Result["Compressed delivery or usable content"]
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

Registers `xz`, `unxz`, `xzcat`, `lzma`, `unlzma`, and `lzcat`. Compression defaults to preset 6 (an 8 MiB dictionary), matching XZ Utils; use `-0` through `-9` to choose another preset. Execution is single-threaded. `maxDecodedBytes` is opt-in; listing requires a retained virtual-file handle. File output needs private staging and publication capabilities.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
