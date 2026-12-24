# pdfimages

Recover a chart, photograph, or other embedded figure from a PDF without taking a screenshot of the page. `pdfimages` lists the images first, then exports selected image data for reuse in a report or further processing.

Native JPEG and JPX output can retain the encoded payload. Use decoded formats when the next tool needs PNG, TIFF, or PNM.

JPEG 2000 decoding supports arithmetic bypass, per-pass termination, vertical stripe causality, and predictable termination. CMYK TIFF extraction retains the ink channels even when the codestream also contains alpha.

```mermaid
flowchart LR
    Need["PDF containing figures you need"] --> Action["pdfimages: inspect and extract images"]
    Action --> Result["Image assets for another document"]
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

Images are discovered in page content, invoked Forms and selected normal annotation appearances. Annotation placement determines the listed PPI. Like Poppler, extraction skips tiling pattern cells, Type 3 glyph programs and unused resources.

Inputs use retained range reads and outputs use atomic staging on the supplied filesystem. Output directories and an explicitly selected `TMPDIR` must exist. When `TMPDIR` is unset, the command creates `/tmp` on the supplied filesystem if needed. Masks are exported separately; primary images do not have those masks composited onto them. Configure `limits.maxInputBytes` for bounded input. The shell’s `maxMemoryBytes` allowance is shared across retained inputs, decoder work, and staged outputs; it bounds cooperating allocations rather than total process memory.

`-v` (also `--version`) and the help flags write to stderr and exit successfully, matching the Poppler 24.08.0 banner and help text with PNG/TIFF enabled. This identifies the CLI compatibility reference, not a bundled Poppler binary. Additional supported options include `-min-width`, `-min-height`, and `-u`.

`-f` and `-l` select a page range; `-p` includes page numbers in output names. Native JPEG and JPX exports can retain encoded payloads. PNG/TIFF/PNM export decodes images one at a time. Invalid page content fails before staged outputs are published.

`-opw` supplies the owner password and `-upw` supplies the user password; either can authenticate independently of argument order. Owner authentication permits image copying. User authentication respects the PDF copy permission: denied listing or extraction returns status 3 without publishing files. Incorrect passwords return status 1; `-q` suppresses diagnostics.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
