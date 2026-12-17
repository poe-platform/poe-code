# trash

Clear unwanted files while keeping a way to recover them. `trash` moves entries into the filesystem provider’s trash and exposes listing and restoration, which is useful when an agent is tidying a workspace and the user may need an item back.

Recovery depends on the provider’s trash support and the saved entries it retains. A failed `trash-put` operand reports an error and processing continues with the remaining files; the command exits unsuccessfully if any unsuppressed failure occurs. Use `trash-put -f` to ignore missing files, `-v` to report successful operations, and `--` before filenames beginning with a dash. Both `trash-put` and `trash-list` support `--help` and `--version` without accessing the trash.

```mermaid
flowchart LR
    Need["Files selected during workspace cleanup"] --> Action["trash: move to provider recovery storage"]
    Action --> Result["A cleaner workspace with restoreable entries"]
```

| Task                  | Command               |
| --------------------- | --------------------- |
| Move a file to trash  | `trash-put draft.txt` |
| List saved items      | `trash-list`          |
| Restore a listed item | `trash-restore ITEM`  |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { trashCommands } from "@poe-platform/safe-bash/commands/trash";

shell.use(trashCommands());
const result = await shell.exec("trash-put draft.txt");
console.log(result.stdout);
```

## Behavior and limits

Replace `ITEM` with an ID from `trash-list`. The filesystem must implement trash operations or the host must provide a backend. Unsupported providers fail without deleting data. `--trash-dir=DIR` passes an absolute directory to the supplied backend as the optional third argument to `put(path, context, trashDirectory)` or second argument to `list(context, trashDirectory)`. The backend must honor that directory or reject it. Repeat the option with `trash-list` to list multiple directories; `trash-put` uses the last directory. The default filesystem capability cannot select a trash directory and rejects this option before any operation. Ordinary `rm` is unchanged; this package does not install a purge or retention policy.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
