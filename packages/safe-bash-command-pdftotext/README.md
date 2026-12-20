# pdftotext

Make text inside a PDF available to search and summarization workflows. `pdftotext` extracts it into a stream or file, saving an agent from reading page images when the document already contains text.

Keep layout when columns matter, or include word coordinates when the next step must connect a quotation to its position on a page. Image-only scans still need OCR.

```mermaid
flowchart LR
    Need["PDF with embedded text"] --> Action["pdftotext: choose text or coordinates"]
    Action --> Result["Searchable material for a summary or citation"]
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

`pdftotext` requires a valid password for password-protected PDFs but intentionally ignores PDF copy restrictions after opening them, matching Poppler builds without `ENFORCE_PERMISSIONS`. It does not return permission-denied status 3 for those restrictions. `pdftohtml` enforces copy restrictions unless you supply the owner password with `-opw` or use `-nodrm`; refusal returns status 1 without writing output.

`pdftotext -f 2 -l -1 report.pdf -` extracts page 2 through the end. Omitted, zero, and negative `-l` values select through the last page; positive values cap the range.

Text extraction depends on text stored in the PDF; use an OCR command for image-only scans. Page rotation affects reading order, layout and coordinates. Explicit `-x/-y/-W/-H` crops select individual characters for text output, including characters whose baseline advance touches an edge; bbox and TSV output select whole words by their centers. `-urls` appends bracketed URLs at each link boundary: after linked words in raw mode and after their line in logical or layout mode. Separate annotations keep their URLs even when the URL also appears in visible text; annotations without matching text produce no extra text. Output directories must exist. Input and output limits can be configured through the plugin. Stdout streams with backpressure, allowing pipelines such as `pdftotext -layout report.pdf - | head -1` to stop early. A late extraction error can follow partial stdout; named output files publish atomically after success. The shell’s `maxMemoryBytes` allowance covers cooperating working storage.

The package also provides HTML extraction through `pdftohtml`. Adjacent left-aligned lines merge into paragraphs; use `-nomerge` to keep each line separate. XML always keeps separate lines. Its `-f` and `-l` page numbers must be decimal integers; malformed or missing values and more than two file operands fail before writing output. `-enc Latin1` writes HTML and XML files as ISO-8859-1, including their encoding declarations; the default remains UTF-8. `-enc UTF-16` writes big-endian UTF-16 bytes, with HTML/XML declarations naming UTF-16BE. `Symbol` and `ZapfDingbats` use their single-byte character maps and omit unmapped characters; HTML/XML preserves ASCII markup. Remote document links are preserved in HTML and XML. `-p` converts explicit remote page links such as `chapter.pdf` to `chapter.html#2`; URI links and named remote destinations remain unchanged. Internal page links follow the generated HTML filenames in complex mode (`-c`) and stay within the document in single-file output. Links to pages excluded by `-f` or `-l` become plain text. Ordered modes coalesce repeated text at the same position; `-raw` preserves the original runs. Invisible OCR text remains extractable. Text extraction does not execute PDF JavaScript.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
