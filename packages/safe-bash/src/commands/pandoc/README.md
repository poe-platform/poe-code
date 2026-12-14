# pandoc

Turn a document into the format its next reader needs—for example, markup for text processing or an office format for sharing. `pandoc` converts supported formats using virtual-file input and output, keeping conversion in the same workflow as content preparation.

```mermaid
flowchart LR
    Input["A document in a supported format"] --> Work["pandoc"]
    Work --> Output["A format suited to the next reader"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
pandoc /work/notes.md -o /work/notes.html
```

Format support, filters, resource loading, and output writers have separate capabilities and limits. See the command guide before enabling external resources.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [pandoc guide](../../../../safe-bash-command-pandoc/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
