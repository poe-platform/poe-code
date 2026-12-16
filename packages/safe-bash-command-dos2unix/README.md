# dos2unix

Resolve line-ending mismatches before they disrupt a script, import, or text comparison. `dos2unix` converts files from Windows CRLF, Unix LF, or classic Mac CR into the convention the next tool expects.

Write to a separate output when you need to keep the received file, or normalize the virtual file in place when it is the working copy.

```mermaid
flowchart LR
    Input["Text received with a different line convention"] --> Action["Normalize line endings and selected encoding"]
    Action --> Result["Text compatible with the next tool"]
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

Use `-iso` or `-c iso` to convert CP437 to Latin-1, or select `-1252`, `-437`, `-850`, `-860`, `-863`, or `-865`. Unmappable characters become dots.

`-n input output` preserves the source; ordinary file operands convert in place. Binary inputs are skipped unless forced. Byte-order mark and UTF-16 options control encoding handling. `-c mac` handles classic Mac line endings.

For both directions together, register `lineEndingCommands` from `@poe-platform/safe-bash/commands/line-endings`. File publication is staged. Optional limits cover bytes, buffers, files, paths, work, and diagnostics; omitted limits are unbounded.

Symbolic links are skipped by default (`-S`). Use `-F`/`--follow-symlink` to convert the target, or `-R`/`--replace-symlink` to replace the link with a converted file while preserving its target. Paths through symlinked directories are supported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
