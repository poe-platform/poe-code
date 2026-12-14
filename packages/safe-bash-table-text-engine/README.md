# Combine line-oriented tables

Compare sorted rows, join fields, and combine text files through Safe Bash’s table commands. The engine shares byte-wise comparisons, record readers, output buffering, and work accounting.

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

Table budgets cover input and output bytes, record and group sizes, fields, files, arguments, and work steps. Defaults are unlimited; set finite limits through command options when needed. Sorted-input requirements follow each command’s rules.

See [join](../safe-bash-command-join/README.md), [comm](../safe-bash-command-comm/README.md), and [paste](../safe-bash-command-paste/README.md).
