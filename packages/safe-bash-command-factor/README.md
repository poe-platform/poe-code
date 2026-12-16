# factor

Explain an integer by its prime components without implementing factorization in the surrounding script. `factor` is useful for inspecting numeric data, preparing number-theory examples, or checking how a count can be decomposed into factors.

Read values from arguments or a stream and receive a factor listing for each accepted input.

```mermaid
flowchart LR
    Input["An integer whose factors are needed"] --> Action["Decompose it into prime factors"]
    Action --> Result["A factor listing for inspection or calculation"]
```

| Task                   | Use               |
| ---------------------- | ----------------- |
| Factor one number      | `factor 84`       |
| Factor several numbers | `factor 12 45 97` |
| Read standard input    | `factor`          |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { factorCommands } from "@poe-platform/safe-bash/commands/factor";

shell.use(factorCommands());
const result = await shell.exec("factor", {
  stdin: "84\n97\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Arbitrary-precision integers, including large primes and semiprimes, are factored exactly using primality proofs and Pollard rho splitting. Difficult inputs can still need substantial work. `-h` prints repeated factors as powers. Set `limits.maxWork`, `limits.maxBufferedBytes`, and BigInt `limits.maxValue` to bound accepted work; cancellation interrupts ongoing factorization.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
