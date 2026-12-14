# Diff and patch

Compare virtual files and apply textual patches without leaving the shell filesystem.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Diff and patch"]
    Work --> Output["Streams or virtual files"]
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
