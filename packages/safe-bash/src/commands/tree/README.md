# tree

Give an agent a map of the workspace before it opens files. `tree` shows the virtual directory hierarchy as readable text or JSON, with depth and filtering options to keep an overview focused on the part of the workspace that matters.

```mermaid
flowchart LR
    Input["Virtual workspace directories"] --> Work["tree"]
    Work --> Output["A map to choose where to look next"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
tree -L 2 /work
```

Traversal observes the configured filesystem; it is not a snapshot. Set finite traversal and output limits for bounded work.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [tree guide](../../../../safe-bash-command-tree/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
