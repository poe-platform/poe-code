# XLSX Spreadsheets

Read and write modern Excel workbooks through the shared spreadsheet engine. Compose XLSX with selected readers and writers for editing and conversion.

```mermaid
flowchart LR
    Input["XLSX document"] --> Work["Spreadsheet model"]
    Work --> Output["Edited XLSX or selected format"]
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
XLSX inputs with embedded OLE/package attachments or XML mappings fail explicitly
before output is written, preserving the source and any existing destination.

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.
