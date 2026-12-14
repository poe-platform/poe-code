# more

Read virtual files and piped text with a compact pager-style command. Select a starting line or pattern and produce noninteractive text output for a shell pipeline.

```mermaid
flowchart LR
    Input["Files or piped bytes"] --> Command["more"]
    Command --> Output["Selected text"]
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

Output is noninteractive. `-N` adds line numbers, `-s` squeezes blanks, and `+N` starts at line N. Unformatted output preserves binary bytes. Input buffering is unlimited by default; set `limits.maxInputBytes` to bound it.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
