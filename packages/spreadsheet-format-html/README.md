# HTML Spreadsheet Tables

Import HTML tables and export spreadsheets as HTML or XHTML. Compose this module with other spreadsheet formats for browser-friendly table conversion.

```mermaid
flowchart LR
    Input["HTML table or workbook"] --> Work["Spreadsheet engine"]
    Work --> Output["Workbook, HTML, or XHTML"]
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
