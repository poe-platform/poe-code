# find

Select virtual files by path, name, or type and pass the results to another command. Use it to inspect a directory tree or apply a supported action to matching entries.

```mermaid
flowchart LR
    Input["Directory tree and predicates"] --> Command["find"]
    Command --> Output["Matching paths or actions"]
```

| Task                  | Use                       |
| --------------------- | ------------------------- |
| List a tree           | `find /work`              |
| Find TypeScript files | `find /work -name '*.ts'` |
| Select regular files  | `find /work -type f`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { findCommands } from "@poe-platform/safe-bash/commands/find";

shell.use(findCommands());
const result = await shell.exec("find /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Predicates include name/type selection, access checks, and supported timestamp comparisons. Date expressions use the virtual `TZ`, defaulting to UTC. `-exec` and `-execdir` invoke registered virtual commands through the context; they never start host processes.

The explicit regex type is `posix-extended`; unsupported names fail. `limits.maxDirectoryEntries` bounds directory admission and is unbounded when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
