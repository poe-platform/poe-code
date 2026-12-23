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
| Benchmark levels | `zstd -b3 -e5 -i1 data.txt` |
| Compress a directory | `zstd -r data --output-dir-mirror=compressed` |
| Read a list of paths | `zstd --filelist=files.txt --output-dir-flat=compressed` |
| Use a dictionary   | `zstd -D dictionary -dc data.zst` |
| Train a dictionary | `zstd --train samples/* -o dictionary` |
| Create a patch     | `zstd --patch-from=old new -o patch.zst` |
| Apply a patch      | `zstd -d --patch-from=old patch.zst -o new` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zstdCommands } from "@poe-platform/safe-bash/commands/zstd";

shell.use(zstdCommands());
const result = await shell.exec("zstd -c data.txt");
console.log(result.stdout);
```

## Behavior and limits

Registers `zstd`, `unzstd`, and `zstdcat`. Choose levels `-1` through `-19`, enable `-20` through `-22` with `--ultra`, or use `--fast[=NUM]` for faster compression. The codec also supports the documented frame/window controls. Named files include their uncompressed size in the frame by default. Use `--no-content-size` to omit it or `--content-size` to enable it again; `--stream-size=BYTES` pledges the size of stdin. Files are retained by default; `--rm` removes the compressed source after decompression. Decoded-byte limits are opt-in. Dictionary and patch-base files are limited to 32 MiB. Training accepts up to 65536 named samples totaling 32 MiB, writes `dictionary` by default, and supports `--maxdict` (bytes) and `--dictID`. It preserves samples and requires `-f` to replace an existing output.

`--filelist` reads one path per line, relative to the shell’s current directory; repeat it to read multiple lists. `--output-dir-flat` requires an existing directory. `--output-dir-mirror` creates directories and preserves input hierarchy, rejecting paths containing `..`. Recursive traversal skips symlinks. Batch outputs retain the sandbox’s collision protection: overlapping sources or duplicate destinations fail before file publication, including with `-f`.

Named inputs must be regular, non-symlink files, including with `-f` and stdout output. Force permits replacing an existing destination; it does not enable reading symlinks, devices, sockets, or FIFOs. Use stdin for streamed input. File output is dense: zero bytes are preserved without requesting filesystem holes. `--no-sparse` accepts this behavior; `--sparse` is unsupported and fails before processing input.

File output preserves source access and modification timestamps and permission bits where the filesystem supports them. Ownership restoration is attempted through the retained output inode; unsupported or denied ownership changes leave the filesystem-assigned owner intact. Other metadata failures retain the source, including with `--rm`.

Use `-M2MiB` (or `--memory=2MiB`, `--memlimit`, `--memlimit-decompress`) to limit the decoder window. The default is 128 MiB; `--long=LOG` or `--zstd=wlog=LOG` selects another window limit unless an explicit nonzero memory limit overrides it. A zero memory value selects that default. These controls limit the frame window, not total process memory or decoded output.

`--stream-size` and `--size-hint` accept binary `K`, `KB`, `KiB`, `M`, `MB`, and `MiB` suffixes. A stream-size pledge must match the input. `--zstd=NAME=VALUE,...` accepts upstream window, hash, chain, search, match, strategy, and long-distance-matching parameters and their short aliases; for example, `--zstd=wlog=20,hlog=18,strat=1`. The codec validates parameter ranges. Size hints are limited to the codec's signed 32-bit parameter range, and window logs to 10–30.

The portable codec runs on one thread. `-T0`, `-T1`, and `--single-thread` use that codec; larger thread counts, adaptive compression, rsyncable mode, and multithreaded overlap controls are unsupported and fail explicitly.

Compression produces Zstandard frames only (`--format=zstd`). Decoding also accepts gzip, XZ, and LZMA streams. LZ4 and legacy Zstandard frames from before v0.8.0 are unsupported. Recognized LZ4 frames fail even with plaintext pass-through enabled. Upstream [Zstandard build options](https://github.com/facebook/zstd/blob/v1.5.7/programs/README.md#compilation-variables) make alternative formats and legacy decoding optional. Use the `gzip` or `xz` commands to create those formats in Safe Bash.

`-v` reports compression/decompression summaries on stderr; `-lv` shows frame counts, dictionary ID, window, sizes, ratio, and checksum details. `-V`/`--version` reports the codec version; `-H` shows help. `ZSTD_CLEVEL` and `ZSTD_NBTHREADS` supply defaults that explicit options override. Invalid environment values produce warnings and use defaults; thread counts above one remain unsupported.

Benchmark the portable codec with `zstd -b3 -e5 -i1 -B64K data.txt`: measure levels 3–5, using independent 64 KiB blocks and at least one second per compression and decompression stage. Results go to stdout, so `>results` saves the report; errors go to stderr. Benchmarking itself writes or removes no files. `-S` reports each input separately; otherwise inputs share a report. `-d` benchmarks compressed input, and `-D` supplies a dictionary. With no files, compression uses deterministic synthetic data. `-i0` performs one pass per stage; the default is three seconds. Timings measure this portable implementation, including its streaming overhead, and vary by runtime.

Benchmarks retain at most 32 MiB of input, 64 MiB of compressed data, and 65,536 blocks per group. Cancellation and cumulative decoded-byte limits apply to repeated iterations. Host real-time priority (`--priority=rt`) is unavailable in the sandbox.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
