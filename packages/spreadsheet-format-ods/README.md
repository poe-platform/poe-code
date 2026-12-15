# ODS Spreadsheets

Exchange OpenDocument spreadsheets with the rest of your workbook workflow. The ODS module reads and writes supported cells, formulas, formatting, and metadata through Spreadsheet Engine.

Scalar Excel powers export as standard OpenFormula, including live cell references,
negative odd roots, and Excel’s zero-base and overflow errors.
Excel `SIN`, `COS`, `TAN`, `ASIN`, `ACOS`, `ATAN`, `SINH`, `COSH`, and `TANH`
also export as live OpenFormula expressions,
including numeric text and Excel’s distinction between padded and unpadded dates.

Use it when one user supplies an ODS file and another needs a different spreadsheet format, or when edits must be saved back to ODS. The shared model lets the same transformation work on either side of that exchange.

```mermaid
flowchart LR
    Need["ODS workbook from a user"] --> Work["Read and apply shared workbook operations"]
    Work --> Result["Save supported content as ODS<br/>or another chosen format"]
```

## Get started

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

## Usage notes

Add ODS reading and writing to a spreadsheet engine without installing
other file-format implementations. The module uses the shared spreadsheet AST
and explicit resource, cancellation and host-capability contracts. Calc comparison, formula, top/bottom count and percent, and average conditions
retain disjoint ranges, blank targets and relative bases when exported to XLSX;
Statistical conditions share the population across disjoint ranges and preserve cutoff ties.
ODS imports keep repeated empty rows and inherited XML namespaces compact in temporary storage, while preserving styled blank ranges and cells at the end of a sheet.
Standard cell-style maps also retain comparison rules, inherited styles and repeated
cell ranges, with Calc extension rules taking precedence where their ranges overlap.
Direct XLSX exports preserve supported comparison and formula conditions, their
bold/color differential fonts and solid fills, sparse blank targets and relative formula bases.
Unsupported XLSX rules or cumulative overlapping differential styles reject the
conversion before replacing an existing output.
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
Frozen rows and columns, zoom and gridline visibility survive ODS and XLSX
conversion for each sheet, while unrelated ODS view settings remain intact.
Precision as displayed also survives ODS import and export, so dependent formulas
keep using rounded cell values when that workbook setting is enabled.
Number formats preserve percentage scaling, currency symbols, conditional
positive/negative sections, standard format colors and fractions when converting to XLSX.
ODS headers and footers keep their left, center and right text and dynamic sheet-name,
page-number and page-count fields when converting to XLSX. Hidden headers and footers stay blank.
Explicit print ranges become sheet-scoped print areas, including disjoint ranges,
quoted sheet names and blank selections outside populated cells. Sheet print flags
survive ODS round trips; PDF export excludes unselected sheets when at least one
sheet is selected, preserving Calc’s all-false fallback and all workbook data.
XLSX-to-ODS exports preserve multi-section number formats, including red
negatives, accounting formats and separate zero/text sections. Whole-number validation
keeps its ranges, formula bounds, blank-cell policy and enabled or disabled messages;
unsupported XLSX validation rules fail explicitly instead of disappearing.
ODS exports retain scientific notation and mixed, improper and fixed-denominator
fraction formats as numeric cells. Numeric text-position offsets and explicit script
scales that the automatic-script model cannot represent produce an
`odf-text-position-loss` diagnostic; the original ODF styles remain retained.
Neutral `0% 100%` text remains supported.

XLSX `MMULT` formulas export as standard OpenFormula matrix products with guards
for numeric members and typed errors, including nested products and transposes.
Existing native ODF matrix formulas retain their own coercion rules.

XLSX `INDIRECT` formulas export with the standard OpenFormula name, preserving
reference strings, quoted Unicode sheet names, and A1/R1C1 style. An explicitly
empty Excel style argument exports as `FALSE()` to retain R1C1 behavior; an empty
native style exports as `TRUE()` to retain A1 behavior in Calc.

XLSX `COUNT` and `AVERAGE` export as standard OpenFormula expressions, preserving
Excel's ignored invalid direct text in `COUNT` and intermediate sum overflow in
`AVERAGE`. Native ODS aggregates retain their own behavior.

XLSX `DMIN`, `DMAX` and `DAVERAGE` export as standard OpenFormula expressions.
Empty numeric selections retain Excel's `0`, `0`, and `#DIV/0!` results, and
selected cell errors still propagate. Native Gnumeric database calls retain
their separate empty-selection behavior.

XLSX `CELL` queries for `address`, `row`, `col`, `type` and `contents` with
literal query strings and explicit cell or range references export as standard
OpenFormula. Contents propagate errors and return numeric zero for empty
references, including in Gnumeric, whose native `CELL` returns blank. Safe and
Gnumeric retain Boolean contents; LibreOffice coerces them to numbers, as it
does for the original XLSX. Range queries use the first cell. Other query modes,
computed queries and indirect or omitted references retain their explicit
extension names.

SUMPRODUCT exports use standard OpenFormula for numeric ranges, array arithmetic
and nested TRANSPOSE. Source formulas keep Boolean inputs as zero, preserve
errors, and remain responsive to changed inputs. ODS-native SUMPRODUCT retains
its Boolean-to-number behavior.

Compose additional format modules explicitly to convert between file types.
Existing ssconvert service IDs, supported profiles and documented fidelity limits
remain unchanged. This private workspace is shipped through the containing
products, not as a separate npm publication.

ODF XML input decodes directly from ZIP member chunks (at most 16 KiB), including UTF-8 and UTF-16. Probes retain only a short prefix and drain the member to validate its size and CRC. With working storage, raw and recognized row subtrees replay from canonical mixed-content records, preserving schema diagnostics, annotations, hyperlinks and nested row groups. Nonrow structure, styles, individual large rows/tokens and retained print-range XML still remain resident; encrypted members still use buffered decryption.
