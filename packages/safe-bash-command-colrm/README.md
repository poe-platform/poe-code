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

Columns start at one and include both endpoints. Decimal operands accept an optional `+` and values through `18446744073709551615`; operands after the first two are ignored. An omitted or zero end removes the remainder; no operands or a zero start passes bytes through unchanged. Tabs use eight-column stops and wide characters occupy two columns. Filtering stops at malformed UTF-8 with a nonzero status, preserving output from preceding valid characters; pass-through preserves arbitrary bytes.

With `POSIXLY_CORRECT` set (even to an empty value), option scanning stops at the first operand. Thus `colrm 2 3 --help` filters its input and ignores the third operand. Without it, options are recognized after operands too. Help and version options before the first operand exit immediately in either mode.

Display widths use the shared, fixed gnulib Unicode 17 table from GNU coreutils 9.10, independent of `LC_ALL`, `LC_CTYPE`, and `LANG`. This portable profile does not emulate the host libc’s locale-dependent `wcwidth`: for example, U+00AD SOFT HYPHEN has zero width here, so `colrm 2 2` turns `a\u00adz\n` into `a\u00ad\n`, while a libc that assigns it one column produces `az\n`.

Input, output, argument, chunk, and work quotas default to unlimited; supply finite `limits` for bounded workloads. Output buffers remain bounded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
