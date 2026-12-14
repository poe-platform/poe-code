# unexpand

Replace runs of spaces with tab characters. Normalize aligned text while controlling tab stops and whether conversion applies beyond the start of each line.

```mermaid
flowchart LR
    Input["Space-aligned text"] --> Command["unexpand"]
    Command --> Output["Tab-aligned text"]
```

| Task                        | Command                    |
| --------------------------- | -------------------------- |
| Convert leading spaces      | `unexpand report.txt`      |
| Convert all eligible spaces | `unexpand -a report.txt`   |
| Use four-column tab stops   | `unexpand -t 4 report.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unexpandCommands } from "@poe-platform/safe-bash/commands/unexpand";

shell.use(unexpandCommands());
const result = await shell.exec("unexpand report.txt");
console.log(result.stdout);
```

## Behavior and limits

Tab-stop settings determine which spaces can be replaced without changing visual alignment. Input and output remain within virtual files or shell streams.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
