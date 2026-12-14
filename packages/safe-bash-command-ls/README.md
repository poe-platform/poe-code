# ls

Explore files and directories with familiar ls output. Inspect names, permissions, sizes, timestamps, and symlink targets in the filesystem supplied to the shell.

```mermaid
flowchart LR
    Input["Virtual directory entries"] --> Command["ls"]
    Command --> Output["File listing"]
```

| Task                 | Use           |
| -------------------- | ------------- |
| List a directory     | `ls /work`    |
| Include hidden files | `ls -a /work` |
| Show metadata        | `ls -l /work` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { lsCommands } from "@poe-platform/safe-bash/commands/ls";

shell.use(lsCommands());
const result = await shell.exec("ls /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Paths resolve within the supplied filesystem. Sorting, long listings, colors, and layout follow the supported virtual ls options; available metadata depends on the filesystem adapter. Use output and traversal limits when listing large directories. The plugin can be installed individually when a larger command preset is unnecessary.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
