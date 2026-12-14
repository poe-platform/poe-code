# ocrmypdf

Make scanned PDFs searchable by adding an OCR text layer. Preserve existing text when requested, write a text sidecar, and use supplied language models for non-English scans.

```mermaid
flowchart LR
    Input["Scanned PDF pages"] --> Command["ocrmypdf"]
    Command --> Output["Searchable PDF and optional text"]
```

| Task                    | Use                                                      |
| ----------------------- | -------------------------------------------------------- |
| Create a searchable PDF | `ocrmypdf /scan.pdf /searchable.pdf`                     |
| Write extracted text    | `ocrmypdf /scan.pdf /searchable.pdf --sidecar /text.txt` |
| Preserve existing text  | `ocrmypdf --skip-text /scan.pdf /searchable.pdf`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ocrmypdfCommands } from "@poe-platform/safe-bash/commands/ocrmypdf";

shell.use(ocrmypdfCommands());
const result = await shell.exec("ocrmypdf /scan.pdf /searchable.pdf");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The packaged native OCR engine and English model target glibc Linux x64 and require Node.js. Supply `models: { kor: modelBytes }` for an additional language and select it with `-l kor`.

`--skip-text` retains pages with existing text; `--force-ocr` rasterizes and replaces their OCR. `--deskew`, `--oversample`, and `--optimize 0` control processing. Limits cover bytes, pixels, pages, and time. See [the OCR engine](../tesseract-rust/README.md) for platform and option support.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
