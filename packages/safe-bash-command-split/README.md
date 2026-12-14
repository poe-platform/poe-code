# split

Break large virtual files or streams into manageable pieces. Split by lines, bytes, or chunks and choose the output naming scheme.

```mermaid
flowchart LR
    Input["File or input stream"] --> Command["split"]
    Command --> Output["Numbered file pieces"]
```

| Task                    | Command                           |
| ----------------------- | --------------------------------- |
| Split every 1,000 lines | `split -l 1000 data.txt part-`    |
| Split by byte size      | `split -b 1M archive.bin part-`   |
| Use numeric suffixes    | `split -d -l 1000 data.txt part-` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { splitCommands } from "@poe-platform/safe-bash/commands/split";

shell.use(splitCommands());
const result = await shell.exec("split -l 1000 data.txt part-");
console.log(result.stdout);
```

## Behavior and limits

Limits default to unlimited; configure file count, input/output bytes and buffering for bounded jobs. A destination that aliases the input or an earlier piece is rejected before overwriting it; already completed pieces remain.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
