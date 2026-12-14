# zip

Package virtual files into ZIP archives for storage or delivery. Create archives while retaining supported timestamps and Unix metadata.

```mermaid
flowchart LR
    Input["Virtual files"] --> Command["zip"]
    Command --> Output["ZIP archive"]
```

| Task                     | Command                       |
| ------------------------ | ----------------------------- |
| Create an archive        | `zip bundle.zip notes.txt`    |
| Include a directory tree | `zip -r bundle.zip docs`      |
| Omit extra metadata      | `zip -X bundle.zip notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zipCommands } from "@poe-platform/safe-bash/commands/zip";

shell.use(zipCommands());
const result = await shell.exec("zip bundle.zip notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Inputs use retained identity-checked reads and output uses atomic publication. Large jobs need backing storage with anonymous scratch and publication capabilities. A memory filesystem stores its archive contents in RAM; `-X` omits timestamp and ownership extra fields. DOS timestamps use the command environment’s `TZ`, defaulting to UTC.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
