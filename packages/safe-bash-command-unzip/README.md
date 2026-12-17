# unzip

Get the files you need out of a ZIP delivery. `unzip` can list and validate entries before extracting selected contents, so a workflow can inspect a bundle and recover its inputs without a separate desktop archive tool.

Extraction places the files directly into the virtual workspace for subsequent commands.

```mermaid
flowchart LR
    Need["ZIP bundle received by the workflow"] --> Action["unzip: inspect and extract selected entries"]
    Action --> Result["Files ready in the virtual workspace"]
```

| Task                     | Command                          |
| ------------------------ | -------------------------------- |
| List entries             | `unzip -l archive.zip`           |
| Extract an archive       | `unzip archive.zip`              |
| Read one entry to stdout | `unzip -p archive.zip notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unzipCommands } from "@poe-platform/safe-bash/commands/unzip";

shell.use(unzipCommands());
const result = await shell.exec("unzip -l archive.zip");
console.log(result.stdout);
```

## Behavior and limits

Reads STORE, DEFLATE, shrink, implode, Deflate64, BZIP2, and LZMA members, including archives that mix compression methods.

Quote archive filename patterns such as `unzip -q "deliveries/*.zip"` to process matching archives; directory components are literal. `UNZIP` (or `UNZIPOPT`) supplies default options. Override a default with a minus operator, for example `UNZIP=-qq unzip ---qt archive.zip` to restore test output.

Extraction uses the supplied filesystem and its publication capabilities. Configure archive, entry and byte limits when accepting untrusted archives; paths and output policies are enforced by the archive engine.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
