# shuf

Shuffle records or choose a random sample without rewriting your input. Sample lines, explicit arguments, or inclusive integer ranges.

```mermaid
flowchart LR
    Input["Records, arguments or range"] --> Command["shuf"]
    Command --> Output["Randomized selection"]
```

| Task                  | Command                  |
| --------------------- | ------------------------ |
| Sample three integers | `shuf -i 1-10 -n 3`      |
| Shuffle arguments     | `shuf -e red green blue` |
| Sample file lines     | `shuf -n 10 names.txt`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { shufCommands } from "@poe-platform/safe-bash/commands/shuf";

shell.use(shufCommands());
const result = await shell.exec("shuf -i 1-10 -n 3");
console.log(result.stdout);
```

## Behavior and limits

Large operations spill through the caller filesystem. `TMPDIR`, or the current virtual directory when unset, must support the required scratch operations. Configure `maxInputBytes` and `maxSampleSize`; backing a filesystem with memory still retains its files in RAM.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
