# pathchk

Catch naming problems before a job creates its output files. `pathchk` can check generated names for length, portable characters, empty paths, and leading hyphens, helping you spot a bad naming rule before it spreads through an export.

Use it when filenames come from user input, document titles, or another program. Checks run against the shell’s filesystem and the selected portability rules.

```mermaid
flowchart LR
    Need["Names proposed for an export"] --> Action["pathchk: check path constraints"]
    Action --> Result["Naming problems to fix before writing"]
```

| Task                        | Command                              |
| --------------------------- | ------------------------------------ |
| Check a path                | `pathchk src/index.ts`               |
| Check portable naming rules | `pathchk --portability src/index.ts` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pathchkCommands } from "@poe-platform/safe-bash/commands/pathchk";

shell.use(pathchkCommands());
const result = await shell.exec("pathchk src/index.ts");
console.log(result.stdout);
```

## Behavior and limits

Options must precede filenames; the first filename or `--` ends option parsing. Unique long-option abbreviations such as `--port` are accepted.

`-p` checks the portable filename character set and 14-byte component / 256-byte path limits; `-P` checks empty names and leading hyphens. Default checks use the supplied filesystem’s limits, which may be unlimited; they do not impose host OS length limits. Unless `-p` is selected, filesystem lookup failures such as permission errors or symlink loops produce a diagnostic and exit status 1. Missing paths are valid, and a final symlink is checked without following it. Existing components must be directories before trailing-slash or parent traversal.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
