# CSV spreadsheets

Add CSV reading and writing to a spreadsheet engine without installing
other file-format implementations. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts.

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

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.

Both CSV (`Gnumeric_stf:stf_csv`) and configurable text exports accept separator, quote, quoting mode, line ending, charset, locale, and formatting options. `quoting-mode=text` quotes string cells while retaining numeric and boolean cell types for consumers. Both preserve a uniform imported LF, CRLF, or CR line ending unless overridden by an explicit export option, defaulting to LF otherwise. CSV keeps its single-sheet default.

CSV and configurable text exports stream encoded chunks with backpressure, including a single BOM for UTF-16/UTF-32. The byte-array writer remains available as a buffering convenience. Range-backed input decodes and parses text incrementally, replaying bounded reads for encoding, line-ending, and delimiter inference. With `workingFiles` configured, sequential input uses the engine’s caller-backed storage. Other registered format probes may still buffer during automatic detection; selecting the text importer explicitly avoids that fallback. Ordered-cell export uses a cursor without a lookup map; unordered cells use a bounded caller-backed index when `workingFiles` is configured. Plain conversions between text formats replay cells from retained input instead of building a full cell array. Encoding and grammar decisions are reused, so each cell replay reads the input once. Column inference keeps fixed state per column. Buffered and range imports share the chunked parser; decoding, scanning, and inference yield to timers based on text work as well as cell count, so scheduled cancellation can stop long-field imports before output publication. Named-month dates such as `5 March 2024` and month-only dates such as `2024-03` and `12/2024` become numeric date cells with matching number formats; month-only dates use the first day of the month. In month-first locales, numeric day-first dates stay as text in mixed columns; a consistently day-first column still imports as dates. Formula-bearing inputs, clock-dependent partial dates, explicit transformations, custom evaluators/formatters, and the workbook-reading SDK still use the array model. Individual large fields remain buffered; this is not complete bounded-memory conversion.
