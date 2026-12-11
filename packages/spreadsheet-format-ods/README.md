# ODS spreadsheets

Add ODS reading and writing to a spreadsheet engine without installing
other file-format implementations. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts. Calc comparison, formula, top/bottom count and percent, and average conditions
retain disjoint ranges, blank targets and relative bases when exported to XLSX;
Statistical conditions share the population across disjoint ranges and preserve cutoff ties.
ODS imports keep repeated empty rows and inherited XML namespaces compact in temporary storage, while preserving styled blank ranges and cells at the end of a sheet.
Standard cell-style maps also retain comparison rules, inherited styles and repeated
cell ranges, with Calc extension rules taking precedence where their ranges overlap.
Applied styles resolve both stored and displayed names; unsupported conditional features produce loss diagnostics. Time values
import as numeric day fractions, including fractional seconds, negative durations,
durations longer than 24 hours and abbreviated forms such as `PT30M` or `P1DT2H`.
Days, hours, minutes and seconds have fixed meanings; calendar years and months
remain unsupported. Invalid duration text retains the cell's fallback text.
Date exports preserve abbreviated month and weekday names and two-digit years.
Explicit Hungarian, English (US/UK), and German date locales retain their language
through displayed text and XLSX formats; other explicit date locales are retained
but require a supported formatting profile to render.
Styled time exports preserve fractional seconds. Elapsed formats such as
`[hh]:mm:ss`, `[mm]:ss` and `[ss]` keep total hours, minutes and seconds
without wrapping. Values too large for finite
duration components remain numeric cells.
The time support includes valid forms that Gnumeric 1.12.61 imports as text
and preserves fractions that its ODS writer rounds. Named formulas
resolve base-sheet names without regard to case, including quoted names.
Iteration stays disabled unless explicitly enabled in the ODS file; XLSX exports
preserve that setting along with the iteration count and tolerance.
Number formats preserve percentage scaling, currency symbols, conditional
positive/negative sections, standard format colors and fractions when converting to XLSX.
ODS headers and footers keep their left, center and right text and dynamic sheet-name,
page-number and page-count fields when converting to XLSX. Hidden headers and footers stay blank.
Explicit print ranges become sheet-scoped print areas, including disjoint ranges,
quoted sheet names and blank selections outside populated cells. Sheet print flags
survive ODS round trips; PDF export excludes unselected sheets when at least one
sheet is selected, preserving Calc’s all-false fallback and all workbook data.
XLSX-to-ODS exports preserve multi-section number formats, including red
negatives, accounting formats and separate zero/text sections.
ODS exports retain scientific notation and mixed, improper and fixed-denominator
fraction formats as numeric cells. Numeric text-position offsets and explicit script
scales that the automatic-script model cannot represent produce an
`odf-text-position-loss` diagnostic; the original ODF styles remain retained.
Neutral `0% 100%` text remains supported.

```ts
import { createEngine } from "poe-code/ssconvert/core";
import { odsFormat } from "poe-code/ssconvert/formats/ods";

const engine = createEngine({ formats: [odsFormat] });
try {
  console.log(engine.listServices("read"));
  console.log(engine.listServices("write"));
} finally {
  await engine.dispose();
}
```

Retained range input avoids a complete compressed-archive copy. With engine
`workingFiles`, directory and member indexes spill through the caller's safe-fs
using a shared bounded page cache. Scalar imports stage cells and row/column
metadata in caller storage and replay them to source-capable exporters. Formula
and named-expression inputs retain normal workbook preparation. Nonrow XML, style catalogs,
decrypted members and formula workbooks remain resident; this is not yet a fully
bounded conversion pipeline.
Both exporters use working storage for compressed ZIP members and central records,
with incremental UTF-8 encoding, compression and archive output for unencrypted
XML members. XML byte-limit checks count bytes without encoding full containers. Buffered `createOdfWriter` calls
remain available. Rows, tables and the main document body stream through caller-backed staging
before style declarations are serialized. Engine-owned cell coordinates and row
boundaries use ordered storage indexes. Plain CSV/text conversions without global
evaluation replay cells into either ODF profile without a full cell array; style
names are reserved before rows are emitted. Low-level mutable workbook inputs
retain captured cell references and snapshots of streamed document metadata; engine-owned metadata avoids those extra snapshots. Generated cell-style keys, reserved names and XML also use working storage.
Generated row, column and region metadata XML, validations and database-range fragments also stage through bounded buffers. Retained definition identities, shape/name indexes and generated rich-text definitions also use working storage, with monotonic name allocation. The automatic-styles, style-definition, validation, named-expression and label-range containers stream. Individual cell strings, retained
style payloads and individual comparison strings, cell metadata and embedded binary resources remain resident. Retained validation/database XML, document metadata and embedded XML documents serialize incrementally, including long text and attributes. Encryption buffers, including wrapped
inner archives, still reside in memory; use an external safe-fs backend to keep
staged archive data outside the isolate.

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.

ODF XML input decodes directly from ZIP member chunks (at most 16 KiB), including UTF-8 and UTF-16. Probes retain only a short prefix and drain the member to validate its size and CRC. With working storage, raw and recognized row subtrees replay from canonical mixed-content records, preserving schema diagnostics, annotations, hyperlinks and nested row groups. Nonrow structure, styles, individual large rows/tokens and retained print-range XML still remain resident; encrypted members still use buffered decryption.
