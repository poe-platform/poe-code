# paste

Put separately generated columns back into one table. When one step emits names and another emits corresponding values, `paste` combines their lines so you can inspect or export the pairs without writing a row-by-row script.

Use it for positionally aligned records, or join a list into one delimited line with `-s`. It pairs rows by their position; it does not look up matching keys.

```mermaid
flowchart LR
    Need["Names and values in matching row order"] --> Action["paste: combine corresponding lines"]
    Action --> Result["One table ready for review"]
```

| Task                | Use                                |
| ------------------- | ---------------------------------- |
| Combine two columns | `paste /names.txt /values.txt`     |
| Choose a delimiter  | `paste -d, /names.txt /values.txt` |
| Join lines serially | `paste -s -d, /names.txt`          |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { pasteCommands } from "@poe-platform/safe-bash/commands/paste";

shell.use(pasteCommands());
const result = await shell.exec("paste -s -d,", {
  stdin: "Alice\nBob\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default mode combines corresponding records; `-s` joins each input's records serially. Delimiters cycle through bytes, including the individual bytes of UTF-8 characters, matching GNU coreutils 9.5 in every locale. `-z` uses NUL records. Missing final newlines and empty serial inputs follow the supported command profile.

With `POSIXLY_CORRECT`, options must precede operands. Filename bytes are preserved for backends that support non-UTF-8 names; they never alias a Unicode replacement-character filename. Read failures identify the failing operand with GNU-style diagnostics, preserve already admitted output and return status 1. Byte and record limits are available through the table-text options.

Diagnostics use English text; `LC_MESSAGES` and `LANGUAGE` do not load host GNU translation catalogs. Locale names and encodings are recognized through the runtime's ICU and `TextDecoder` support, not the host's installed `setlocale` database. `LC_ALL` overrides category settings, which override `LANG`; an unsupported category falls back to C diagnostics. Printable delimiter bytes retain their original encoding, including Latin-1 and EUC-JP; invalid or nonprintable bytes are escaped.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.

Input records and output buffers share the owning invocation’s memory budget. Consumed byte records release their reservations during streaming, including on failure or cancellation.
