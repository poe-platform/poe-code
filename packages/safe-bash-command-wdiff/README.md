# wdiff

See which words changed between two documents. Compare prose without turning every changed line into a full-line replacement.

```mermaid
flowchart LR
    Input["Old and new text"] --> Command["wdiff"]
    Command --> Output["Word-level changes"]
```

| Task                      | Command                 |
| ------------------------- | ----------------------- |
| Compare documents         | `wdiff old.txt new.txt` |
| Compare stdin with a file | `wdiff - revised.txt`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wdiffCommands } from "@poe-platform/safe-bash/commands/wdiff";

shell.use(wdiffCommands());
const result = await shell.exec("wdiff old.txt new.txt");
console.log(result.stdout);
```

## Behavior and limits

Removed words appear as `[-old-]` and added words as `{+new+}`. Whitespace alone is not a difference. Status is 0 for equal words and 1 for differences. Defaults permit 8 MiB cumulative input and 4,000,000 comparison cells; GNU formatting and statistics flags are not implemented.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
