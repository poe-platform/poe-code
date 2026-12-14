# chmod

Set permissions on virtual files and directories. Use symbolic modes for incremental changes, octal modes for exact permissions, or copy a reference file's mode.

```mermaid
flowchart LR
    Input["Virtual paths and mode"] --> Command["chmod"]
    Command --> Output["Updated permissions"]
```

| Task                      | Use                                   |
| ------------------------- | ------------------------------------- |
| Set an exact mode         | `chmod 640 /config`                   |
| Add executable permission | `chmod u+x /script.sh`                |
| Copy another file's mode  | `chmod --reference=/template /config` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { chmodCommands } from "@poe-platform/safe-bash/commands/chmod";

shell.use(chmodCommands());
const result = await shell.exec("chmod 640 /config");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Octal and symbolic modes operate on the supplied filesystem's permission capabilities. Leading-minus modes such as `-r` remove permissions. Recursive changes protect the virtual root by default; `--no-preserve-root` explicitly changes that policy. Metadata traversal and output quotas remain available through command options.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
