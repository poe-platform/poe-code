# Streaming archive compression

Feed compressed files into a processing pipeline, or compress its output for storage and transfer. This engine handles gzip, bzip2, XZ/LZMA, and Zstandard streams, saving command and archive authors from implementing codec state across chunks.

Native and WebAssembly consumers share the Rust codecs, so the same compression layer can serve a local application and a portable file-processing tool.

```mermaid
flowchart LR
    A["Input bytes"]
    B["Streaming codec and decoded-byte accounting"]
    C["Compressed or decoded stream"]
    A --> B --> C
```

| Format    | Shell tools                 |
| --------- | --------------------------- |
| gzip (also reads Unix compress, pack, SCO LZH and stored/deflated ZIP) | `gzip`, `gunzip`, `zcat` |
| bzip2     | `bzip2`, `bunzip2`, `bzcat` |
| XZ        | `xz`, `unxz`, `xzcat`       |
| Zstandard | `zstd`                      |

## Use it

Use the command plugins from Safe Bash, then run:

```sh
gzip -c report.txt > report.txt.gz
gzip -dc report.txt.gz
```

Applications do not need to import this internal engine separately. The command packages supply the codec assets and upstream notices.

## Behavior and limits

Codec I/O uses 64 KiB windows, which do not cap total input or decoded output. Bzip2 preserves its level-selected compression blocks across these windows, matching reference compression efficiency without buffering the whole input. Cancellation and cooperative yields occur between codec calls; sorting a block (up to 900 kB at level 9) is synchronous, so output and cancellation can wait for that work to finish. Set command limits for total work and decoded bytes. The synchronous shell path accepts at most 64 KiB input per operand and 128 KiB total output; larger work uses the asynchronous path. When supplied, the caller’s working-memory budget admits transfer buffers and bzip2/XZ/Zstandard backing storage before allocation, including growth. Reservations remain live through awaited writes and are released on completion, failure, or cancellation. Gzip decoder state and output windows use the same budget through the compression dependency. Retained input ownership and staged-file cleanup remain part of the transfer contract.

Seekable decoded inputs for comparison tools and pagers stream into anonymous files in the caller’s filesystem, under `TMPDIR` or the current directory. Reads use bounded windows; completed paths reuse their decoded backing until command cleanup. The caller’s storage policy governs those files, including memory use when the caller supplies a RAM backend. Read-only filesystems use bounded streaming replay for seeks instead.

Gzip and bzip2 stdout and integrity-test modes follow symbolic links to regular files inside the supplied filesystem, leaving the link and target intact. File-replacement mode refuses symbolic-link inputs.

XZ follows symbolic links for stdout, integrity testing, keep, and force modes. Forced replacement removes the link while retaining its target. Decompression maps `.txz` and `.tlz` to `.tar`; compression skips suffixes for the selected format even with force. XZ skips setuid, setgid, and sticky inputs by default and clears these bits from file output.

File output preserves source access and modification timestamps and permission bits where the filesystem supports them, except for the special bits cleared by XZ. Ownership is restored through the retained output inode when permitted; unsupported or denied ownership changes leave the filesystem-assigned owner intact. Other metadata failures retain the source.

See [gzip](../safe-bash-command-gzip/README.md), [xz](../safe-bash-command-xz/README.md), and [zstd](../safe-bash-command-zstd/README.md).
