# join

Enrich one text export with fields from another when both share an identifier. `join` combines sorted records on a selected key, which is useful for attaching names to IDs or merging related reports without loading a database.

Choose how unmatched rows should appear so the result can also reveal entries missing from either input.

```mermaid
flowchart LR
    Input["Two sorted exports sharing a key"] --> Action["Match keys and combine selected fields"]
    Action --> Result["An enriched report or unmatched-entry list"]
```

| Task                     | Use                                   |
| ------------------------ | ------------------------------------- |
| Join on the first field  | `join /left.txt /right.txt`           |
| Choose key columns       | `join -1 2 -2 1 /left.txt /right.txt` |
| Keep unmatched left rows | `join -a 1 /left.txt /right.txt`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { joinCommands } from "@poe-platform/safe-bash/commands/join";

shell.use(joinCommands());
const result = await shell.exec("join /left.txt /right.txt");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Both inputs must be sorted on their join fields with compatible collation. `-1`, `-2`, or `-j` select fields; `-t` selects an explicit delimiter. `-a` retains unmatched rows and `-v` emits only unmatched rows. One input may be `-` for stdin, but not both.

Use `--check-order` or `--nocheck-order` to select order validation. Byte, record, and output limits are configurable; locale-dependent ordering is part of the supported virtual profile.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
