# soffice

DOCX-to-ODT conversion preserves editable outer shadows on unrotated inline pictures, including RGB color, opacity, offsets, blur radius, and foreground paint order. Original image bytes, dimensions, and margins stay intact.

Convert office documents into shareable PDFs and other supported formats. Process text documents, spreadsheets, and presentations inside the virtual filesystem using built-in document engines.

```mermaid
flowchart LR
    Input["Office, text or spreadsheet file"] --> Command["soffice"]
    Command --> Output["PDF or converted document"]
```

| Task                             | Command                                                            |
| -------------------------------- | ------------------------------------------------------------------ |
| Create a PDF                     | `soffice --headless --convert-to pdf report.docx`                  |
| Export spreadsheet data          | `soffice --headless --convert-to csv data.xlsx`                    |
| Save an OpenDocument spreadsheet | `soffice --headless --convert-to ods:calc8 data.xlsx`              |
| Choose an output directory       | `soffice --headless --convert-to pdf --outdir exports slides.pptx` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sofficeCommands } from "@poe-platform/safe-bash/commands/soffice";

shell.use(sofficeCommands());
const result = await shell.exec("soffice --headless --convert-to pdf report.docx");
console.log(result.stdout);
```

## Behavior and limits

The plugin registers `soffice` and `libreoffice` command names. Conversion implements a supported document and layout profile rather than launching LibreOffice. Unsupported features fail explicitly; conversion fidelity depends on the source format and supported layout features.

Supported inputs include DOCX, ODT, ODS, ODP, XLSX, PPTX, CSV, HTML, Markdown, plain text, and PDF. Legacy Word97–2003 `.doc` supports body-text import to TXT and PDF, without its original formatting or macro execution. Spreadsheet output includes XLSX, CSV, text and HTML; document output includes text, HTML and Markdown. Supported formatting and formula behavior is format-specific; this command does not provide LibreOffice’s full application or plugin environment.

PDF export supports selected page ranges, watermarks, tagged Writer documents, and PDF/A-1b, PDF/A-2b, and PDF/A-3b filters. Presentation export supports selected charts, hidden-slide selection, and notes pages. DOCX charts fail PDF export explicitly. Ordinary PDF password encryption is unsupported; use a PDF encryption command after conversion.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
