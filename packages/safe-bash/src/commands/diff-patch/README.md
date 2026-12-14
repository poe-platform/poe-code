# Diff and patch

Review what changed between two virtual files, then apply a textual patch when you want to carry those edits forward. These commands keep comparison and patching in the same workspace as the script that produced the files.

```mermaid
flowchart LR
    Input["Two versions of a virtual file"] --> Work["Compare changes or apply a patch"]
    Work --> Output["Reviewable differences or updated files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { diffPatchCommands } from "@poe-platform/safe-bash";

shell.use(diffPatchCommands());
```

Then run a command through `shell.exec()`:

```sh
diff /work/before.txt /work/after.txt
```

A diff exit status of 1 means differences were found. Patch mutations can have partial effects; review the owning command's optional atomic policy.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [diff](../../../../safe-bash-command-diff/README.md)
- [patch](../../../../safe-bash-command-patch/README.md)
