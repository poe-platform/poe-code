# CSV Spreadsheets

Bring tabular data into a workbook workflow or give another system a delimited-text export. This module adds CSV reading and writing to Spreadsheet Engine, including supported text decoding, inference, and streamed output.

Use it for imports from business systems or a selected-sheet export from a richer workbook. Register it alongside the other formats you need; CSV conversion shares their workbook model rather than requiring a separate data pipeline.

```mermaid
flowchart LR
    Need["Delimited data from an external system"] --> Work["Read through the shared spreadsheet engine"]
    Work --> Result["Edit cells or export data for<br/>the next system"]
```

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { csvFormat } from "poe-code/ssconvert/formats/csv";

const engine = createEngine({ formats: [csvFormat] });
try {
  console.log(engine.listServices("read"));
  console.log(engine.listServices("write"));
} finally {
  await engine.dispose();
}
```

## Usage notes

Add CSV reading and writing to a spreadsheet engine without installing
other file-format implementations. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts.

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.

CSV and configurable text exports stream encoded chunks with backpressure, including a single BOM for UTF-16/UTF-32. The byte-array writer remains available as a buffering convenience. Range-backed input decodes and parses text incrementally, replaying bounded reads for encoding, line-ending, and delimiter inference. With `workingFiles` configured, sequential input uses the engine’s caller-backed storage. Other registered format probes may still buffer during automatic detection; selecting the text importer explicitly avoids that fallback. Ordered-cell export uses a cursor without a lookup map; unordered cells use a bounded caller-backed index when `workingFiles` is configured. Plain conversions between text formats replay cells from retained input instead of building a full cell array. Encoding and grammar decisions are reused, so each cell replay reads the input once. Column inference keeps fixed state per column. Buffered and range imports share the chunked parser; decoding, scanning, and inference yield to timers based on text work as well as cell count, so scheduled cancellation can stop long-field imports before output publication. Named-month dates such as `5 March 2024` and month-only dates such as `2024-03` and `12/2024` become numeric date cells with matching number formats; month-only dates use the first day of the month. In month-first locales, numeric day-first dates stay as text in mixed columns; a consistently day-first column still imports as dates. Formula-bearing inputs, clock-dependent partial dates, explicit transformations, custom evaluators/formatters, and the workbook-reading SDK still use the array model. Individual large fields remain buffered; this is not complete bounded-memory conversion.
