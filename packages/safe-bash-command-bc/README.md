# bc

Calculate with decimal precision in shell scripts. Evaluate expressions, define functions, and use a math library without converting numbers through JavaScript floating point.

```mermaid
flowchart LR
    Input["Decimal expressions"] --> Command["bc"]
    Command --> Output["Calculated values"]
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
