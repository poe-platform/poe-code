# file

Identify file content and report its likely type without launching a native file utility.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["file"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
file /work/report.pdf
```

Content inspection uses the supplied virtual filesystem and the supported signature profile; it is not an exhaustive format validator.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [file guide](../../../../safe-bash-command-file/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
