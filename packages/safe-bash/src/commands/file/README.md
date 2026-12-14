# file

Work out what an unfamiliar file contains before choosing an extractor or converter. `file` examines content in the virtual workspace and reports its likely type without launching a native utility; the selected reader still needs to validate the file.

```mermaid
flowchart LR
    Input["An unfamiliar workspace file"] --> Work["file"]
    Work --> Output["A likely type to choose the next tool"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
file /work/report.pdf
```

Content inspection uses the supplied virtual filesystem and the supported signature profile; it is not an exhaustive format validator.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [file guide](../../../../safe-bash-command-file/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
