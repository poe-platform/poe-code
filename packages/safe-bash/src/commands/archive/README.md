# Archive commands

Create, inspect, and extract TAR and ZIP archives using virtual files.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Archive commands"]
    Work --> Output["Streams or virtual files"]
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
