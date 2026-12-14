# tar

Bundle virtual files into tar archives and restore them later. List, create, and extract archives with supported compression codecs and metadata handling.

```mermaid
flowchart LR
    Input["Virtual files or tar archive"] --> Command["tar"]
    Command --> Output["Archive, inventory or extracted files"]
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
