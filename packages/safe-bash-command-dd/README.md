# dd

Copy a precise range of bytes, transform blocks, or write at an offset in a virtual file. Useful for binary slicing and constructing test or application data.

```mermaid
flowchart LR
    Input["Byte stream and block settings"] --> Command["dd"]
    Command --> Output["Copied or transformed bytes"]
```

| Task                      | Use                                            |
| ------------------------- | ---------------------------------------------- |
| Extract five bytes        | `dd if=/input bs=1 skip=6 count=5 status=none` |
| Copy a file               | `dd if=/input of=/output status=none`          |
| Keep the destination tail | `dd if=/input of=/output conv=notrunc`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ddCommands } from "@poe-platform/safe-bash/commands/dd";

shell.use(ddCommands());
const result = await shell.exec("dd bs=1 skip=6 count=5 status=none", {
  stdin: "hello world"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`if=` and `of=` select virtual files; otherwise data uses stdin/stdout. `bs`, `ibs`, `obs`, `count`, `skip`, and `seek` control block operations. Conversion flags include case conversion, byte swapping, padding, and truncation policy.

Limits cover block and buffer sizes, transferred bytes, reads, and arguments. They default to `Infinity`; `maxTransferBytes` also accepts zero. `status=none` suppresses transfer diagnostics.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
