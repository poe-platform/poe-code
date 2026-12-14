# apply_patch

Apply structured patches to virtual files. Add, update, move, and remove files using a literal patch supplied through stdin or an argument.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["apply_patch"]
    Work --> Output["Output or virtual-file changes"]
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
