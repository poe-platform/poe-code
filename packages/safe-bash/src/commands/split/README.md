# split

Split a virtual file or byte stream into smaller files for later processing.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["split"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
split -l 100 /work/rows.txt /work/part-
```

Output goes to the supplied filesystem. Resource caps and partial-output behavior are configured by the command.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [split guide](../../../../safe-bash-command-split/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
