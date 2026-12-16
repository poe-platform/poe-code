# md5sum

Check a received file against an existing MD5 manifest before passing it to the next stage. `md5sum` is useful for legacy data feeds and detecting accidental changes, giving a pipeline a clear match result without opening the content manually.

It also generates compatible manifests for workflows whose receiving side already expects MD5.

```mermaid
flowchart LR
    Input["Received files and an existing checksum manifest"] --> Action["Hash bytes and compare recorded digests"]
    Action --> Result["A match result before further processing"]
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

`-c` reads checksum manifests and reports whether files match. Data uses virtual files or stdin. Manifest filenames retain their original bytes, including non-UTF-8 names on supporting filesystem backends; path limits are enforced by the filesystem. Configure input limits through the command's byte-input options. MD5 is useful for legacy compatibility and accidental-change detection; use a stronger digest when collision resistance is required.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
