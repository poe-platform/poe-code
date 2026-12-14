# col

Clean text containing backspaces and terminal overstrikes. Convert formatted command output into readable forward-order lines for files, search, and reports.

```mermaid
flowchart LR
    Input["Overstruck terminal text"] --> Command["col"]
    Command --> Output["Clean text lines"]
```

| Task                      | Use       |
| ------------------------- | --------- |
| Keep final overstrikes    | `col -b`  |
| Expand tabs               | `col -bx` |
| Preserve unknown controls | `col -p`  |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { colCommands } from "@poe-platform/safe-bash/commands/col";

shell.use(colCommands());
const result = await shell.exec("col -b", {
  stdin: "ab\bc\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Columns account for UTF-8 display width. `-b` keeps the last overstrike, `-x` expands tabs, and `-f` preserves half-line movement. `-l` controls retained lines; motion past flushed lines produces a warning. Input, output, retained-text, argument, and work quotas default to unlimited; supply finite `limits` for bounded workloads. Output buffers remain bounded, and flushing older lines releases their retained text. Malformed UTF-8 fails explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
