# date

Parse, adjust, and format dates in shell scripts. Produce timestamps for reports or convert a known date using the virtual invocation's timezone.

```mermaid
flowchart LR
    Input["Date, epoch or file timestamp"] --> Command["date"]
    Command --> Output["Formatted date"]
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
