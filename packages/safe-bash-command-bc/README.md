# bc

Calculate ratios, percentages, and decimal totals in a shell pipeline while choosing the precision explicitly. `bc` keeps those calculations in decimal arithmetic, which is useful when a report needs a chosen number of fractional digits rather than the host language's floating-point representation.

For repeated calculations, put formulas and functions in a virtual file and feed each workflow's inputs into the same program.

```mermaid
flowchart LR
    Input["Decimal inputs and a chosen scale"] --> Action["Evaluate formulas or a reusable program"]
    Action --> Result["Calculated values for a report"]
```

| Task                  | Use                   |
| --------------------- | --------------------- |
| Set decimal precision | `scale=4; 1/3`        |
| Use the math library  | `bc -l`               |
| Check portable programs | `bc -s` (reject extensions), `bc -w` (warn) |
| Load a program        | `bc /calculations.bc` |
| Read numeric stdin    | `read()` in a program file |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { bcCommands } from "@poe-platform/safe-bash/commands/bc";

shell.use(bcCommands());
const result = await shell.exec("bc", {
  stdin: "scale=4; 1/3\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Pass expressions on stdin or in a virtual file. Completed input lines execute immediately, and output is delivered before requesting the next line. Files run in order; `quit` stops before opening later files or reading more stdin. Programs on stdin or in a file can call `read()` to consume the next signed decimal or base-`ibase` number from stdin, including inside functions and loops. For example, a file containing `a=read(); b=read(); a*b` calculates `42` from input `6\n7\n`. End of input and invalid numeric input produce a diagnostic instead of waiting indefinitely. `bc -l` enables decimal math functions and starts with scale 20; a configured `maxScale` below 20 rejects initialization before evaluating any input. User functions support scalars, copied array parameters (`a[]`), and reference array parameters (`*a[]`) that update the caller’s array. Use `define void` for functions that return no value and print no automatic result. Numeric output wraps at 70 columns by default; `BC_LINE_LENGTH=0` disables wrapping.

`BC_ENV_ARGS` supplies space-separated options and virtual filenames before command-line arguments, without shell expansion. Setting `POSIXLY_CORRECT` enables `-s`. Standard mode rejects execution blocks containing extensions; warning mode reports them and continues evaluating. `--help` and `--version` print information and exit without reading input. The `limits` and `warranty` statements print the configured local limits and this implementation’s MIT warranty notice when parsed, including in unreachable code.

Input, output, work, scale, exponent, recursion, and output-base limits default to `Infinity`. An explicit output byte limit bounds numeric formatting and UTF-8 encoding before allocation; exceeding it preserves previously completed output segments, including wrapped lines. The parser reads tokens in batches and releases completed statements’ tokens. Only the current lexical line is decoded ahead of execution; multiline strings, comments, unfinished statements, and statements waiting for the end of a line can still grow with the input. Input and output quotas remain cumulative across all files and stdin. Lexical and syntax errors discard the failed input line or enclosing block. Ordinary runtime errors, including undefined functions, preserve completed output and assignments, skip the rest of the failed line, and continue with status zero. Negative array subscripts are runtime errors; nonzero subscripts smaller than one are also rejected. Invalid negative scale or base assignments warn, clamp to the minimum, and continue on the same line. Input bases range from 2 to 36 (2 to 16 in standard mode); larger input bases warn and clamp. Explicit scale and output-base quotas remain fatal resource limits. Diagnostics identify the input file or failing function without a synthetic bytecode address; resource failures stop evaluation with a nonzero status. Cancellation propagates the original abort reason.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
