# Generate PDFs from layout blocks

Create PDF 1.7 bytes from paragraphs, images, tables, and explicit fonts. This layout engine is used by spreadsheet conversion and can also render documents supplied directly by an application.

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

Fonts and images must be supplied explicitly; system fonts are not discovered. All resource quotas default to `Infinity`. The text profile covers left-to-right Latin, Greek, Cyrillic, and supported symbols with font coverage; complex emoji sequences are unsupported. Tagged accessibility, PDF/A, encryption, JavaScript, and attachments are unsupported. Document-converter and Pandoc DOCX/PDF writers use separate Rust document engines.

See [the layout model](src/model.ts) for page, block, font, and callback options.
