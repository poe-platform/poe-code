# trash

Remove files with an explicit recovery path. Move entries into the provider’s trash, list saved items, and restore them when needed.

```mermaid
flowchart LR
    Input["Virtual file"] --> Command["trash"]
    Command --> Output["Recoverable trash item"]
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

Replace `ITEM` with an ID from `trash-list`. The filesystem must implement trash operations or the host must provide a backend. Unsupported providers fail without deleting data. Ordinary `rm` is unchanged; this package does not install a purge or retention policy.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
