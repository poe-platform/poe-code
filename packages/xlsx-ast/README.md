# XLSX workbook AST

Read and write XLSX workbooks using the shared spreadsheet model and explicit
resource limits, cancellation and host capabilities. The implementation covers
worksheet cells, formulas, styles, names, comments and workbook metadata.
Imports accept percent-escaped package part names, including Unicode, spaces and
literal percent signs, while rejecting unsafe paths and encoded separators.
Extended Excel icon sets and custom icon mappings retain their ranges, priorities
and formula thresholds through XLSX saves and cell edits.
Threaded Excel conversations retain message IDs, reply links, timestamps and author
identities through saves, recalculation and unrelated cell edits, alongside legacy notes.
Unencrypted XLSB workbooks are detected automatically. BIFF12 imports preserve
sheet names/order/visibility, scalar cells, shared-string text, number formats,
date systems and hyperlinks. Arithmetic, cell/range references and optimized SUM
formulas remain editable and can be recalculated. Other formula tokens and unknown
binary records fail explicitly instead of substituting cached values. Unsupported
formatting and optional extension records produce loss diagnostics. Binary parts
and imported cells are resident, bounded by the same ZIP, text, cell and work limits;
range input does not copy the whole compressed archive.
Repeated print rows and columns survive XLSX saves and cell edits, including
sheet-local print titles alongside ordinary user-defined names.
Worksheet saves retain Excel's `sheetFormatPr` descent metadata (`dyDescent`),
including alternate namespace prefixes, through cell edits.
XLSX imports and saves use the Normal font for explicit and default column
widths and retain column default fonts for new cells. ODS exports retain the
effective default font and physical column widths alongside explicit cell formatting.
Imported whole-column and whole-row formats stay on their axes during XLSX export,
so blank styled areas remain compact and formatting applies to later cell edits.
Workbooks with embedded Power Pivot data models are rejected on import to prevent
conversions from silently deleting model tables that are absent from worksheet cells.
Workbooks with XML maps or single-cell XML bindings are rejected on import before
output is written, because conversion cannot yet retain their schemas and mappings.
Workbooks with embedded OLE/package attachments are also rejected before conversion
can drop their payloads, icons or worksheet anchors.
Embedded VBA projects are classified as dropped on import. Ordinary XLSX exports
warn that the VBA project is not exported; macros are never executed or preserved.
Macro-enabled filenames or content types alone do not trigger a VBA warning.
Ordinary saves retain complete cached array results, including FILTER payment lists,
and preserve Excel FILTER/SORT formula names for recalculation in Excel or Calc.
Cell-linked Excel dynamic-array metadata distinguishes resizing spills from fixed
legacy arrays; recalculation saves the new range and clears obsolete spill values.
Rich error metadata survives saves and unrelated cell edits, keeping Excel's CALC
and SPILL errors distinct from their legacy VALUE fallback. Recalculation resolves
these identities too: `ERROR.TYPE` returns 14 for CALC and 9 for SPILL. Unknown value
metadata is retained; rich-value parts with unsupported linked dependencies fail explicitly.
Explicit recalculation still requires locally supported functions.
ISO Strict and Transitional workbooks preserve cell values, shared strings and
currency formats, including namespace aliases and extension declarations. Unrecognized worksheets fail before output is written.
External workbook links retain their sheet names and saved cell caches, so offline
spreadsheet applications can recalculate dependent formulas after local edits.
What-if data tables retain their row and column input bindings through XLSX saves
and recalculate when scenario values change.
ISO date and time cells retain their values and date arithmetic in both Excel date systems.
Excel’s “Set precision as displayed” setting survives saves; recalculation uses
the rounded cell values for dependent formulas.
What-if data tables retain their row and column input bindings through XLSX saves
and recalculate when scenario values change.
Embedded ODF column charts retain worksheet data bindings, hierarchical categories,
titles, legends, gradient and bitmap fills, and linked or explicit axis number formats
when exported to XLSX. Percentage-stacked columns normalize each category to 100%
and retain percentage axis formats. Orthogonal double hatches with 0.76 mm spacing
retain their grid pattern, foreground color and transparent or solid background.
Embedded ODF line charts export with standard or percentage-stacked grouping,
live source ranges, colored lines and markers, and their original placement.
Percentage axes retain percent formats; standard lines use linked source formats,
including currency.
Other unsupported worksheet drawings fail with an unsupported-feature error instead
of saving a workbook that loses them.
Standard BIFF/XLS line-chart sheets retain their source ranges, titles, series markers,
tab order and visibility through XLSX saves. Standalone XLSX line-chart sheets using
absolute drawing anchors also survive saves. Other non-worksheet tabs and unsupported
charts reject export before producing output.
The same protection applies to extended (x14) data validation rules, including
approved-value lists and their stop messages.
Gnumeric list validations export as Excel dropdown choices, preserving explicit
message flags, titles and prompts, including disabled messages.
Named Excel tables and column formulas such as `SUM(PaidInvoices[Revenue])`
survive XLSX saves and recalculate when their source values change.
ODS database ranges export as named tables with their header labels and visibility
of filter buttons preserved. Saved ODS sort settings are omitted without reordering
cells. Unsupported database definitions fail explicitly.
XLSX saves retain pivot tables, shared caches, source ranges, field layouts and
refresh-on-open settings, so spreadsheet applications can refresh reports after
the source cells change.
Imported note rectangles, visibility, movement and protection flags survive text edits and XLSX
re-export when the note has an unambiguous cell identity. Non-printing notes retain
their print setting, and edits to that setting take effect on export. Other VML properties
remain subject to loss diagnostics. Self-contained Excel form controls retain their
captions, properties and worksheet anchors across XLSX saves, including VML-only
legacy buttons and sheets with editable notes. Controls requiring additional related resources remain
subject to loss diagnostics.
Formula exports preserve control characters and literal escape tokens in cells,
defined names, validation rules and conditional formatting.
Conditional styles projected through Gnumeric retain their Excel priorities and
stop-if-true flags when saved back to XLSX.
Imports resolve numbered external links to their declared workbook paths in cell,
shared, array and defined-name formulas. They do not fetch linked files;
recalculation uses only the explicit host resolver. Exports include numbered external-workbook relationships for live cell/range
references and local names that refer to them, including quoted sheet names.
Imported XLSX external-name definitions retain their workbook and sheet scope
when links are reordered, including case-insensitive name bindings. Names without
a retained definition still produce a loss warning. External cached data remains
separate from live host resolution.
Custom error caches use Gnumeric’s quoted error syntax; imports retain the stored
cache text, including its quotes, as Gnumeric does. Fixed and automatic row/column
sizing survives workbook and clipboard conversions, including best-fit columns.
Nonpositive row heights and column widths up to four points retain default
dimensions and their visibility/outline metadata, matching native import.
Repeated column records preserve earlier accepted widths and outlines; hidden
groups retain their adjacent collapsed summary markers. Repeated row records
preserve accepted heights and hidden state, while explicit outline resets apply
in native order. Row summary markers survive XLSX re-export at outline level zero.
Late worksheet defaults preserve heights already allocated by values, formulas,
visibility or outlines; empty rows use the final default. Repeated default-format
records are combined on export. Repeated cell coordinates update one cell in source order: blank records preserve prior values, explicit empty strings replace them, and value-only updates retain live formulas. Uncached replacement formulas retain the previous cached value and rich text while remaining dirty until recalculation. Missing inline-string payloads stay blank;
explicit empty payloads remain empty strings. Column-style inheritance uses a fixed index over XLSX’s 16,384 columns, preserving later range overrides without scanning every declaration for every cell. Newly imported cells inherit style zero when no cell, row or column style is supplied; repeated cell records retain earlier styling. Print margins retain full point
precision during import and cross-format conversion. Print copy counts survive
XLSX and BIFF transport and edits through `PrintInformation` `copies` metadata.
Fill patterns preserve stored colors, including inactive fills, and use native Excel fallbacks for Gnumeric patterns19–24. Invalid pattern values are rejected. Conditional fills retain both colors and absent properties without inventing defaults. Imported conditional rules and differential styles survive XLSX re-export as editable metadata, with stable style indexes; conditional evaluation and cross-format translation remain unsupported.
Sheet permissions use `view.protectedAllow`: boolean `objects`, `scenarios`,
`formatCells`, `formatColumns`, `formatRows`, `insertColumns`, `insertRows`,
`insertHyperlinks`, `deleteColumns`, `deleteRows`, `selectLockedCells`, `sort`,
`autoFilter`, `pivotTables`, and `selectUnlockedCells`. Both XLSX editions
translate these allow flags to OOXML protection flags and preserve edits.
Partial maps allow selection and deny other operations; imports use the document's
OOXML defaults. This does not add password verification or enforce editing restrictions.
Legacy worksheet password verifiers use `view.protectedPasswordHash`, an integer
from 0 to 65535; zero clears the verifier. These values survive XLSX and BIFF
conversion and edits. Modern protection metadata remains opaque; combining it
with a legacy verifier edit is rejected. This metadata is separate from file encryption.
Enhanced protected ranges retain their names, cell references, password algorithm
fields and Windows security descriptors through saves and unrelated cell edits.
Workbook structure, window and revision protection attributes also survive XLSX
roundtrips and edits through the retained `workbookProtection` metadata record.
Password algorithm fields are preserved opaquely; unknown attributes, children and
duplicate records still report loss warnings. BIFF workbook structure/window flags
and legacy password verifiers also convert to XLSX protection metadata; a zero
verifier clears the password. This preserves settings without password enforcement.
Self-contained DrawingML themes retain their colors, fonts and effect metadata
through XLSX roundtrips and edits. Themes requiring uncopied relationships or
foreign namespace content still report a loss warning.

