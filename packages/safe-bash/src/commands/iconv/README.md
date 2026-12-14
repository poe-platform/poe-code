# iconv

Prepare text from another encoding for the tool that needs to read it next. `iconv` converts supported character encodings in byte pipelines, helping avoid garbled text when a workflow receives files from different systems.

```mermaid
flowchart LR
    Input["Text in a supported source encoding"] --> Work["iconv"]
    Work --> Output["Bytes in the next tool's encoding"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
iconv -f UTF-8 -t UTF-16LE /work/message.txt
```

Supported encodings and malformed-input behavior are defined by the owning command; naming an encoding does not install a codec.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [iconv guide](../../../../safe-bash-command-iconv/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
