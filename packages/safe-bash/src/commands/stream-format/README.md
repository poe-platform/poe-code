# Stream formatting

Shape plain-text output for its next use: attach line references for review, generate numbered inputs, reverse line contents, or adjust tab spacing. These small commands compose in pipelines, saving a script from introducing another language for simple formatting work.

```mermaid
flowchart LR
    Input["Text or a requested numeric sequence"] --> Work["Number, generate, reverse, or adjust spacing"]
    Work --> Output["Text shaped for the next pipeline step"]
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
