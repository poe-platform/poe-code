# fold

Wrap long lines at a chosen width without paragraph reflow. Use display columns or raw bytes and optionally break at spaces.

```mermaid
flowchart LR
    Input["Long lines"] --> Command["fold"]
    Command --> Output["Wrapped lines"]
```

| Task                   | Use                        |
| ---------------------- | -------------------------- |
| Wrap at 60 columns     | `fold -w 60 /input.txt`    |
| Prefer word boundaries | `fold -s -w 60 /input.txt` |
| Count bytes            | `fold -b -w 60 /input.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { foldCommands } from "@poe-platform/safe-bash/commands/fold";

shell.use(foldCommands());
const result = await shell.exec("fold -w 8", {
  stdin: "abcdefghijkl\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default width counts display columns; `-b` counts bytes and `-s` prefers breakable spaces. Nonbreaking blanks remain unbroken in the supported GNU coreutils 9.10 profile. Input/output and work limits are configurable.

Original implementation: MIT. Unicode 17 tables: LGPL-2.1-or-later, Copyright 2000–2025 Free Software Foundation, Inc.; see LICENSE, COPYING.LESSER, COPYING, and the bundled modified table source.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
