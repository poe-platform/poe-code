# strings

Find readable text embedded in binary files. Pull out printable runs to inspect unknown payloads, compiled data, or mixed binary and text records.

```mermaid
flowchart LR
    Input["Binary files or stdin"] --> Command["strings"]
    Command --> Output["Printable text runs"]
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
