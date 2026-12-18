# expand

Keep indented text aligned when it moves between tools with different tab widths. `expand` replaces tabs at chosen stops, so a report excerpt or fixed-width input can be displayed with the spacing you intended.

Use leading-tab expansion when indentation should change but tabs inside the content should remain.

```mermaid
flowchart LR
    Input["Text whose alignment depends on tab width"] --> Action["Expand tabs at the chosen stops"]
    Action --> Result["Spacing that survives the next display step"]
```

| Task                     | Use                      |
| ------------------------ | ------------------------ |
| Use eight-column stops   | `expand /input.txt`      |
| Use four-column stops    | `expand -t 4 /input.txt` |
| Expand leading tabs only | `expand -i /input.txt`   |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { expandCommands } from "@poe-platform/safe-bash/commands/expand";

shell.use(expandCommands());
const result = await shell.exec("expand -t 4", {
  stdin: "a\tb\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Use `-t` for a regular tab width or a comma- or blank-separated tab-stop list. A final `/N` repeats stops every N columns from the first column; `+N` repeats from the last explicit stop. Without either suffix, tabs beyond a list of two or more stops become one space each. `-i` and `--initial` expand tabs while the line contains only blanks, including Unicode blanks in UTF-8 locales. Nonbreaking spaces and other nonblanks stop initial-only expansion until the next newline; the C and POSIX locales recognize only ASCII space and tab as blanks. Legacy widths such as `-4` and unambiguous long-option prefixes such as `--he` and `--ver` are supported. Help and version exit at their position in the options; an earlier malformed tab specification still fails. UTF-8 locales count display columns (including combining and wide characters); `C` and `POSIX` count bytes. NUL occupies no columns. Locale selection uses the first nonempty `LC_ALL`, `LC_CTYPE`, or `LANG`, defaulting to `C.UTF-8`; other encodings are unsupported. Original non-tab bytes, including malformed UTF-8 and BOMs, are preserved. The command handles virtual file operands and stdin; stream-inspection options provide configurable byte and work limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
