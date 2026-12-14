# pdfimages

Extract the original images embedded in a PDF, or inspect their sizes and color spaces before exporting. Use it to recover figures without rasterizing whole pages.

```mermaid
flowchart LR
    Input["PDF document"] --> Command["pdfimages"]
    Command --> Output["Image inventory or extracted images"]
```

| Task                  | Command                           |
| --------------------- | --------------------------------- |
| List embedded images  | `pdfimages -list paper.pdf`       |
| Export PNG images     | `pdfimages -png paper.pdf figure` |
| Keep native JPEG data | `pdfimages -j paper.pdf figure`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdfimagesCommands } from "@poe-platform/safe-bash/commands/pdfimages";

shell.use(pdfimagesCommands());
const result = await shell.exec("pdfimages -list paper.pdf");
console.log(result.stdout);
```

## Behavior and limits

Inputs use retained range reads and outputs use atomic staging on the supplied filesystem. Output directories and the scratch directory selected by `TMPDIR` must exist. Masks are exported separately; primary images do not have those masks composited onto them. Configure `limits.maxInputBytes` for bounded input. The shell’s `maxMemoryBytes` allowance is shared across retained inputs, decoder work, and staged outputs; it bounds cooperating allocations rather than total process memory.

`-f` and `-l` select a page range; `-p` includes page numbers in output names. Native JPEG and JPX exports can retain encoded payloads. PNG/TIFF/PNM export decodes images one at a time. Invalid page content fails before staged outputs are published.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
