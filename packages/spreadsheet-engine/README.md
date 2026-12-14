# Spreadsheet Engine

Convert, edit, and recalculate spreadsheets with only the formats your application selects. Register readers and writers explicitly and supply filesystem, network, and password capabilities as needed.

```mermaid
flowchart LR
    Input["Selected format readers"] --> Work["Workbook operations"]
    Work --> Output["Selected format writers"]
```

## What you can do

| Task                                          | Interface                                |
| --------------------------------------------- | ---------------------------------------- |
| Choose supported file types                   | `createEngine({ formats, codecs })`      |
| Discover available readers                    | `engine.listServices("read")`            |
| Adopt an independently edited workbook        | `engine.adoptWorkbook(book, { signal })` |
| Convert without recalculating cached formulas | `engine.transcode(...)`                  |
| Release resources                             | `engine.dispose()`                       |

Read, edit, merge, and recalculate workbook models with live formulas, typed
results, and explicit resource budgets. Supported Excel features include dynamic
arrays, table references, LET/LAMBDA, array mapping and reduction, and date and
statistical functions. XLSX round trips preserve supported formulas for later
recalculation; unsupported functions and format features have explicit limits.

CSV/text imports infer common dates and times. Workbook merges preserve calendar
dates across the 1900 and 1904 date systems. Select the format modules you need
from the [format packages](../spreadsheet-format-xlsx/README.md).

## Get started

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { csvFormat } from "poe-code/ssconvert/formats/csv";
import { xlsxFormat } from "poe-code/ssconvert/formats/xlsx";

const engine = createEngine({ formats: [csvFormat, xlsxFormat] });
try {
  console.log(engine.listServices("read"));
} finally {
  await engine.dispose();
}
```

## Usage notes

The compatibility `poe-code/ssconvert` entrypoint retains the existing complete
format set and rendering/clipboard defaults. This composable entrypoint requires
explicit rendering and clipboard capabilities for those optional operations.
The private workspace is bundled into containing products.

## Streams and working storage

CSV/text, XLSX, and ODF readers support retained range input. Compatible scalar
CSV/text and XLSX conversions replay cells without building the complete cell
array. `writeStream` exports use backpressure; array-based SDK reads, evaluation,
and other transformations can still retain a complete workbook.

Supply `workingFiles: { fs, directory, cacheBytes }` for caller-backed scratch.
The shared page cache inherits SafeFS’s `defaultStorageCacheBytes`; explicit
capacities use 16 KiB multiples. Integer-table caches and resident workbook data
are additional. A memory filesystem still retains spilled bytes in RAM.

Pass `operation.memoryBudget` to charge working pages and index caches to a shared
allowance. With a budget, an omitted page capacity becomes one page; explicit
capacities must fit the allowance. Cleanup releases credits on success, failure,
and cancellation. This does not cover filesystem backing or the whole JavaScript
heap. Keep retained input open until the operation settles and dispose the engine
when finished.
