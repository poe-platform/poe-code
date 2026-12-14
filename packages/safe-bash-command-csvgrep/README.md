# csvgrep

Keep CSV rows whose selected cells match text, a value list, or a supported regular expression. Match parsed cells rather than searching commas and quotes as plain text.

```mermaid
flowchart LR
    Input["CSV and cell match"] --> Command["csvgrep"]
    Command --> Output["Filtered CSV rows"]
```

| Task                    | Use                                          |
| ----------------------- | -------------------------------------------- |
| Match a city            | `csvgrep -c city -m York /input.csv`         |
| Match any selected cell | `csvgrep -a -c name,city -m York /input.csv` |
| Exclude matching rows   | `csvgrep -i -c city -m York /input.csv`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csvgrepCommands } from "@poe-platform/safe-bash/commands/csvgrep";

shell.use(csvgrepCommands());
const result = await shell.exec("csvgrep -c city -m York", {
  stdin: "name,city\nAlice,York\nBob,Paris\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Choose substring `-m`, exact membership from file `-f`, or the supported Python-regex subset `-r`. Regex takes precedence over file matching, which takes precedence over substring matching. `-a` means any selected cell and `-i` negates the aggregate result.

Input dialect and field-size controls are explicit; there is no automatic delimiter sniffing. Default decoding is UTF-8 with BOM handling. The typed `csvgrep(context, invocation)` API accepts the same selection and dialect options. Empty filtering input emits one newline; names mode requires a header.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
