# Streaming compression

Read compressed inputs in a pipeline or shrink generated files for transfer and storage. Choose gzip, bzip2, XZ, or Zstandard commands to match the format your workflow receives or needs to produce.

```mermaid
flowchart LR
    Input["Raw or compressed bytes"] --> Work["Compress or decompress in a stream"]
    Work --> Output["Data ready for storage or processing"]
```

## Use the commands

Register `byteCommands()` from `@poe-platform/safe-bash`, or select individual command plugins using their guides below. Then pass this syntax to `shell.exec()`:

```sh
gzip -c /work/report.txt > /work/report.txt.gz
```

maxDecodedBytes limits cumulative decompressed output for an invocation. A compressed-input limit and an output limit address different resource costs.

This directory composes command definitions for the byte family. The owning packages document public imports and command options:

- [gzip](../../../../../safe-bash-command-gzip/README.md)
- [bzip2](../../../../../safe-bash-command-bzip2/README.md)
- [xz](../../../../../safe-bash-command-xz/README.md)
- [zstd](../../../../../safe-bash-command-zstd/README.md)
- [zgrep](../../../../../safe-bash-command-zgrep/README.md)
- [zdiff](../../../../../safe-bash-command-zdiff/README.md)
