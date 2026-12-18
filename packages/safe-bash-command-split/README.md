# split

Divide a large input into pieces that can be reviewed or processed separately. `split` creates numbered or otherwise named chunks by line count, byte count, or supported chunk rules, saving a script from tracking boundaries and filenames itself.

Use line-based splitting for record batches and byte-based splitting when exact chunk sizes matter.

```mermaid
flowchart LR
    Need["Input too large for one work item"] --> Action["split: choose boundaries and names"]
    Action --> Result["Separate batches for downstream work"]
```

| Task                    | Command                           |
| ----------------------- | --------------------------------- |
| Split every 1,000 lines | `split -l 1000 data.txt part-`    |
| Split by byte size      | `split -b 1M archive.bin part-`   |
| Stream alternating records | `split -u -n r/2 data.txt part-` |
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

Round-robin (`-n r/N`, including selected `r/K/N` chunks) sends record fragments directly to files, stdout, or concurrent virtual filters before EOF. Writes are unbuffered, so `-u` needs no additional staging. Byte-balanced and line-balanced `-n` modes need the total input size and collect it first.

Named FIFOs and character devices can be used as inputs or existing destinations when the shell’s filesystem supports them. Stream destinations are not truncated.

Limits default to unlimited; configure file count, input/output bytes and buffering for bounded jobs. A destination that aliases the input or an earlier piece is rejected before overwriting it; already completed pieces remain.

`evalSyncSplit` returns `undefined` only before writing any output. Once writing starts, a callback returning `false` throws a write error, and a thrown callback error propagates unchanged. Earlier pieces remain; callers must not retry these failures as asynchronous fallback. Selected-chunk output does not write files.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
