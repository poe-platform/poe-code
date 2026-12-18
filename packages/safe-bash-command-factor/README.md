# factor

Explain an integer by its prime components without implementing factorization in the surrounding script. `factor` is useful for inspecting numeric data, preparing number-theory examples, or checking how a count can be decomposed into factors.

Read values from arguments or a stream and receive a factor listing for each accepted input. Terminal stdout receives each completed listing immediately; other output stays batched.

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

Arbitrary-precision integers, including large primes and semiprimes, are factored exactly using primality proofs and Pollard rho splitting. Difficult inputs can still need substantial work. `-h` prints repeated factors as powers. Set `limits.maxWork`, `limits.maxBufferedBytes`, and BigInt `limits.maxValue` to bound accepted work; cancellation interrupts ongoing factorization. A supplied shared memory budget admits working buffers before allocation and releases them after use, including on failure or cancellation. It remains active when local limits are omitted or `Infinity`.

The command-line reference is GNU coreutils 9.7 on a 64-bit host. `--help` lists the supported options and links to GNU's factor documentation; `--version` identifies the Safe Bash implementation and its MIT license. `---debug` reports GNU's input precision class: single precision below 2¹²⁷ and arbitrary precision from 2¹²⁷. Algorithm-specific GMP traces are not emitted; factorization uses JavaScript BigInt.

Diagnostics stay in English, without host gettext catalogs. Operand quoting follows `LC_ALL`, then `LC_CTYPE`, then `LANG`: UTF-8 locales preserve printable Unicode and use curly quotation marks; C/POSIX (the default) escapes non-ASCII bytes. Other encodings use C quoting. Invalid UTF-8 bytes and control characters are escaped, and diagnostic limits count output bytes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
