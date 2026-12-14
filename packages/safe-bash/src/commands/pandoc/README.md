# pandoc

Convert documents between supported markup and office formats with virtual-file input and output.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["pandoc"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
pandoc /work/notes.md -o /work/notes.html
```

Format support, filters, resource loading, and output writers have separate capabilities and limits. See the command guide before enabling external resources.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [pandoc guide](../../../../safe-bash-command-pandoc/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
