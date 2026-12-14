# od

Interpret binary data in the form needed to investigate it. `od` can display bytes as characters, integers, or floating-point values, so a script can inspect a known record layout without building a parser just to view a sample.

Choose the offset and byte count to keep the diagnostic output focused on the field in question.

```mermaid
flowchart LR
    Input["A binary record with fields to investigate"] --> Action["Select a range and numeric or character format"]
    Action --> Result["A readable view of the stored values"]
```

| Task                    | Use                        |
| ----------------------- | -------------------------- |
| Show byte values in hex | `od -An -tx1 /input.bin`   |
| Show characters         | `od -c /input.bin`         |
| Limit inspected bytes   | `od -N 32 -tx1 /input.bin` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { odCommands } from "@poe-platform/safe-bash/commands/od";

shell.use(odCommands());
const result = await shell.exec("od -An -tx1", {
  stdin: "hello"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-t` selects one or more types; `-a` and `-c` select named characters and C escapes. `-S` requires a string-length value; `--strings` defaults to three. Optional widths must be attached (`-w16` or `--width=16`).

Traditional offsets have different octal/decimal rules from modern `-j`. `limits.maxInputBytes` accepts nonnegative safe integers or `Infinity`; filesystems without streaming reads use the buffered read path.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
