# tar

Carry a directory’s files together through an export or handoff. `tar` creates an archive from virtual files and can list or restore its contents, letting a workflow move a collection without managing every entry separately.

Choose supported compression and metadata options for the receiving workflow; listing the archive lets you inspect what it contains before extraction.

```mermaid
flowchart LR
    Need["Files belonging to one handoff"] --> Action["tar: bundle the directory entries"]
    Action --> Result["An archive to transfer or restore"]
```

| Task               | Command                         |
| ------------------ | ------------------------------- |
| Create an archive  | `tar -cf archive.tar notes.txt` |
| List its contents  | `tar -tf archive.tar`           |
| Extract an archive | `tar -xf archive.tar`           |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tarCommands } from "@poe-platform/safe-bash/commands/tar";

shell.use(tarCommands());
const result = await shell.exec("tar -cf archive.tar notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Creation and extraction require guarded atomic publication; unsupported host filesystem mutations fail with `ENOTSUP`. Built-in gzip, bzip2, xz and zstd codecs can be selected without launching a host process. Large jobs need suitable caller-backed scratch storage.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
