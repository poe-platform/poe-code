# unzip

Inspect and extract ZIP archives into the virtual filesystem. Read archive contents, validate entries, or recover selected files without a host unzip executable.

```mermaid
flowchart LR
    Input["ZIP archive"] --> Command["unzip"]
    Command --> Output["Entry inventory or extracted files"]
```

| Task                     | Command                          |
| ------------------------ | -------------------------------- |
| List entries             | `unzip -l archive.zip`           |
| Extract an archive       | `unzip archive.zip`              |
| Read one entry to stdout | `unzip -p archive.zip notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unzipCommands } from "@poe-platform/safe-bash/commands/unzip";

shell.use(unzipCommands());
const result = await shell.exec("unzip -l archive.zip");
console.log(result.stdout);
```

## Behavior and limits

Extraction uses the supplied filesystem and its publication capabilities. Configure archive, entry and byte limits when accepting untrusted archives; paths and output policies are enforced by the archive engine.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
