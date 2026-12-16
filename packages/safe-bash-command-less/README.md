# less

Start reading a virtual file at the part that matters instead of always printing it from the beginning. `less` provides familiar line and pattern selection with optional numbering, useful for examining a log after a known marker or preparing a referenced excerpt.

Output is noninteractive, so the result can go directly into a pipeline or agent response without waiting for terminal keystrokes.

```mermaid
flowchart LR
    Input["A file with a relevant line or pattern"] --> Action["Choose a starting point and display options"]
    Action --> Result["Text ready for pipeline or agent inspection"]
```

| Task             | Use                      |
| ---------------- | ------------------------ |
| Number lines     | `less -N /input.txt`     |
| Start at a line  | `less +10 /input.txt`    |
| Start at a match | `less -p ERROR /log.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { lessCommands } from "@poe-platform/safe-bash/commands/less";

shell.use(lessCommands());
const result = await shell.exec("less -N", {
  stdin: "first\nsecond\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

This is noninteractive text output, not a full terminal UI. Unformatted reads preserve arbitrary bytes and concatenate files without inserting newlines. `-N` or `--LINE-NUMBERS` numbers lines; `-n` or `--line-numbers` disables numbering. `-s` squeezes blanks, and `-p` or `+/PATTERN` searches with the configured regex behavior. Unknown flags, unsupported `+` commands, tag lookup (`-t`), and logfile output (`-o`/`-O`) fail with a diagnostic before reading input. `+LINE`, `+G` (last line), and `+/PATTERN` apply to the first file; `++LINE`, `++G`, and `++/PATTERN` repeat for every file. Numbering and blank squeezing restart per file. A missing pattern keeps the file output, reports `Pattern not found`, and sets status 1. `-p` and `--pattern` require an argument. Display flags such as `-FRX` remain accepted. `maxInputBytes` defaults to `Infinity`; set a finite value to bound buffered input.

Set `LESS='-Ns'` for default numbering and blank-line squeezing; command-line options override these defaults, and `-+N` or `-+s` resets them. String defaults such as `LESS='-pERROR details$ -N'` end at `$`, allowing spaces in a search pattern. Formatted output preserves input bytes. Set `LESSCHARSET=latin1` to search Latin-1 files; otherwise search encoding follows `LESSCHARDEF`, then `LC_ALL`, `LC_CTYPE`, and `LANG`, falling back to UTF-8 when unset. See the [pager engine](../safe-bash-pager-engine/README.md) for supported encodings.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
