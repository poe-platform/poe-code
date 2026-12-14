# tac

Read text records from last to first. Reverse log or report order without reversing the characters within each record.

```mermaid
flowchart LR
    Input["Records in input order"] --> Command["tac"]
    Command --> Output["Records in reverse order"]
```

| Task                   | Command                  |
| ---------------------- | ------------------------ |
| Reverse line order     | `tac log.txt`            |
| Use a custom separator | `tac -s ':' records.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tacCommands } from "@poe-platform/safe-bash/commands/tac";

shell.use(tacCommands());
const result = await shell.exec("tac log.txt");
console.log(result.stdout);
```

## Behavior and limits

Literal or regex separators are supported. An empty literal separator means NUL; an empty regex separator is rejected. Locale-sensitive regex ranges have the documented GNU-compatible restrictions.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
