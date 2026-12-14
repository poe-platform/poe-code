# zegrep

Search gzip-compressed or plain files with extended regular expressions. Inspect archived logs without creating decompressed copies in the workspace.

```mermaid
flowchart LR
    Input["Gzip or plain text plus expression"] --> Command["zegrep"]
    Command --> Output["Matching lines"]
```

| Task                | Command                              |
| ------------------- | ------------------------------------ |
| Find either pattern | `zegrep 'error\|warning' app.log.gz` |
| Show line numbers   | `zegrep -n error app.log.gz`         |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zegrepCommands } from "@poe-platform/safe-bash/commands/zegrep";

shell.use(zegrepCommands());
const result = await shell.exec("zegrep 'error|warning' app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Uses extended-regex grep behavior with a cumulative `maxDecodedBytes` limit. Traversal and NUL-delimiter limitations follow the zgrep profile.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
