# xan

Answer a question about a CSV without starting a separate analysis program. `xan` selects columns, filters rows, joins tables, and computes summaries, so an agent can turn a raw export into the few records or totals that matter.

Use JSON output when the next tool needs structured results, or keep the work in CSV for another table-processing step.

```mermaid
flowchart LR
    Need["CSV export and a question about it"] --> Action["xan: select, join, or summarize"]
    Action --> Result["Relevant rows or totals for the next decision"]
```

| Task                | Command                                                             |
| ------------------- | ------------------------------------------------------------------- |
| Select columns      | `xan select name,score data.csv`                                    |
| Filter rows         | `xan filter 'score >= 80' data.csv`                                 |
| Group and summarize | `xan groupby category 'sum(score) as total, count() as n' data.csv` |
| Export JSON Lines   | `xan to jsonl data.csv -o data.jsonl`                               |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xanCommands } from "@poe-platform/safe-bash/commands/xan";

shell.use(xanCommands());
const result = await shell.exec("xan select name,score data.csv");
console.log(result.stdout);
```

## Behavior and limits

Expressions support the documented column, arithmetic and comparison profile. Conversion requires valid UTF-8. Command limits bound data and expression processing; the agent command collection already includes xan.

Also available: row counts and slices, numeric sorting, frequency tables, deduplication, joins, transpose, aggregation, row/column concatenation, and split output. The expression language is a supported subset rather than arbitrary JavaScript; nesting is limited to 128.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
