# gzip

Compress and decompress virtual files or streams with gzip, gunzip, and zcat. Inspect compressed sizes or verify integrity before extracting data.

```mermaid
flowchart LR
    Input["Files or compressed streams"] --> Command["gzip"]
    Command --> Output["Gzip data or original bytes"]
```

| Task                    | Use                      |
| ----------------------- | ------------------------ |
| Compress to stdout      | `gzip -c /report.txt`    |
| Read compressed content | `zcat /report.txt.gz`    |
| Check integrity         | `gzip -t /report.txt.gz` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { gzipCommands } from "@poe-platform/safe-bash/commands/gzip";

shell.use(gzipCommands());
const result = await shell.exec("gzip -c | gunzip -c", {
  stdin: "hello\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The plugin registers `gzip`, `gunzip`, and `zcat`. `-l` reports stored sizes; use `-t` to verify integrity. Decoding also admits supported Unix compress and single-member deflated ZIP streams. `maxDecodedBytes` bounds decompression; omitted quotas are unbounded. Named compression's keep, force, and output options determine whether source files are retained.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