```ts
import { createEngine } from "@poe-code/spreadsheet-engine";
import { readXlsx, probeXlsx, createXlsxWriter, createXlsxStreamWriter } from "@poe-code/xlsx-ast";

const engine = createEngine({ codecs: [{
  id: "xlsx", description: "XLSX workbook", extensions: ["xlsx"],
  probeContent: probeXlsx, probeSource: probeXlsx, contentProbe: true,
  read: readXlsx, readSource: readXlsx,
  readWorkbookSource: (source, context) => readXlsx(source, context, true),
  write: createXlsxWriter("2008"),
  writeStream: createXlsxStreamWriter("2008"),
  writeWorkbookSource: createXlsxStreamWriter("2008")
}] });
```

Supply explicit input/output streams and operation options to the engine, then
call `engine.dispose()` when finished. The existing XLSX format module provides
ssconvert service registration around these same functions. Both readers accept
retained range sources as well as byte arrays. Range input fetches ZIP metadata
and requested member data in chunks of at most 16 KiB, without copying the whole
compressed archive. XML decoding and parsing consume member chunks directly,
including UTF-8 and both UTF-16 byte orders, without full decoded byte/string
copies. Keep the source open until the operation settles. With engine `workingFiles`,
the directory and member indexes, shared strings, worksheet row XML, duplicate-cell
positions, shared-formula definitions, row/column metadata and captured default
heights use caller-backed scratch storage with bounded transfer windows and caches.
Cell ordinal and coordinate indexes each inherit safe-fs `IntegerTable`’s entry
limit and span all sheets; shared-string lookup and export coordinate indexes
inherit the same limit. These entry caches are separate from the caller’s
`workingFiles.cacheBytes` page budget and the 16 KiB record transfer windows. Cell
replay retains at most one immutable style with a serialized record of at most
16 KiB; larger styles are read from storage each time. Reused styles still charge
the full node, text and depth budgets on each workbook admission. Rows replay
through schema recognition and cell decoding in source order. Parts also
used as opaque metadata preserve that role's original XML. Individual rows,
strings, parser tokens and other metadata remain resident. Scalar conversions
replay stored cells in row-major order and row/column metadata in insertion order.
XLSX-to-text conversion keeps both cells and axes in caller storage. Formula
imports and explicit workbook SDK reads materialize them for the existing
evaluation path; XLSX, ODF and Gnumeric export currently materialize source axes.
Other metadata and global operations still need migration for full bounded conversion.
`readXlsx(input, context, true)` prefers a replayable source and returns a normal
workbook when formulas need evaluation. Without working storage, the convenience
reader retains the directory and XML trees.

