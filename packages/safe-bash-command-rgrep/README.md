# rgrep

Search a virtual directory tree with grep syntax. Use recursive, case-insensitive, or filename-filtered searches to find relevant text across a workspace.

```mermaid
flowchart LR
    Input["Pattern and directory tree"] --> Command["rgrep"]
    Command --> Output["Matching lines"]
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
