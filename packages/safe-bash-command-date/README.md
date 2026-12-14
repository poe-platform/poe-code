# date

Give reports and filenames the timestamp format they need, or translate a known date into the timezone used by a workflow. `date` handles parsing, relative adjustments, and formatting in one shell operation instead of scattering date calculations across scripts.

Use an explicit timezone when results will be compared across runs or shared with readers in different locations.

```mermaid
flowchart LR
    Input["A timestamp or human date expression"] --> Action["Interpret the timezone and requested format"]
    Action --> Result["A date ready for a report or comparison"]
```

| Task                     | Use                                |
| ------------------------ | ---------------------------------- |
| Format an epoch          | `date -u -d @1700000000 +%F`       |
| Show an ISO date         | `date -u +%F`                      |
| Inspect a file timestamp | `date --reference=/report.txt +%F` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dateCommands } from "@poe-platform/safe-bash/commands/date";

shell.use(dateCommands());
const result = await shell.exec("date -u -d @1700000000 +%F");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The virtual `TZ` controls local dates; `-u` selects UTC. GNU `-d` accepts supported epochs, calendar dates, and relative expressions. BSD `-v` adjustments are applied in order and clamp month/year changes to the last valid day. Existing file operands take priority over the numeric `-r` epoch fallback; `--reference` is always file-only. This command formats and interprets dates without changing a host clock.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
