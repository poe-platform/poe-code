# dos2unix

Normalize line endings in virtual files and streams. Convert Windows CRLF, Unix LF, or classic Mac CR while controlling encoding and byte-order marks.

```mermaid
flowchart LR
    Input["Text in mixed line endings"] --> Command["dos2unix"]
    Command --> Output["Normalized text"]
```

| Task                 | Use                                  |
| -------------------- | ------------------------------------ |
| Convert in place     | `dos2unix /script.sh`                |
| Write a new file     | `dos2unix -n /input.txt /output.txt` |
| Inspect line endings | `dos2unix -i /input.txt`             |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dos2unixCommands } from "@poe-platform/safe-bash/commands/dos2unix";

shell.use(dos2unixCommands());
const result = await shell.exec("dos2unix /script.sh");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-n input output` preserves the source; ordinary file operands convert in place. Binary inputs are skipped unless forced. Byte-order mark and UTF-16 options control encoding handling. `-c mac` handles classic Mac line endings.

For both directions together, register `lineEndingCommands` from `@poe-platform/safe-bash/commands/line-endings`. File publication is staged. Optional limits cover bytes, buffers, files, paths, work, and diagnostics; omitted limits are unbounded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
