# zless

Read a rotated log without first extracting it into the workspace. `zless` accepts gzip, legacy pack and SCO LZH streams, or plain files through the virtual pager interface, so a diagnostic workflow can keep the same reading command for these formats.

The source stays unchanged while decoded chunks reach the pager. If a gzip file is damaged, `zless` reports the error, keeps the text decoded before the error, and continues with later files.

```mermaid
flowchart LR
    Need["Rotated gzip log needing inspection"] --> Action["zless: decode for the virtual pager"]
    Action --> Result["Readable log text without an extracted copy"]
```

| Task                  | Command            |
| --------------------- | ------------------ |
| Read a compressed log | `zless app.log.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zlessCommands } from "@poe-platform/safe-bash/commands/zless";

shell.use(zlessCommands());
const result = await shell.exec("zless app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Accepts the underlying pager options. A leading `--help` or `--version` describes `zless` without reading input; later information options and pager diagnostics come from `less`. A cumulative `maxDecodedBytes` limit bounds decompression; source files remain unchanged. Gzip diagnostics preserve the pager’s exit status, as with GNU `zless`; filesystem and resource-limit errors still fail the command.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
