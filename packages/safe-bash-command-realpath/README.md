# realpath

Resolve virtual paths to their canonical absolute form. Normalize dot segments and symbolic links for scripts that need stable file locations.

```mermaid
flowchart LR
    Input["Relative or symbolic path"] --> Command["realpath"]
    Command --> Output["Canonical absolute path"]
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

Filesystem resolution uses the shell’s working directory and filesystem. Choose `-e` when every component must exist or `-m` when missing components are acceptable.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
