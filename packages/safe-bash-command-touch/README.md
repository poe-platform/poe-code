# touch

Leave a simple file marker when a workflow reaches a milestone. `touch` creates an empty file or updates a timestamp, so later steps can recognize an output’s presence without writing a document just to record it.

It can also align timestamps with a reference file when preparing a set of virtual files for comparison or delivery.

```mermaid
flowchart LR
    Need["Workflow reaches a milestone"] --> Action["touch: create or timestamp a marker"]
    Action --> Result["A file later steps can check"]
```

| Task                       | Command                          |
| -------------------------- | -------------------------------- |
| Create or update a file    | `touch ready.txt`                |
| Leave missing files absent | `touch -c ready.txt`             |
| Copy reference timestamps  | `touch -r source.txt output.txt` |
| Timestamp a symlink itself | `touch -h link`                  |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { touchCommands } from "@poe-platform/safe-bash/commands/touch";

shell.use(touchCommands());
const result = await shell.exec("touch ready.txt");
console.log(result.stdout);
```

## Behavior and limits

File creation and timestamp updates follow the supplied filesystem’s capabilities and permissions. Existing file contents are preserved. Explicit `-d` dates and relative dates such as `-r source.txt -d "1 second"` preserve nanosecond precision when the filesystem supports it. The operand `-` updates the file associated with redirected standard output; use `./-` for a literal dash filename. Standard output without a filesystem target reports an unsupported-operation error. `-h` (`--no-dereference`) updates the symlink itself, including dangling links, when the filesystem supports updating its timestamps. Without `-h`, timestamps apply to the link’s target. Use `-a` or `-m` to update only the access or modification timestamp.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
