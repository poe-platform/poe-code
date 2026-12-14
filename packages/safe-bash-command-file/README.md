# file

Identify virtual-file contents instead of relying on filename extensions. Report a readable type or MIME value for inspection and routing.

```mermaid
flowchart LR
    Input["Virtual file bytes"] --> Command["file"]
    Command --> Output["Type or MIME description"]
```

| Task              | Use                           |
| ----------------- | ----------------------------- |
| Identify a file   | `file /input.bin`             |
| Print a MIME type | `file --mime-type /input.bin` |
| Omit the filename | `file -b /input.bin`          |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fileCommands } from "@poe-platform/safe-bash/commands/file";

shell.use(fileCommands());
const result = await shell.exec("file /input.bin");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Identification uses supported content signatures, including Office ZIP documents, SVG, common image/audio containers, MP4, ELF, 7z, and RAR. An unknown type remains a generic result; the command does not unpack or execute the file. Factories expose typed options and limits for bounded inspection.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
