# nl

Give readers a precise way to refer to lines in an excerpt. `nl` adds configurable numbering to text, useful when an agent quotes source, a reviewer discusses a report, or a later instruction must point to a particular line.

Choose whether blank lines count and set the starting number to match the context in which the excerpt will be used.

```mermaid
flowchart LR
    Input["Text to quote or discuss in a review"] --> Action["Add the chosen line-numbering scheme"]
    Action --> Result["An excerpt with precise line references"]
```

| Task                  | Use                   |
| --------------------- | --------------------- |
| Number every line     | `nl -ba /input.txt`   |
| Number nonempty lines | `nl /input.txt`       |
| Choose a start number | `nl -v 10 /input.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { nlCommands } from "@poe-platform/safe-bash/commands/nl";

shell.use(nlCommands());
const result = await shell.exec("nl -ba", {
  stdin: "first\n\nthird\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-b a`, `-b t`, and `-b n` number all, nonempty, or no body lines; `-b pPATTERN` selects a basic regular expression. Header/footer sections have separate styles. Pattern selection honors `LC_ALL`, `LC_CTYPE`, then `LANG`: `C` and `POSIX` match bytes; UTF-8 locales (the default) match characters and Unicode character classes. Width, separator, format, start, and increment are configurable. When `POSIXLY_CORRECT` is set (including an empty value), options must precede the first filename or `-`; later arguments are filenames. Numbering preserves the input content while stream-format limits bound accepted work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
