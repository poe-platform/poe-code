# rg

Help an agent find the relevant lines before opening whole files. `rg` searches a virtual workspace with patterns and traversal filters, reducing a code or document investigation to matching locations and excerpts.

Use it to locate a configuration key, trace references to a symbol, or narrow a search to selected file types. Capture replacements can shape the reported matches for another pipeline step.

```mermaid
flowchart LR
    Need["Workspace and a question about its contents"] --> Action["rg: search selected files and patterns"]
    Action --> Result["Locations and excerpts to investigate"]
```

| Task                       | Command                                |
| -------------------------- | -------------------------------------- |
| List available file types | `rg --type-list` |
| Define a custom file type | `rg --type-add 'notes:*.note' -t notes TODO` |
| Replace a built-in type | `rg --type-clear rust --type-add 'rust:*.custom' -t rust TODO` |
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
