# Generate PDFs from layout blocks

Turn application data into a PDF report using paragraphs, images, and tables. This engine handles layout and emits PDF 1.7 bytes, so a report generator can describe its content without writing PDF objects itself.

Supply fonts explicitly to make typography part of the document definition. The same engine serves spreadsheet conversion and applications that build layout blocks directly.

```mermaid
flowchart LR
    A["Layout blocks and fonts"]
    B["Pagination and drawing"]
    C["PDF bytes"]
    A --> B --> C
```

| Content  | Support                                             |
| -------- | --------------------------------------------------- |
| Text     | Styled runs, links, paragraph spacing and alignment |
| Images   | Supplied PNG and JPEG bytes                         |
| Tables   | Rectangular cells, header rows, pagination          |
| Fonts    | Standard PDF fonts or supplied TrueType bytes       |
| Metadata | Title, author, subject, keywords                    |

## Use it

Within a workspace that provides the engine:

```ts
import { renderPdf } from "safe-bash-pdf-engine";

const pdf = await renderPdf(
  {
    fonts: [{ id: "body", standard: "Helvetica" }],
    blocks: [{ kind: "paragraph", runs: [{ text: "Quarterly report", font: "body", size: 18 }] }]
  },
  { limits: { pages: 10, outputBytes: 1024 * 1024 } }
);
// Send or store the returned Uint8Array.
```

## Behavior and limits

Fonts and images must be supplied explicitly; system fonts are not discovered. All host resource quotas default to `Infinity`. Graph validation charges each visit to `layoutWork`; there is no separate fixed visit quota. Serializer safety and format boundaries still apply: direct object nesting is limited to 64 levels to bound recursive sizing/copying, and output is limited to 9,999,999,999 bytes for classic ten-digit cross-reference offsets. These fixed boundaries raise `E_LIMIT` and cannot be overridden by host quotas. Indirect references do not increase direct nesting depth. The text profile covers left-to-right Latin, Greek, Cyrillic, and supported symbols with font coverage; complex emoji sequences are unsupported. Tagged accessibility, PDF/A, encryption, JavaScript, and attachments are unsupported. Document-converter and Pandoc DOCX/PDF writers use separate Rust document engines.

Text lines use the larger of their font metrics and font size times `lineHeight` (default `1.2`). Blank lines use the newline run’s size times `lineHeight`; an empty paragraph uses its first run’s size, or 12 points when it has no runs. A trailing newline ends the current line without adding another blank line.

See [the layout model](src/model.ts) for page, block, font, and callback options.

Table cells support styled runs, alignment, and long-word wrapping, with fixed 4-point padding. Nonzero paragraph spacing or indentation, paragraph IDs or outlines, and cell pagination constraints raise `E_CAPABILITY`. Zero spacing/indentation and false pagination flags are accepted. Use the table's `breakBefore`, `keepTogether`, and `rowSplit` options to control pagination.
