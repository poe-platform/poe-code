# tree

Display a virtual directory hierarchy as a readable tree or structured JSON.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["tree"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
tree -L 2 /work
```

Traversal observes the configured filesystem; it is not a snapshot. Set finite traversal and output limits for bounded work.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [tree guide](../../../../safe-bash-command-tree/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
