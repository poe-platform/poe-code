# tsort

Turn “this must happen before that” relationships into a usable order. `tsort` reads dependency pairs and produces a topological sequence, saving a build or task script from maintaining that ordering manually.

Use it to arrange steps from declared dependencies and expose cycles that prevent a valid ordering.

```mermaid
flowchart LR
    Need["Declared prerequisite pairs"] --> Action["tsort: order dependencies"]
    Action --> Result["A valid sequence or a cycle to resolve"]
```

| Task                    | Command                  |
| ----------------------- | ------------------------ |
| Order pairs from a file | `tsort dependencies.txt` |
| Read pairs from stdin   | `tsort`                  |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tsortCommands } from "@poe-platform/safe-bash/commands/tsort";

shell.use(tsortCommands());
const result = await shell.exec("tsort dependencies.txt");
console.log(result.stdout);
```

## Behavior and limits

Input is a whitespace-separated sequence of pairs. Cycles are reported as errors; a graph can have multiple valid orders. Configure the command’s graph and output limits for large inputs.

File operands preserve Unix filename bytes, including non-UTF-8 names, when the filesystem provider supports them.

Diagnostic quoting follows `LC_ALL`, then `LC_CTYPE`, then `LANG`. UTF-8 and ISO-8859-1 (also `ISO8859-1` or `latin1`) retain printable bytes; C/POSIX and unsupported character encodings escape non-ASCII bytes. Messages stay in English: `LC_MESSAGES` and `LANGUAGE` do not load host GNU translation catalogs. File paths remain UTF-8, and graph ordering always uses the original bytes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
