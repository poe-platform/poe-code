# zgrep

Search current and rotated logs with the same command. `zgrep` accepts plain and gzip-compressed files, so an investigation can find messages or count matches without first deciding which files need extraction.

The results go straight into the shell pipeline for further filtering or reporting.

```mermaid
flowchart LR
    Need["Current logs and compressed rotations"] --> Action["zgrep: search their text"]
    Action --> Result["Matches or counts for the investigation"]
```

| Task                 | Command                     |
| -------------------- | --------------------------- |
| Find matching lines  | `zgrep -n error app.log.gz` |
| Count matching lines | `zgrep -c error app.log.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zgrepCommands } from "@poe-platform/safe-bash/commands/zgrep";

shell.use(zgrepCommands());
const result = await shell.exec("zgrep -n error app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Set `maxDecodedBytes` for a cumulative decompression limit. Pattern sources (`-f`) from stdin or nonregular virtual files are consumed once and reused across search files; `maxPatternBytes` bounds their combined cached bytes. Device actions (`-D`/`--devices`) are forwarded to grep over the decoded input. When `POSIXLY_CORRECT` is set, option parsing stops at the first operand, so subsequent names beginning with `-` are treated as filenames. Recursive traversal, include/exclude filters, directory/device traversal, and `-z`/`-Z` delimiters are unsupported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
