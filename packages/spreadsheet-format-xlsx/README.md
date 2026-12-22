# XLSX Spreadsheets

Accept an Excel workbook, apply the supported spreadsheet operations, and return a file the user can keep working with. This module connects XLSX reading and writing to Spreadsheet Engine and can also import supported XLSB input.

Use it for workbook uploads, updated report downloads, or selected-sheet CSV exports alongside the CSV module. Supported formulas and metadata pass through the shared model; unsupported attachments and mappings reject before conversion drops them.

Use `engine.replaceText({ input, destination, search, replacement }, { signal })`
to replace case-sensitive whole names directly in the XLSX package. It covers
hidden cells, rich strings, formula string literals, validation prompts, comments,
authors, properties, and all six print header/footer variants. Unchanged package
parts, formatting, print controls, and other formulas remain intact.

```mermaid
flowchart LR
    Need["User uploads an Excel workbook"] --> Work["Read and transform through the<br/>spreadsheet engine"]
    Work --> Result["Return an updated workbook or<br/>selected export"]
```

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { xlsxFormat } from "poe-code/ssconvert/formats/xlsx";

const engine = createEngine({ formats: [xlsxFormat] });
try {
  console.log(engine.listServices("read"));
  console.log(engine.listServices("write"));
} finally {
  await engine.dispose();
}
```

## Usage notes

Add XLSX reading and writing to a spreadsheet engine without installing
other file-format implementations. XLSB inputs are detected automatically and can
be saved as XLSX or exported through another registered format, including selected-sheet
CSV. Binary import retains sheet order, values, date formats, hyperlinks and supported
formulas; unsupported binary records and formatting produce explicit diagnostics. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts.
Automatic range import validates the ZIP archive once and passes that package
to the reader within the same operation. Input revision checks, resource limits
and cancellation remain in force.
XLSX inputs with embedded OLE/package attachments or XML mappings fail explicitly
before output is written, preserving the source and any existing destination.

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.
