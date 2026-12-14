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
| Load a program        | `bc /calculations.bc` |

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

Pass expressions on stdin or in a virtual file. `bc -l` enables decimal math functions and starts with scale 20. User functions support scalar and copied array parameters. Numeric output wraps at 70 columns by default; `BC_LINE_LENGTH=0` disables wrapping.

Input, output, work, scale, exponent, recursion, and output-base limits default to `Infinity`. Syntax and ordinary arithmetic errors can print diagnostics and continue with status zero; resource failures stop evaluation with a nonzero status. Cancellation propagates the original abort reason.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
