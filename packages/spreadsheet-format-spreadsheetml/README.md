# Excel 2003 XML Import

Recover useful workbook data from legacy Excel 2003 XML exports. This reader brings SpreadsheetML into the shared spreadsheet model so a registered writer can produce a newer format.

Use it when an older reporting system still emits XML workbooks. The import becomes part of your normal conversion workflow rather than requiring a one-off migration script for each destination.

```mermaid
flowchart LR
    Need["Legacy Excel 2003 XML export"] --> Work["Read into the shared workbook model"]
    Work --> Result["Write a format downstream users can use"]
```

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { spreadsheetmlFormat } from "poe-code/ssconvert/formats/spreadsheetml";

const engine = createEngine({ formats: [spreadsheetmlFormat] });
```

## Usage notes

The same entrypoints are available under `@poe-platform/safe-bash/ssconvert`.
This format reads Excel 2003 XML (`.xml`) with the
`Gnumeric_Excel:excel_xml` service. It does not write SpreadsheetML; select an
additional output format when converting. It is separate from `.xlsx` and
binary `.xls` support. Conversion preserves cached formula values by default;
pass `recalc: true` to the SDK or `--recalc` to ssconvert to recompute them. The engine registers no formats by default.

The private workspace owns the reader, metadata parser, schema and format
registration. Public packages bundle it with its license; consumers do not
install the private workspace separately.
