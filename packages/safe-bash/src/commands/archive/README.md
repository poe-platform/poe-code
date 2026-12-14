# Archive commands

Bundle a workflow's files for download, inspect an incoming archive, or extract inputs for the next command. TAR and ZIP operations work in the same virtual filesystem as the rest of the script, avoiding a separate host-file export step.

```mermaid
flowchart LR
    Input["Files to bundle or an incoming archive"] --> Work["Create, inspect, or extract entries"]
    Work --> Output["A downloadable bundle or files for the next step"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { archiveCommands } from "@poe-platform/safe-bash/commands/archive";

shell.use(archiveCommands());
```

Then run a command through `shell.exec()`:

```sh
tar -cf /work/archive.tar /work/notes.txt
```

Archive paths and writes remain subject to the selected filesystem. Configure archive limits and review extraction behavior in the command guides.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [tar](../../../../safe-bash-command-tar/README.md)
- [zip](../../../../safe-bash-command-zip/README.md)
- [unzip](../../../../safe-bash-command-unzip/README.md)
