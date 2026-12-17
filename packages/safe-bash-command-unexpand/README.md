# unexpand

Normalize space-aligned text to the tab stops a downstream consumer expects. `unexpand` converts eligible space runs into tabs, avoiding a manual rewrite of indentation or column spacing.

Choose the stops and whether conversion should extend beyond leading whitespace to match the text format you are preparing.

```mermaid
flowchart LR
    Need["Space-aligned text needing tab formatting"] --> Action["unexpand: apply chosen tab stops"]
    Action --> Result["Tab-aligned text for the next consumer"]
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

Tab-stop settings determine which spaces can be replaced without changing visual alignment. Input and output remain within virtual files or shell streams. When `POSIXLY_CORRECT` is set (even to an empty value), options must precede the first file operand; later arguments are filenames.

Blank classification is byte based: only ASCII space and tab are converted or accepted as blank separators in tab-stop lists. Locale variables do not change this classification. Non-ASCII input bytes are preserved, not interpreted as Unicode whitespace or display widths. Host locale databases and additional single-byte blanks from legacy locale encodings are outside this command's scope.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
