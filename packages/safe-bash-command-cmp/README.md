# cmp

Check that a copy, conversion round trip, or generated artifact has exactly the bytes you expected. `cmp` gives a script an equality status and can locate differing bytes when a text diff would be unhelpful.

Compare the whole file or a selected region to investigate a header or payload without interpreting its format.

```mermaid
flowchart LR
    Input["Expected bytes and the produced artifact"] --> Action["Compare whole streams or selected ranges"]
    Action --> Result["Pass the check or locate differing bytes"]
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

Exit status is 0 for equal input, 1 for differences, and 2 for errors. `-l` prints octal byte differences; `-i SKIP[:SKIP2]` selects initial offsets. Either file can be `-` for stdin. Wrappers can supply `inputLabels: [left, right]` to label mismatch and EOF reports without changing the files being read.

Opt-in registration uses the GNU diffutils 3.12 comparison-block profile; default shell registration retains its existing diagnostics. `comparisonBlockBytes` controls comparison blocks, with a 64 KiB fallback. `maxChunkBytes` and `maxFallbackBytes` limits default to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
