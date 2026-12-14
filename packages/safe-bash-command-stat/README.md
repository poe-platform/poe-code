# stat

Inspect virtual file metadata in readable or script-friendly form. Report sizes, timestamps, permissions, identities, and available filesystem information.

```mermaid
flowchart LR
    Input["Files or filesystem paths"] --> Command["stat"]
    Command --> Output["Metadata report"]
```

| Task                | Command                      |
| ------------------- | ---------------------------- |
| Inspect a file      | `stat report.txt`            |
| Print size and name | `stat -c '%s %n' report.txt` |
| Use BSD formatting  | `stat -f "%z %N" report.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { statCommands } from "@poe-platform/safe-bash/commands/stat";

shell.use(statCommands());
const result = await shell.exec("stat report.txt");
console.log(result.stdout);
```

## Behavior and limits

Metadata availability follows the filesystem provider. A `-f` format containing `%` followed by a path selects BSD formatting; other `-f` usage retains GNU filesystem behavior.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
