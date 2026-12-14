# xan

Explore and transform CSV data with concise shell commands. Select columns, filter rows, join tables, calculate summaries, and export JSON without writing a data-processing script.

```mermaid
flowchart LR
    Input["CSV or JSON data"] --> Command["xan"]
    Command --> Output["Selected, transformed or summarized rows"]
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
