# touch

Create empty virtual files or update their timestamps. Use touch to mark workflow completion, prepare output files, or align timestamps with a reference file.

```mermaid
flowchart LR
    Input["File paths and timestamps"] --> Command["touch"]
    Command --> Output["Created files or updated times"]
```

| Task                       | Command                          |
| -------------------------- | -------------------------------- |
| Create or update a file    | `touch ready.txt`                |
| Leave missing files absent | `touch -c ready.txt`             |
| Copy reference timestamps  | `touch -r source.txt output.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { touchCommands } from "@poe-platform/safe-bash/commands/touch";

shell.use(touchCommands());
const result = await shell.exec("touch ready.txt");
console.log(result.stdout);
```

## Behavior and limits

File creation and timestamp updates follow the supplied filesystem’s capabilities and permissions. Existing file contents are preserved.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
