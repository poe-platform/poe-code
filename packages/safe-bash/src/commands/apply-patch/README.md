# apply_patch

Let an agent describe a targeted file change as a patch instead of rewriting the whole file in its response. `apply_patch` adds, updates, moves, and removes virtual files using patch text supplied through stdin or an argument.

```mermaid
flowchart LR
    Input["Agent's patch text"] --> Work["apply_patch"]
    Work --> Output["Targeted changes in the virtual workspace"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
apply_patch '*** Begin Patch
*** Add File: notes.txt
+Hello
*** End Patch'
```

Patches require conditional filesystem publication and removal capabilities. A later failure can leave earlier operations applied; this is not a multi-file transaction.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [apply_patch guide](../../../../safe-bash-command-apply-patch/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
