# Spreadsheet Engine

Turn an uploaded spreadsheet into the data or document your application needs, with supported edits and formula recalculation along the way. Spreadsheet Engine combines selected readers and writers around one workbook workflow instead of requiring a custom conversion path for every format pair.

Use it to normalize an export to CSV, merge workbook data, or produce an updated XLSX. Register only the formats you need, then supply file, network, and password capabilities through the host.

Conversions can preserve cached formula values or request supported recalculation. Streaming and caller-backed storage are available for compatible operations; the workbook and format limits below explain when data still remains resident.

```mermaid
flowchart LR
    Inputs["Selected spreadsheet readers"] --> Book["Shared workbook operations"]
    Book --> Edit["Edit, merge, or recalculate"]
    Edit --> Workbook["Workbook the recipient can edit"]
    Edit --> Data["Tabular data for the next system"]
    Book -->|Preserve cached values| Transcode["Transcode to a selected format"]
```

## What you can do

| Task                                          | Interface                                |
| --------------------------------------------- | ---------------------------------------- |
| Choose supported file types                   | `createEngine({ formats, codecs })`      |
| Discover available readers                    | `engine.listServices("read")`            |
| Adopt an independently edited workbook        | `engine.adoptWorkbook(book, { signal })` |
| Convert without recalculating cached formulas | `engine.transcode(...)`                  |
| Replace exact names in a retained package      | `engine.replaceText({ input, destination, search, replacement }, { signal })` |
| Release resources                             | `engine.dispose()`                       |

Read, edit, merge, and recalculate workbook models with live formulas, typed
results, and explicit resource budgets. Supported Excel features include dynamic
arrays, table references, LET/LAMBDA, array mapping and reduction, and date and
statistical functions. XLSX round trips preserve supported formulas for later
recalculation; unsupported functions and format features have explicit limits. Standard text
functions from CSV export with interoperable XLSX names. Native coercion remains
in effect before export; recalculating the exported formulas uses the destination
application's text and argument rules.

Package text replacement uses the selected reader's `replaceText` handler. It
preserves the input format and rejects formats without that capability. The XLSX
handler edits whole names with case-sensitive matching, including print headers
and footers, without recalculation or discarding unknown package parts.

CSV/text imports infer common dates and times. Workbook merges preserve calendar
dates across the 1900 and 1904 date systems. Formula recalculation accepts
`dialect: "calc"` for Calc dates, calendar functions and text formatting, without
Excel's fictitious 1900 leap day. Select the format modules you need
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
The private workspace is bundled into containing products. Injected `LANG`,
`LC_ALL`, and category overrides support C/POSIX, US English, and UTF-8 German
(`de_DE.UTF-8`), British English (`en_GB.UTF-8`), and Polish (`pl_PL.UTF-8`),
including `.utf8` aliases. Numeric punctuation and UTF-8 encoding come from
bundled profiles; the engine does not read or change the host locale. Unsupported
locale names and format-specific features still report explicit errors.

## Streams and working storage

CSV/text, XLSX, and ODF readers support retained range input. Compatible scalar
CSV/text and XLSX conversions replay cells without building the complete cell
array. `writeStream` exports use backpressure; array-based SDK reads, evaluation,
and other transformations can still retain a complete workbook.

Supply `workingFiles: { fs, directory, cacheBytes }` for caller-backed scratch.
The shared page cache inherits SafeFS’s `defaultStorageCacheBytes`; explicit
capacities use 16 KiB multiples. Integer-table caches and resident workbook data
are additional. A memory filesystem still retains spilled bytes in RAM.

File output stages anonymously in `environment.env.TMPDIR`, resolving relative
paths against the working directory and defaulting to that directory when unset.
The destination only needs atomic publication; it can use a different filesystem
from scratch storage. Publication preserves destination revision and ancestry
checks, and scratch is released on success, failure, and cancellation.

Pass `operation.memoryBudget` to charge working pages and index caches to a shared
allowance. With a budget, an omitted page capacity becomes one page; explicit
capacities must fit the allowance. Cleanup releases credits on success, failure,
and cancellation. This does not cover filesystem backing or the whole JavaScript
heap. Keep retained input open until the operation settles and dispose the engine
when finished.
