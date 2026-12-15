# colrm

Remove an unwanted column range from a fixed-width report without editing every row. `colrm` is useful for dropping a printed margin, row-number area, or trailing display field before passing the remaining text to another command.

It counts display columns, including tabs and wide characters, so the selected range corresponds to the report's visible layout.

```mermaid
flowchart LR
    Input["A fixed-width report with unwanted columns"] --> Action["Remove the selected display-column range"]
    Action --> Result["The report fields needed downstream"]
```

| Task                       | Use         |
| -------------------------- | ----------- |
| Remove columns 2 through 4 | `colrm 2 4` |
| Keep only the first column | `colrm 2`   |
| Pass through unchanged     | `colrm`     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { colrmCommands } from "@poe-platform/safe-bash/commands/colrm";

shell.use(colrmCommands());
const result = await shell.exec("colrm 2 4", {
  stdin: "abcdef\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Columns start at one and include both endpoints. Decimal operands accept an optional `+` and values through `18446744073709551615`; operands after the first two are ignored. An omitted or zero end removes the remainder; no operands or a zero start passes bytes through unchanged. Tabs use eight-column stops and wide characters occupy two columns. Filtering requires valid UTF-8; pass-through preserves arbitrary bytes. Input, output, argument, chunk, and work quotas default to unlimited; supply finite `limits` for bounded workloads. Output buffers remain bounded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
