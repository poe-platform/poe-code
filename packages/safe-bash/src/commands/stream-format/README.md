# Stream formatting

Generate sequences, number lines, reverse line contents, and convert spaces to tabs.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Stream formatting"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { streamFormatCommands } from "@poe-platform/safe-bash/commands/stream-format";

shell.use(streamFormatCommands());
```

Then run a command through `shell.exec()`:

```sh
seq 1 5 | nl
```

Set the family's input, output, and work limits when processing untrusted or large streams. These commands format bytes and text; they do not acquire files outside the supplied filesystem.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [seq](../../../../safe-bash-command-seq/README.md)
- [nl](../../../../safe-bash-command-nl/README.md)
- [rev](../../../../safe-bash-command-rev/README.md)
- [unexpand](../../../../safe-bash-command-unexpand/README.md)
