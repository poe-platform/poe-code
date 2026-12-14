# patch

Apply reviewed text changes to virtual files. Use unified, normal, or context patches to update documents and source files while preserving the untouched bytes.

```mermaid
flowchart LR
    Input["Patch and target files"] --> Command["patch"]
    Command --> Output["Updated files and rejects"]
```

| Task                    | Command                       |
| ----------------------- | ----------------------------- |
| Apply a diff            | `patch -p1 < changes.diff`    |
| Reverse an applied diff | `patch -R -p1 < changes.diff` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { patchCommands } from "@poe-platform/safe-bash/commands/patch";

shell.use(patchCommands());
const result = await shell.exec("patch -p1 < changes.diff");
console.log(result.stdout);
```

## Behavior and limits

Mutation requires a filesystem that supports guarded atomic publication. Memory filesystems support this; native host filesystems reject unsupported conditional publication before changing files. Patch content preserves arbitrary bytes; filename headers require valid UTF-8 without NUL.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
