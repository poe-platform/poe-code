# md5sum

Create and check MD5 checksums for virtual files and byte streams. Use it for compatibility with existing checksum manifests and accidental-change detection.

```mermaid
flowchart LR
    Input["File bytes or checksum manifest"] --> Command["md5sum"]
    Command --> Output["MD5 digest or verification status"]
```

| Task                | Use                        |
| ------------------- | -------------------------- |
| Hash a file         | `md5sum /input.bin`        |
| Check a manifest    | `md5sum -c /checksums.txt` |
| Read standard input | `md5sum`                   |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { md5sumCommands } from "@poe-platform/safe-bash/commands/md5sum";

shell.use(md5sumCommands());
const result = await shell.exec("md5sum", {
  stdin: "hello\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-c` reads checksum manifests and reports whether files match. Data uses virtual files or stdin. Configure input limits through the command's byte-input options. MD5 is useful for legacy compatibility and accidental-change detection; use a stronger digest when collision resistance is required.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
