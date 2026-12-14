# pathchk

Catch unsuitable filenames before creating or moving files. Check path lengths, portable characters, empty names, and leading hyphens inside the shell filesystem.

```mermaid
flowchart LR
    Input["Candidate paths"] --> Command["pathchk"]
    Command --> Output["Validity and portability diagnostics"]
```

| Task                        | Command                              |
| --------------------------- | ------------------------------------ |
| Check a path                | `pathchk src/index.ts`               |
| Check portable naming rules | `pathchk --portability src/index.ts` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pathchkCommands } from "@poe-platform/safe-bash/commands/pathchk";

shell.use(pathchkCommands());
const result = await shell.exec("pathchk src/index.ts");
console.log(result.stdout);
```

## Behavior and limits

`-p` checks the portable filename character set and 14-byte component / 256-byte path limits; `-P` checks empty names and leading hyphens. Existing components must be directories before trailing-slash or parent traversal.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
