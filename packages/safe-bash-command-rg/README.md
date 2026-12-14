# rg

Search virtual files quickly with familiar ripgrep-style patterns. Find matching lines, constrain traversal, or print capture replacements for agent code and document searches.

```mermaid
flowchart LR
    Input["Pattern and virtual files"] --> Command["rg"]
    Command --> Output["Matches and locations"]
```

| Task                       | Command                                |
| -------------------------- | -------------------------------------- |
| Find numbered matches      | `rg -n TODO src`                       |
| Search literal text        | `rg -F 'hello world' notes.txt`        |
| Print capture replacements | `rg 'item ([0-9]+)' -r '$1' notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { rgCommands } from "@poe-platform/safe-bash/commands/rg";

shell.use(rgCommands());
const result = await shell.exec("rg -n TODO src");
console.log(result.stdout);
```

## Behavior and limits

Replacements change displayed output, not the source file. `rg` is included in the agent command collections; use `replace: true` only when intentionally replacing that registration. The default regex executor is bounded; configure input, pattern, file-count and output limits for your workload.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
