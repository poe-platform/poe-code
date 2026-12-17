# shuf

Review a sample instead of reading an entire dataset. `shuf` selects random lines, arguments, or integers, giving a script a compact way to choose examples or randomize processing order.

The source remains unchanged, so sampling can be added to a diagnostic pipeline without rewriting the data under investigation.

```mermaid
flowchart LR
    Need["More records than you want to review"] --> Action["shuf: sample or randomize"]
    Action --> Result["A sample or shuffled processing order"]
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

Help and diagnostics are in English; UTF-8 locales select Unicode quotation marks. `--version` identifies the virtual-bash GNU coreutils 9.7 compatibility profile.

File operands, output destinations, and random sources preserve pathname bytes, including non-UTF-8 names when supported by the caller filesystem.

Large operations spill through the caller filesystem. Stream sampling without replacement reuses the sample buffers and one working record; scratch storage grows with their largest records rather than the entire input stream. `TMPDIR`, or the current virtual directory when unset, must support the required scratch operations. Configure `maxInputBytes` and `maxSampleSize`; backing a filesystem with memory still retains its files in RAM.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