`createXlsxStreamWriter` uses `workingFiles` to stage ZIP member payloads and
central records in the caller’s safe-fs. XML encoding and member compression
consume bounded chunks, followed by bounded archive output. The
format provider registers this path for both editions. Worksheet rows are staged
in caller storage before metadata serialization; row, worksheet and shared-string
XML containers stream without complete strings. Shared-string counts and IDs
use a caller-backed index with a fixed header cache; shared-string XML is staged
as IDs are assigned. Cell coordinates use an ordered caller-backed index;
row traversal avoids sorted cell copies, and style-region blanks are generated
from metadata templates. The writer also accepts replayable scalar `WorkbookSource`
cells, so plain CSV/text conversions can avoid full cell arrays. Formula-bearing
inputs and global transformations retain the workbook path. Individual cells/strings, style indexes and other
metadata still use in-memory representations. Hosts without
working storage and explicit `createXlsxWriter` calls retain buffered output.

For table import, `readCachedXlsx` accepts an admitted ZIP archive, its codec and
limits, a cancellation signal, and aggregate `work`/`retain` admission callbacks.
It returns stored values without parsing formulas, preserves ISO date strings and
declared dimensions, and exposes the workbook epoch and active sheet index.
Built-in number formats remain numeric IDs; custom formats remain strings.
Its UTF-8 XML parser starts before the member finishes decoding and closes the
producer on parse, cancellation or admission failure. It still returns resident
cells and retains parsed XML trees while extracting values.

This private workspace is shipped through the containing products. The full
`readXlsx` reader retains its Gnumeric compatibility profile and documented
fidelity limits.
