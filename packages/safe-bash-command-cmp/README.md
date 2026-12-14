# cmp

Check whether two byte streams are identical. Use the exit status for validation or print the offsets and byte values that differ.

```mermaid
flowchart LR
    Input["Two files or streams"] --> Command["cmp"]
    Command --> Output["Equality status or byte differences"]
```

| Task               | Use                                  |
| ------------------ | ------------------------------------ |
| Compare files      | `cmp /before.bin /after.bin`         |
| Return status only | `cmp -s /before.bin /after.bin`      |
| Compare a prefix   | `cmp -n 1024 /before.bin /after.bin` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { cmpCommands } from "@poe-platform/safe-bash/commands/cmp";

shell.use(cmpCommands());
const result = await shell.exec("cmp /before.bin /after.bin");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Exit status is 0 for equal input, 1 for differences, and 2 for errors. `-l` prints octal byte differences; `-i SKIP[:SKIP2]` selects initial offsets. Either file can be `-` for stdin.

Opt-in registration uses the GNU diffutils 3.12 comparison-block profile; default shell registration retains its existing diagnostics. `comparisonBlockBytes` controls comparison blocks, with a 64 KiB fallback. `maxChunkBytes` and `maxFallbackBytes` limits default to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
