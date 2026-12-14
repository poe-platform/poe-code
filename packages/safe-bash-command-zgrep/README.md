# zgrep

Search gzip-compressed and plain logs through one interface. Print matching lines or counts without first extracting the files.

```mermaid
flowchart LR
    Input["Gzip or plain text plus pattern"] --> Command["zgrep"]
    Command --> Output["Matching lines or counts"]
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

Set `maxDecodedBytes` for a cumulative decompression limit. Recursive traversal, include/exclude filters, directory/device traversal, and `-z`/`-Z` delimiters are unsupported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
