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
| Filter executable code | `xz --riscv --lzma2 -c app` |
| Select filters by block | `xz --filters1='delta lzma2' --block-list=1:1MiB,0:0 -c data` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xzCommands } from "@poe-platform/safe-bash/commands/xz";

shell.use(xzCommands());
const result = await shell.exec("xz -c data.txt");
console.log(result.stdout);
```

## Behavior and limits

Registers `xz`, `unxz`, `xzcat`, `lzma`, `unlzma`, and `lzcat`. Compression defaults to preset 6 (an 8 MiB dictionary), matching XZ Utils; use `-0` through `-9` to choose another preset. Execution matches XZ Utils built without threading: `-T0`, `-T1`, and larger valid thread counts use the serial codec; host-thread parallelism is unavailable. `--memlimit-mt-decompress` validates a soft threading limit, which does not restrict serial decoding. Use `-M` / `--memlimit` for hard limits in both directions, or `--memlimit-compress` and `--memlimit-decompress` separately. `maxDecodedBytes` is opt-in; listing requires a retained virtual-file handle. File output needs private staging and publication capabilities.

Custom chains support Delta, LZMA1/LZMA2, and the x86, ARM, ARM Thumb, ARM64, PowerPC, IA-64, SPARC, and RISC-V branch filters. Use individual filter options or `--filters='riscv lzma2:dict=1MiB'`. Define `--filters1` through `--filters9` for `--block-list` selections; chain `0` is the default. An empty list entry repeats the previous entry, and a final size of `0` consumes the remaining input. All selected chains respect compression memory limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
