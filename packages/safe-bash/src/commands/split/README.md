# split

Break a large input into smaller files that later steps can process individually. `split` accepts virtual files or byte streams, so chunking can sit directly between data preparation and per-file processing in a shell workflow.

```mermaid
flowchart LR
    Input["A file or incoming byte stream"] --> Work["split"]
    Work --> Output["Smaller files for separate processing"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
split -l 100 /work/rows.txt /work/part-
```

Output goes to the supplied filesystem. Resource caps and partial-output behavior are configured by the command.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [split guide](../../../../safe-bash-command-split/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
