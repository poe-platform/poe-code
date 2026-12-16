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

`-t` selects one or more types. Integer types (`d`, `o`, `u`, `x`) accept sizes `1`, `2`, `4`, `8` or aliases `C`, `S`, `I`, `L`, respectively; floating-point aliases cannot be used for integers or vice versa. `-a` and `-c` select named characters and C escapes. Floating-point formats support IEEE 754 single precision (`f4`, `fF`) and double precision (`f8`, `fD`). Long-double formats (`fL`, `f16`) are unsupported and return an error before reading input; they are never interpreted as ordinary doubles. `-S` requires a string-length value; `--strings` defaults to three. Optional widths must be attached (`-w16` or `--width=16`).

`-j`, `-N`, and `-S` accept unsigned 64-bit counts in decimal, leading-zero octal, or `0x` hexadecimal, with GNU byte suffixes (`b`, `K` through `Q`, decimal `KB` and binary `KiB` forms). Counts beyond 64 bits are rejected; large counts do not bypass input limits. Traditional offsets have different octal/decimal rules from modern `-j`. `--traditional [FILE] OFFSET LABEL` also displays a parenthesized pseudo-address starting at `LABEL` and advancing with the dump; omit `FILE` or use `-` to read stdin. `limits.maxInputBytes` accepts nonnegative safe integers or `Infinity` and counts bytes actually read across all operands. On regular files with range or seek support, `-j` skips directly to the selected bytes and `-N` bounds the reads. Stdin and providers without those capabilities are read sequentially, including skipped bytes in the input limit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
