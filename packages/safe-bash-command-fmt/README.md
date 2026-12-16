# fmt

Make paragraphs readable again after text has been copied from awkwardly wrapped output. `fmt` joins and reflows prose to a chosen width, so a generated note or report can fit its destination without manual line editing.

Paragraph boundaries and indentation options give the script control over which parts of the text belong together.

```mermaid
flowchart LR
    Input["Prose with awkward or inconsistent wrapping"] --> Action["Reflow each paragraph to the chosen width"]
    Action --> Result["Readable notes or report text"]
```

| Task                  | Use                       |
| --------------------- | ------------------------- |
| Wrap at 60 columns    | `fmt -w 60 /input.txt`    |
| Read from a pipeline  | `fmt -w 60`               |
| Split long lines only | `fmt -s -w 60 /input.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fmtCommands } from "@poe-platform/safe-bash/commands/fmt";

shell.use(fmtCommands());
const result = await shell.exec("fmt -w 20", {
  stdin: "A short paragraph that will wrap into several lines.\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The formatter joins and wraps paragraphs rather than simply splitting every input line. Width and prefix options control the resulting layout. `-s` avoids joining short lines. Use [fold](../safe-bash-command-fold/README.md) when every original line should be wrapped independently. Configure byte, paragraph, and work budgets through the exported options.

Formatting is byte-based and does not depend on installed host locales. Filename operands retain their original bytes when the virtual filesystem supports byte names. `LC_ALL`, `LC_CTYPE`, then `LANG` select diagnostic quoting: UTF-8 locale names use Unicode quotes; other names use byte-safe C quoting. Locale modifiers such as `@euro` are accepted.

A downstream consumer such as `head` can close the output pipe without a diagnostic. The shell reports status 141 for `fmt` under `pipefail`; direct SDK callers receive the original `EPIPE` error after input cleanup.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
