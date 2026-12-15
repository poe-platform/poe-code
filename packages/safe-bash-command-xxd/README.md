# xxd

See the exact bytes behind a puzzling file. `xxd` renders hexadecimal or binary views that help locate an unexpected header, encoding marker, or control byte when a text view is not enough.

It can also turn a hex dump back into bytes, making small binary payloads easier to inspect and prepare in a shell workflow.

```mermaid
flowchart LR
    Need["File with a byte-level question"] --> Action["xxd: show or reconstruct byte values"]
    Action --> Result["Readable evidence or a prepared binary payload"]
```

| Task                    | Command                        |
| ----------------------- | ------------------------------ |
| Inspect bytes           | `xxd data.bin`                 |
| Print plain hexadecimal | `xxd -p data.bin`              |
| Reverse a hex dump      | `xxd -r dump.txt restored.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xxdCommands } from "@poe-platform/safe-bash/commands/xxd";

shell.use(xxdCommands());
const result = await shell.exec("xxd data.bin");
console.log(result.stdout);
```

## Behavior and limits

`-s OFFSET -l LENGTH` reads only the selected bytes of named files when the filesystem supports range or positioned reads. Negative offsets count from EOF. Stream inputs skip sequentially; skipped stream bytes count toward the input limit.

Reverse writes preserve existing bytes outside decoded ranges. Seekable files support out-of-order addresses; stdout fills forward gaps with zeros. Set `limits.maxInputBytes` to bound admitted data.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
