# Stream inspection

Inspect text and binary streams with line reversal, tab expansion, wrapping, and printable-string extraction.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Stream inspection"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { streamInspectionCommands } from "@poe-platform/safe-bash/commands/stream-inspection";

shell.use(streamInspectionCommands());
```

Then run a command through `shell.exec()`:

```sh
strings /work/data.bin
```

Binary input stays byte-oriented until a command's text operation requires decoding. Command-specific limits apply independently.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [tac](../../../../safe-bash-command-tac/README.md)
- [expand](../../../../safe-bash-command-expand/README.md)
- [fold](../../../../safe-bash-command-fold/README.md)
- [strings](../../../../safe-bash-command-strings/README.md)
