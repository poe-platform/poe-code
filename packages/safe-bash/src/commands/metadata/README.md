# Filesystem metadata commands

Inspect metadata, change permissions, create temporary files, resize files, and install copies through the virtual filesystem.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Filesystem metadata commands"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { metadataCommands } from "@poe-platform/safe-bash/commands/metadata";

shell.use(metadataCommands());
```

Then run a command through `shell.exec()`:

```sh
stat /work/notes.txt
```

Each operation requires the backend capability it uses. Advisory remote permission bits do not create host access guarantees.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [chmod](../../../../safe-bash-command-chmod/README.md)
- [stat](../../../../safe-bash-command-stat/README.md)
- [mktemp](../../../../safe-bash-command-mktemp/README.md)
- [truncate](../../../../safe-bash-command-truncate/README.md)
- [install](../../../../safe-bash-command-install/README.md)
