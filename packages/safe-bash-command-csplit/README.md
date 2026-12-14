# csplit

Split one document into several files at line numbers or regular-expression boundaries. Use it to break logs, reports, or generated text into named sections.

```mermaid
flowchart LR
    Input["Text and split boundaries"] --> Command["csplit"]
    Command --> Output["Numbered output files"]
```

| Task                 | Use                                    |
| -------------------- | -------------------------------------- |
| Split before line 2  | `csplit -f /part /input.txt 2`         |
| Split at headings    | `csplit /input.txt '/^Chapter/' '{*}'` |
| Suppress byte counts | `csplit -s /input.txt 2`               |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csplitCommands } from "@poe-platform/safe-bash/commands/csplit";

shell.use(csplitCommands());
const result = await shell.exec("csplit -f part - 2", {
  stdin: "first\nsecond\nthird\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`/REGEXP/[OFFSET]` splits at a match; `%REGEXP%[OFFSET]` discards a section. `{N}` and `{*}` repeat boundaries. `-f`, `-n`, and `-b` choose output names; `-k` keeps created files after failure. Otherwise owned outputs are cleaned up.

The filesystem must support guarded creation and owned cleanup. File, byte, line, pattern, path, work, and regex budgets are independent and unlimited when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
