# strings

Get a first clue about a binary file without writing a decoder. `strings` extracts printable runs, which can reveal embedded labels, messages, or identifiers worth investigating.

Use it to narrow a search in an unknown payload before choosing a format-specific inspection tool.

```mermaid
flowchart LR
    Need["Binary payload needing investigation"] --> Action["strings: extract printable runs"]
    Action --> Result["Labels and messages that offer clues"]
```

| Task                   | Command                 |
| ---------------------- | ----------------------- |
| Inspect a binary       | `strings data.bin`      |
| Require longer strings | `strings -n 8 data.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { stringsCommands } from "@poe-platform/safe-bash/commands/strings";

shell.use(stringsCommands());
const result = await shell.exec("strings data.bin");
console.log(result.stdout);
```

## Behavior and limits

Reads use the shell filesystem and byte streams. Minimum-length filtering selects printable runs; this is text inspection rather than file-format decoding.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
