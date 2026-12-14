# Filesystem metadata commands

Prepare and inspect the files a script works with: read attributes, create temporary files, install copies, or change supported metadata. This command family brings familiar filesystem housekeeping into the virtual workspace, subject to the backing provider's capabilities.

```mermaid
flowchart LR
    Input["Files a workflow needs to prepare or inspect"] --> Work["Read attributes or perform supported housekeeping"]
    Work --> Output["File information and workspace setup for the next step"]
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
