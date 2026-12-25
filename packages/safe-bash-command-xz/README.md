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

File decompression maps `.txz` and `.tlz` to `.tar`. Compression skips existing format suffixes, including their tar aliases, even with `-f`. Skipped files return warning status 2; `-q` silences the warning. Symbolic links are followed with `-c`, `-t`, `-k`, or `-f`; forced replacement removes the link and preserves its target. Files with setuid, setgid, or sticky bits are skipped unless using those modes. File output preserves supported source permissions, ownership, and timestamps, clearing special permission bits. If an XZ footer is corrupt, decoded stdout is preserved and the command exits 1; named output files are published only after decoding succeeds.

Custom chains support Delta, LZMA1/LZMA2, and the x86, ARM, ARM Thumb, ARM64, PowerPC, IA-64, SPARC, and RISC-V branch filters. Use individual filter options or `--filters='riscv lzma2:dict=1MiB'`. Define `--filters1` through `--filters9` for `--block-list` selections; chain `0` is the default. An empty list entry repeats the previous entry, and a final size of `0` consumes the remaining input. All selected chains respect compression memory limits.

`XZ_DEFAULTS` and `XZ_OPT` supply whitespace-separated options before the command line; command-line options take precedence. `--files[=FILE]` reads newline-delimited filenames and `--files0[=FILE]` reads NUL-delimited filenames, using stdin when FILE is omitted. Empty entries are ignored, every name needs its delimiter, and a listed `-` names a real file. Lists and payloads share the host input budget.

Use `-v` for compression/decompression size statistics and `-vv` for the encoder's filter and memory details. `--long-help`, `--filters-help`, and `--version` describe the available options and compiled liblzma. `--info-memory` reports configured limits without inspecting host RAM; its robot output uses zero for unavailable hardware memory and unused threaded limits, and one for the serial runtime's thread count.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
