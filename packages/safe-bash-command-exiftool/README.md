# exiftool

Inspect image dimensions and document metadata, then edit supported tags in virtual files. Use JSON or CSV output to feed a metadata catalog or cleanup pipeline.

```mermaid
flowchart LR
    Input["Media or document files"] --> Command["exiftool"]
    Command --> Output["Metadata or updated tags"]
```

| Task                | Use                                      |
| ------------------- | ---------------------------------------- |
| Read JSON metadata  | `exiftool -j /image.png`                 |
| Read a single value | `exiftool -n -s3 -ImageWidth /image.png` |
| Set a title         | `exiftool -Title=Example /image.png`     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { exiftoolCommands } from "@poe-platform/safe-bash/commands/exiftool";

shell.use(exiftoolCommands());
const result = await shell.exec("exiftool -j /image.png");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Supported profiles include PNG/JPEG image metadata and admitted document/container tags. Readable tags are not necessarily writable in every format. `-n` requests numeric tag values; `-j` and `-csv` produce structured reports. `-tagsFromFile` copies selected tags and `-overwrite_original` controls backup behavior.

Writes publish conditionally per file, not as a transaction across an entire invocation. Earlier writes and backups remain after later failure. Input budgets include files, stdin, and argument files. Source, output, and work limits are configurable; unsupported edits fail explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
