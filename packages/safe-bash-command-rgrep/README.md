# rgrep

Find a setting or message across a directory without naming every file. `rgrep` applies grep-style searches recursively, so a script can investigate a whole virtual workspace with one search expression.

Use case and filename filters to focus the result before inspecting the matching files.

```mermaid
flowchart LR
    Need["Setting or message to locate"] --> Action["rgrep: search the directory tree"]
    Action --> Result["Matching files and lines"]
```

| Task                    | Command                           |
| ----------------------- | --------------------------------- |
| Search recursively      | `rgrep -n -i warning logs`        |
| Search TypeScript files | `rgrep --include='*.ts' TODO src` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { rgrepCommands } from "@poe-platform/safe-bash/commands/rgrep";

shell.use(rgrepCommands());
const result = await shell.exec("rgrep -n -i warning logs");
console.log(result.stdout);
```

## Behavior and limits

`rgrep` uses the same handler as `grep -r` and is included in the default agent commands. A `-` operand selects stdin.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
