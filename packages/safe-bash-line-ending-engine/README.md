# Convert line endings

Move text between Unix, DOS, and classic Mac newline conventions. Safe Bash’s `dos2unix` and `unix2dos` commands share conversion, encoding detection, binary checks, and staged file writes.

```mermaid
flowchart LR
    A["Text bytes and encoding"]
    B["Newline conversion"]
    C["Converted virtual file or stream"]
    A --> B --> C
```

- DOS/Unix conversion in both directions.
- Classic Mac conversion with `-c mac`.
- BOM and UTF-16 detection.
- Shared file-information and binary-file handling.

## Use it

Create the public command definitions with explicit input limits:

```ts
import {
  createDos2unixCommand,
  createUnix2dosCommand
} from "@poe-platform/safe-bash/commands/line-endings";

const commands = [
  createDos2unixCommand({ limits: { maxInputBytes: 1024 * 1024 } }),
  createUnix2dosCommand({ limits: { maxInputBytes: 1024 * 1024 } })
];
```

Register these definitions in your command registry, or use the corresponding command plugins.

## Behavior and limits

The engine uses the supplied virtual filesystem, byte streams, and cancellation signal. Supported encodings, flags, and replacement behavior follow the public commands. It does not invoke native conversion tools.

See [dos2unix](../safe-bash-command-dos2unix/README.md) and [unix2dos](../safe-bash-command-unix2dos/README.md).
