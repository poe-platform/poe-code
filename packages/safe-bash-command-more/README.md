# more

Reuse pager-style reading commands in a workflow that has no interactive terminal. `more` can start at a chosen line and add numbering, letting a script send the relevant remainder of a file to an agent or another command.

It returns text directly, so the workflow does not stop waiting for page-navigation input.

```mermaid
flowchart LR
    Input["A file to inspect from a chosen position"] --> Action["Select the starting line and text formatting"]
    Action --> Result["Noninteractive output for the workflow"]
```

| Task            | Use                   |
| --------------- | --------------------- |
| Read a file     | `more /input.txt`     |
| Start at a line | `more +10 /input.txt` |
| Number lines    | `more -N /input.txt`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { moreCommands } from "@poe-platform/safe-bash/commands/more";

shell.use(moreCommands());
const result = await shell.exec("more +2", {
  stdin: "first\nsecond\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Output is noninteractive. `-N` adds line numbers, `-s` squeezes blanks, and `+N` starts at line N in each file. `+/PATTERN` starts at the matching line in each file using a basic regular expression: unescaped `+` and parentheses match literally. A missing pattern reports `Pattern not found`, retains the file output, and returns status 1. Every explicit file prints a filename banner, including a single file; stdin-only input has no banner. With multiple files, numbering and blank-line squeezing restart for each file. Unformatted output preserves binary bytes. Input buffering is unlimited by default; set `limits.maxInputBytes` to bound it.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
