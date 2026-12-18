# gzip

Consume compressed exports and package generated text without leaving the shell pipeline. `zcat` sends `.gz` contents directly to analysis commands, while `gzip` prepares files or streams for a receiver that expects compressed data.

Use the integrity check when you need to establish that an archive can be decoded before processing its contents.

```mermaid
flowchart LR
    Input["A compressed export or generated report"] --> Action["Decode, compress, or check gzip data"]
    Action --> Result["Analysis input or a compressed deliverable"]
```

| Task                    | Use                      |
| ----------------------- | ------------------------ |
| Compress to stdout      | `gzip -c /report.txt`    |
| Read compressed content | `zcat /report.txt.gz`    |
| Check integrity         | `gzip -t /report.txt.gz` |
| Show license information | `gzip --license` or `gzip -L` |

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

The plugin registers `gzip`, `gunzip`, and `zcat`. `--silent`, `--quiet`, and `-q` suppress warnings while preserving fatal error messages, even when repeated. `-v` reports ratios and file results on stderr; `-lv` adds the method, CRC, and UTC date to stored-size listings. Listings use file modification times, or stored timestamps with `-N`. Gzip listings scan without inflating data and reserve their eight-byte trailer through the caller's memory budget. Historical gzip streams retain their stored size and CRC; Unix compress, pack, SCO LZH, and ZIP listings count decoded bytes within `maxDecodedBytes` and display an unknown CRC. Use `-t` to verify integrity. Decoding also admits Unix compress, pack, SCO LZH, and single-member deflated ZIP streams. `maxDecodedBytes` bounds decompression; omitted quotas are unbounded. Named compression saves the original basename and modification time by default; `gunzip -N renamed.gz` restores them beside the archive. `-n` omits or ignores that header metadata. Without `-N`, decompression uses the archive's filename and filesystem timestamps. Keep and force options determine whether source files are retained or replaced.

`GZIP` supplies compression-level defaults (`-1` through `-9`, `--fast`, or `--best`); explicit command-line levels take precedence. Following GNU gzip 1.14, other environment options and filenames are silently ignored. Environment options are separated by spaces or tabs, without shell quoting. The default level remains 6 when no level is supplied.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
