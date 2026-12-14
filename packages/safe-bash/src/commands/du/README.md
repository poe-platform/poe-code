# du

Measure directory usage through the filesystem supplied to your shell.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["du"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
du -s /work
```

Default accounting uses provider-reported allocation. Missing allocation is unknown; it must not be invented from logical file size.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [du guide](../../../../safe-bash-command-du/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
