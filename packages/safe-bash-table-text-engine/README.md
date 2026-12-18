# Combine line-oriented tables

Combine line-based exports without loading them into a spreadsheet. Safe Bash's table commands use this engine to compare sorted rows, join fields, and combine files in a shell workflow.

Command implementations reuse record reading, byte-wise comparison, buffering, and work accounting. That shared machinery lets each command focus on how records should be combined.

```mermaid
flowchart LR
    A["Delimited records"]
    B["Compare, group, and combine"]
    C["Result rows"]
    A --> B --> C
```

| Task                        | Command |
| --------------------------- | ------- |
| Join rows by a common field | `join`  |
| Compare sorted files        | `comm`  |
| Place columns side by side  | `paste` |

## Use it

Use the corresponding command plugin in Safe Bash:

```sh
join names.txt totals.txt
comm -12 first.txt second.txt
paste names.txt totals.txt
```

For CSV quoting and dialect handling, use the separate [CSV engine](../safe-bash-csv-engine/README.md).

## Behavior and limits

Table budgets cover input and output bytes, record and group sizes, fields, files, arguments, and work steps. Defaults are unlimited; set finite limits through command options when needed. Sorted-input requirements follow each command’s rules. Working byte buffers also reserve against the owning invocation’s shared memory budget before allocation. Returned records retain their backing storage until the consumer calls `budget.releaseBytes(record)` or the command completes; use `budget.retainBytes(field)` when a field must outlive its record. Direct `Budget` users call `dispose()` after their last output and input cleanup.

See [join](../safe-bash-command-join/README.md), [comm](../safe-bash-command-comm/README.md), and [paste](../safe-bash-command-paste/README.md).
