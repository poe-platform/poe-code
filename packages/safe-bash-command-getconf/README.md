# getconf

Query the system and path limits exposed by the virtual shell. Let scripts inspect supported configuration values without reading host machine settings.

```mermaid
flowchart LR
    Input["Configuration name or path"] --> Command["getconf"]
    Command --> Output["Configuration value"]
```

| Task                 | Use                  |
| -------------------- | -------------------- |
| List values          | `getconf -a`         |
| Query a path limit   | `getconf NAME_MAX /` |
| Query a system value | `getconf ARG_MAX`    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { getconfCommands } from "@poe-platform/safe-bash/commands/getconf";

shell.use(getconfCommands());
const result = await shell.exec("getconf -a");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

System variables include `PAGESIZE`, `LONG_BIT`, `ARG_MAX`, and processor-count values; path variables include `NAME_MAX`, `PATH_MAX`, and `PIPE_BUF`. Values describe the virtual profile, not a live host probe. System variables reject a pathname. Omitted argument and output quotas are unbounded.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
