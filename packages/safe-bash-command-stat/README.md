# stat

Find out what changed about a file without opening its contents. `stat` reports sizes, timestamps, permissions, and identities, helping scripts diagnose unexpected output or collect a metadata inventory.

Use a readable summary for investigation or a chosen output format when another command needs the values.

```mermaid
flowchart LR
    Need["File needing a metadata check"] --> Action["stat: inspect the virtual filesystem entry"]
    Action --> Result["Size, identity, and timestamps to compare"]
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
