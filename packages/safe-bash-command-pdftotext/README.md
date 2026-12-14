# pdftotext

Turn PDF text into material an agent can search, summarize, or quote. Choose reading-order text, preserved layout, raw runs, or text with bounding boxes.

```mermaid
flowchart LR
    Input["PDF document"] --> Command["pdftotext"]
    Command --> Output["Text, layout or word coordinates"]
```

| Task                  | Command                                   |
| --------------------- | ----------------------------------------- |
| Write text to stdout  | `pdftotext report.pdf -`                  |
| Keep page layout      | `pdftotext -layout report.pdf report.txt` |
| Export bounding boxes | `pdftotext -bbox report.pdf words.html`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdftotextCommands } from "@poe-platform/safe-bash/commands/pdftotext";

shell.use(pdftotextCommands());
const result = await shell.exec("pdftotext report.pdf -");
console.log(result.stdout);
```

## Behavior and limits

Text extraction depends on text stored in the PDF; use an OCR command for image-only scans. Page rotation affects reading order, layout and coordinates. Output directories must exist. Input and output limits can be configured through the plugin. Stdout streams with backpressure, allowing pipelines such as `pdftotext -layout report.pdf - | head -1` to stop early. A late extraction error can follow partial stdout; named output files publish atomically after success. The shell’s `maxMemoryBytes` allowance covers cooperating working storage.

The package also provides HTML extraction through `pdftohtml`. Internal page links follow the generated HTML filenames in complex mode (`-c`) and stay within the document in single-file output. Links to pages excluded by `-f` or `-l` become plain text. Ordered modes coalesce repeated text at the same position; `-raw` preserves the original runs. Invisible OCR text remains extractable. Text extraction does not execute PDF JavaScript.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
