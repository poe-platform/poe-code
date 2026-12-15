# soffice

Turn a working office document into something its recipients can use. `soffice` converts supported documents, spreadsheets, and presentations to PDFs and other formats, saving a batch workflow from opening and exporting each file manually.

Use it to publish a report, extract spreadsheet data, or prepare a presentation handoff. Built-in document engines operate on the virtual files already available to the shell. Justified RTF body paragraphs (`\qj`) expand interword spacing on wrapped PDF lines while preserving short and final-line spacing, nested group alignment, and explicit left resets. RTF-to-HTML preserves scoped font families and signed first-line paragraph indents, including hanging indents, nested groups, and explicit resets, through the byte, file, and command APIs. Leading and internal manual line breaks remain `<br>` elements within their paragraphs. Body PNG and JPEG pictures keep their image content, authored size, and position among paragraph text in HTML and PDF output, including repeated inline pictures. PDF exports resolve Arabic and Hebrew sizes independently of Western sizes: omitted complex-script sizes default to 12pt, or 10pt when document run defaults are present. PPTX PDF export preserves explicit sRGB linear shape gradients, including stop positions, angles, scaling and shape clipping behind text. Unsupported path gradients, theme or transformed gradient colors, repeated stop positions and gradient transforms fail without replacing existing output.

```mermaid
flowchart LR
    Need["Office files awaiting distribution"] --> Action["soffice: convert the supported content"]
    Action --> Result["PDFs or data files for recipients"]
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

Supported inputs include DOCX, ODT, ODS, ODP, XLSX, PPTX, CSV, HTML, Markdown, plain text, and PDF. Legacy Word97–2003 `.doc` supports body-text import to TXT and PDF, without its original formatting or macro execution. Spreadsheet output includes XLSX, CSV, text and HTML; document output includes text, HTML and Markdown. DOCX-to-HTML preserves explicit RGB text colors inherited from character and paragraph styles, including black overrides and automatic color on white. Supported formatting and formula behavior is format-specific; this command does not provide LibreOffice’s full application or plugin environment.

PDF export supports selected page ranges, watermarks, tagged Writer documents, and PDF/A-1b, PDF/A-2b, and PDF/A-3b filters. Presentation export supports selected charts, hidden-slide selection, and notes pages. DOCX charts fail PDF export explicitly. Ordinary PDF password encryption is unsupported; use a PDF encryption command after conversion.

DOCX-to-ODT conversion preserves editable outer shadows on unrotated inline pictures, including RGB color, opacity, offsets, blur radius, and foreground paint order. Rotated pictures retain all ten preset dashed outlines as editable named ODT strokes, including distinct patterns within one document. Original image bytes, dimensions, and margins stay intact. Named body character styles retain their color and font-size inheritance and parent links; editing a named style updates its text while direct overrides keep precedence.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
