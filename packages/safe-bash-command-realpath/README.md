# realpath

Give later steps one unambiguous path to a file. `realpath` resolves dot segments and symbolic links into a canonical absolute form, helping a script avoid treating different path spellings as different locations.

Use it when paths arrive from several working directories or when an output needs to record where a file lives in the virtual filesystem.

```mermaid
flowchart LR
    Need["Different spellings of a file path"] --> Action["realpath: resolve the virtual location"]
    Action --> Result["Canonical path for later steps"]
```

| Task                       | Command                                            |
| -------------------------- | -------------------------------------------------- |
| Resolve an existing file   | `realpath report.txt`                              |
| Resolve missing components | `realpath -m draft/new.txt`                        |
| Show a relative path       | `realpath --relative-to=/work /work/docs/guide.md` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { realpathCommands } from "@poe-platform/safe-bash/commands/realpath";

shell.use(realpathCommands());
const result = await shell.exec("realpath report.txt");
console.log(result.stdout);
```

## Behavior and limits

Filesystem resolution uses the shell’s working directory and filesystem. Filename and symlink-target bytes are preserved, including non-UTF-8 names, relative output, and NUL-terminated output (`-z`). Choose `-e` when every component must exist or `-m` when missing components are acceptable. Existing-path canonicalization follows long acyclic symlink chains and rejects symlink cycles. Usage and path errors return status 1 with GNU-style diagnostics. `-q` suppresses operand errors; invalid relative directories and usage errors still report diagnostics.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
