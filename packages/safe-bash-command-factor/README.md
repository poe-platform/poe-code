# factor

Print the prime factors of integers in a shell pipeline. Inspect numeric inputs from arguments or standard input with explicit resource controls.

```mermaid
flowchart LR
    Input["Integers"] --> Command["factor"]
    Command --> Output["Prime factorization"]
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

Unsigned 64-bit integers, including large primes and semiprimes, are factored exactly. Larger integers are accepted but can need slow trial division. `-h` prints repeated factors as powers. Set `limits.maxWork`, `limits.maxBufferedBytes`, and BigInt `limits.maxValue` to bound accepted work; cancellation interrupts ongoing factorization.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
