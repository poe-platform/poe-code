# HTML Spreadsheet Tables

Turn a web-style table into spreadsheet data, or publish workbook cells as an HTML table. This format module connects HTML and XHTML to the same engine used for other spreadsheet conversions.

Use it when a workflow receives tabular HTML or needs a browser-readable export. Pair it with the relevant input or output format so table conversion can reuse existing workbook edits and rendering choices.

```mermaid
flowchart LR
    Need["HTML table or a workbook to publish"] --> Work["Use the shared table and cell model"]
    Work --> Result["Spreadsheet data or a browser-readable table"]
```

## What you can do

- Read `.html` and `.htm` tables with `Gnumeric_html:html`.
- Write HTML 3.2, HTML 4.0 or XHTML documents with `Gnumeric_html:html32`,
  `Gnumeric_html:html40` or `Gnumeric_html:xhtml`.
- Write table fragments with `Gnumeric_html:html40frag`, or an XHTML range with
  `Gnumeric_html:xhtml_range`.

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { htmlFormat } from "poe-code/ssconvert/formats/html";

const engine = createEngine({ formats: [htmlFormat] });
```

## Usage notes

Table import reads data without running scripts or fetching linked resources.
This is a spreadsheet table converter; it does not render webpages. Selecting
HTML does not register LaTeX or roff exporters. Existing format fidelity and
resource-limit contracts apply.
