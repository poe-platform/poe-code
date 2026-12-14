# awk

Extract fields, summarize records, and write small text-processing programs inside the virtual shell. Use awk for reports and transformations that need more than a line filter.

```mermaid
flowchart LR
    Input["Text records and program"] --> Command["awk"]
    Command --> Output["Selected or computed records"]
```

| Task              | Use                                              |
| ----------------- | ------------------------------------------------ |
| Select a field    | `awk '{print $1}' /input.txt`                    |
| Set a separator   | `awk -F, '{print $2}' /input.csv`                |
| Calculate a total | `awk '{sum += $1} END {print sum}' /numbers.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { awkCommands } from "@poe-platform/safe-bash/commands/awk";

shell.use(awkCommands());
const result = await shell.exec("awk '{sum += $1} END {print sum}'", {
  stdin: "10 apples\n20 pears\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Set startup variables with `-v NAME=value`; `-F` selects a field separator. Multi-character `RS` and `FPAT` use extended regular expressions; `FIELDWIDTHS` selects fixed-width byte fields. UTF-8 regex matching counts characters, while string indexes remain byte-oriented.

`system()` and command pipes invoke registered virtual commands, with stream flushing and cancellation. They do not launch a host shell. Omitted quotas are unbounded; configure the exported text-program options for input, retained data, output, regex, and work limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
