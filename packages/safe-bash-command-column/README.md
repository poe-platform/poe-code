# column

Turn whitespace-separated records into readable columns. Format small reports and command output for people without changing the source data.

```mermaid
flowchart LR
    Input["Text records"] --> Command["column"]
    Command --> Output["Aligned columns"]
```

| Task               | Use                       |
| ------------------ | ------------------------- |
| Align a table      | `column -t /rows.txt`     |
| Choose a separator | `column -t -s, /rows.csv` |
| Read a pipeline    | `column -t`               |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { columnCommands } from "@poe-platform/safe-bash/commands/column";

shell.use(columnCommands());
const result = await shell.exec("column -t", {
  stdin: "name count\napples 10\npears 20\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Table mode measures displayed width, preserving UTF-8 format characters such as emoji joiners without counting them as columns. Invalid UTF-8 appears as `\xHH` escapes. Input, output, and formatting-work limits are configurable through the exported command options.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
