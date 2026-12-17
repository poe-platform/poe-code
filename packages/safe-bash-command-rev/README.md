# rev

Make the end of each line accessible to tools that work from the start. `rev` reverses characters within each record, which is useful when a text pipeline needs to select or rearrange suffixes without writing a custom parser.

Reverse the transformed records again when you need normal reading order. The command leaves the order of the lines themselves unchanged.

```mermaid
flowchart LR
    Need["Records with useful suffixes"] --> Action["rev: bring suffixes to the front"]
    Action --> Result["Reversed records for the next text operation"]
```

| Task           | Command         |
| -------------- | --------------- |
| Reverse a file | `rev notes.txt` |
| Reverse stdin  | `rev`           |
| Show help or implementation information | `rev --help`, `rev --version` |
| Reverse NUL-delimited records | `rev -0 paths.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { revCommands } from "@poe-platform/safe-bash/commands/rev";

shell.use(revCommands());
const result = await shell.exec("rev notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Records are newline-delimited by default. Use `-0` or `--zero` for NUL-delimited records, including filenames containing newlines. Existing terminators and an unterminated final record are preserved.

Information options also accept `-h` and `-V`. Options may follow file operands; use `--` before filenames beginning with a dash. `POSIXLY_CORRECT` stops option parsing at the first operand.

Locale precedence is `LC_ALL`, `LC_CTYPE`, then `LANG`; unset or empty values default to C. C and POSIX accept ASCII; UTF-8 locales reverse Unicode characters. Explicit locale codesets also support the portable `TextDecoder` legacy encodings, including ISO-8859-1/2/15, Windows-1252, Shift JIS and EUC-JP. Stateful ISO-2022-JP and UTF-16 locales are unsupported. Invalid input stops the command with status 1, preserving completed lines without emitting the invalid line.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
