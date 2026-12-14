# iconv

Convert text between supported character encodings in byte pipelines.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["iconv"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
iconv -f UTF-8 -t UTF-16LE /work/message.txt
```

Supported encodings and malformed-input behavior are defined by the owning command; naming an encoding does not install a codec.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [iconv guide](../../../../safe-bash-command-iconv/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
