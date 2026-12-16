# fold

Fit long lines into a narrow text display while keeping each original line separate. `fold` is useful for wrapping record-oriented output or long values where joining adjacent lines into paragraphs would change the presentation.

Choose display-column or byte counting, and prefer spaces when the wrapped content should remain easy to read.

```mermaid
flowchart LR
    Input["Long records that exceed the display width"] --> Action["Wrap each original line independently"]
    Action --> Result["Output that fits the available width"]
```

| Task                   | Use                        |
| ---------------------- | -------------------------- |
| Wrap at 60 columns     | `fold -w 60 /input.txt`    |
| Prefer word boundaries | `fold -s -w 60 /input.txt` |
| Count bytes            | `fold -b -w 60 /input.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { foldCommands } from "@poe-platform/safe-bash/commands/fold";

shell.use(foldCommands());
const result = await shell.exec("fold -w 8", {
  stdin: "abcdefghijkl\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default width counts display columns; `-b` counts bytes and `-s` prefers breakable spaces. Nonbreaking blanks remain unbroken in the supported GNU coreutils 9.10 profile. Input/output and work limits are configurable.

Locale selection uses the first nonempty `LC_ALL`, `LC_CTYPE`, or `LANG` value, defaulting to `C.UTF-8`. `C` and `POSIX` count individual bytes; UTF-8 locales use Unicode 17 display widths. Other encodings fail before reading input. Option errors include GNU try-help guidance, and invalid widths use GNU wording and locale-sensitive quoting. Help and diagnostics use English; host translation catalogs are not loaded. The standalone command and SDK can override the environment with an explicit `locale` profile (`C` or `UTF-8/Unicode-17.0.0`).

Original implementation: MIT. Unicode 17 tables: LGPL-2.1-or-later, Copyright 2000–2025 Free Software Foundation, Inc.; see LICENSE, COPYING.LESSER, COPYING, and the bundled modified table source.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
