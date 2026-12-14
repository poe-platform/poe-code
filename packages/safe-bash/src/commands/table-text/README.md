# Text tables

Reconcile line-based exports directly in a shell workflow. Compare sorted lists to find differences, join records by a shared key, or place rows side by side without first importing the data into a spreadsheet or database.

```mermaid
flowchart LR
    Input["Line-based exports"] --> Work["Compare lists, join keys, or combine rows"]
    Work --> Output["Reconciled data for a report or next step"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { tableTextCommands } from "@poe-platform/safe-bash/commands/table-text";

shell.use(tableTextCommands());
```

Then run a command through `shell.exec()`:

```sh
paste /work/names.txt /work/scores.txt
```

comm and join have ordering requirements. Use the command-specific guides for delimiters, keys, and ordering checks.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [paste](../../../../safe-bash-command-paste/README.md)
- [comm](../../../../safe-bash-command-comm/README.md)
- [join](../../../../safe-bash-command-join/README.md)
