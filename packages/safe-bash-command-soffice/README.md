# `@poe-platform/safe-bash/commands/soffice`

`createSofficeCommand(options?)` creates one command, `createSofficeCommands(options?)` returns the command family, and `sofficeCommands(options?)` registers it as a shell plugin. `SofficeCommandsOptions` describes configuration; all three factories accept no arguments. `SofficeLimits` configures cumulative `maxInputBytes`, `maxOutputBytes`, and `maxArgumentBytes` through `options.limits`; omitted limits default to `Infinity`. Asynchronous execution yields between bounded work batches and honors cancellation.

Headless LibreOffice (`soffice` / `libreoffice`) conversion command for `safe-bash` virtual shells and TypeScript, rendering `.docx`, `.odt`, `.ods`, `.odp`, `.xlsx`, `.pptx`, `.csv`, `.html`, `.md`, and `.txt` documents to styled multi-page PDFs (and converting spreadsheets to `.xlsx`, `.csv`, `.txt`, `.html`, and documents to `.txt`, `.html`, `.md`) via `@poe-code/pdf-ast`.

## Features

| Conversion Route | Filter / CLI Example | Description |
| --- | --- | --- |
| Writer -> PDF | `soffice --headless --convert-to pdf:writer_pdf_Export report.docx` | Renders DOCX/HTML/Markdown/TXT headings, paragraphs, lists, and tables into paginated PDFs. |
| Calc -> PDF | `soffice --headless --convert-to pdf:calc_pdf_Export finance.xlsx` | Renders ODS/XLSX worksheets with cell coordinates, multiline text, shrink-to-fit text, fonts, borders, colors and print settings. Explicit ODS print ranges select only the requested cells, including blank areas and multiple ranges, while preserving headers and footers. ODS conditional formats preserve statistical count/percent and average number formats, including ties and disjoint ranges; unsupported rules fail PDF export. Conditional formats, including two- and three-stop color scales with minimum, maximum, number, percent, percentile and formula thresholds, and sheet headers survive export. ODS PDF and CSV exports refresh arithmetic formulas from current inputs while preserving cached function results that depend on Calc semantics. ODS page numbers honor explicit starts and continuation across worksheets while page counts remain physical counts. Standalone ODS/XLSX worksheet photos fail PDF export explicitly without replacing the destination. ODS ellipses retain their position, size, inherited outline, linear gradient fill and print visibility. Embedded pie charts, including ODS bar-of-pie charts, and ODS/XLSX line charts retain their sheet placement across pages. XLSX chart backgrounds preserve solid colors and linear gradients independently of transparent or solid plot areas. XLSX chart series and legend swatches preserve workbook theme colors, explicit RGB overrides and luminance, saturation, tint and shade transforms. XLSX standard line charts use current worksheet values and labels, preserve blank-point gaps, series order, circle/square/diamond markers, titles, legends and solid plot backgrounds; stacked and smoothed lines fail explicitly. ODS bar and line value axes preserve source-linked or explicit number formats, including currency grouping and accounting zeros. ODS XY scatter charts with square markers preserve numeric X domains, scientific or source-linked axis formats, and page clipping. XLSX straight-line XY scatter charts preserve numeric cell references, circle or square markers, formula-referenced titles, grids and cell anchors without relying on chart caches. Scatter trendlines retain linear, polynomial and moving-average curves, named legends, equations and R-squared, recalculated from sheet values with stored degree, intercept, period and extrapolation settings. ODS percentage-stacked area charts normalize each category to 100%, retain filled bands and reversed legends, and preserve cell anchors across printed pages. Filtered and hidden rows stay out of the printed sheet; chart visibility follows its hidden-cell setting. CSV worksheets use tabular PDFs. XLSX dates, times, and numbers retain their cell display formats. XLSX top/bottom count and percentage rules include ties and use current numeric values across their ranges; above/below-average rules support equality. Unsupported statistical variants (including standard-deviation rules) fail PDF export without replacing the destination. XLSX contains-text conditional rules use case-insensitive matching. Expression rules evaluate relative references and ROW()/COLUMN() at each target cell, preserving fill and number-format priority and stop-if-true behavior. |
| Impress -> PDF | `soffice --headless --convert-to pdf:impress_pdf_Export deck.pptx` | Preserves PPTX slide order, declared page dimensions, and PNG/JPEG picture placement without adding headers. |
| Calc -> CSV (StarCalc) | `soffice --headless --convert-to "csv:Text - txt - csv (StarCalc):59,34,76,1" book.xlsx` | Exports XLSX/ODS worksheets to CSV with configurable field separator, quote character, quoting, and charset (`76` UTF-8, `1` Windows-1252, `12` ISO-8859-1, `65535` UTF-16LE with BOM). Set CSV option 10 to `true` to export XLSX cell formulas (including the leading `=`) instead of cached results. The four-token filter form and token 7 `true` quote text cells while leaving numbers, dates, and booleans bare; no options, three tokens, or token 7 `false` quote only when needed. XLSX CSV exports pad trailing empty cells to the worksheet width and render General numbers with LibreOffice precision and notation, including cached formula results. Plain XLSX-to-CSV exports use standard en-US cell types (percentages, dates, and times), retaining ISO dates. HTML and CSV with filter options preserve custom display formats unless CSV option 9 is `false`. Displayed numbers in HTML, PDF, and CSV use Calc decimal rounding: `1.005` displays as `1.01` at two places. |
| PDF -> DOCX / XLSX / CSV / HTML / PNG / TXT | `soffice --headless --convert-to docx document.pdf` | Converts PDFs into DOCX, XLSX, CSV, HTML, PNG, or TXT and supports `soffice --cat` / `libreoffice` alias. |

XLSX HTML exports include every worksheet in workbook order, with an Overview index and named sheet headings. XLSX PDF exports start each worksheet on a new page and preserve the appearance of cells with internal or external hyperlinks without fetching their targets. ODS polygons (including cell-anchored polygons) and XLSX DrawingML shapes, including text boxes, are unsupported for PDF export: conversion fails explicitly without creating or replacing the output.

HTML/HTM inputs parse headings, paragraphs, lists, and tables and decode HTML entities
for TXT, PDF, DOCX, and `--cat` output. Scripts, styles, and document metadata are omitted.
Asynchronous DOCX conversion preserves bullet and decimal list markers in TXT and PDF,
and emits nested HTML lists with their starting numbers. DOCX HTML exports preserve
inline bold and italic text in paragraphs, headings, lists, and tables.
DOCX PDF exports preserve inline bold and italic runs in paragraphs, headings, and lists, plus empty paragraphs, explicit page breaks, paragraph page-break-before settings, and embedded PNG/JPEG images in document order. Single-section DOCX exports honor explicit page width and height, with Letter defaults when absent. Image-bearing tables render as ordered paragraphs and pictures; basic text-only tables retain their grid. Pictures retain their declared size, including fractional-point dimensions, with proportional fitting to the content width. Invalid page or picture dimensions and invalid referenced images fail conversion without replacing an existing PDF.
DOCX TXT exports and `--cat` output include the UTF-8 BOM used by LibreOffice.
Explicit `txt:Text` exports from HTML/HTM, ODT, RTF, TXT, and Markdown also include this signature.
TXT and Markdown inputs also produce valid DOCX archives; CSV and XLSX inputs produce DOCX tables.
Tabular text (comma- or tab-separated), Markdown pipe tables, and HTML/HTM tables
export to real XLSX workbooks or CSV with StarCalc filter options. Markdown alignment
rows and prose outside tables are omitted; multiple tables are concatenated in source
order into one worksheet. HTML without tables exports visible blocks as one column.

HTML `<pre>` blocks preserve spaces and line breaks in `--cat`, TXT, and PDF output.

RTF input omits nested metadata groups and preserves paragraph breaks, line breaks, tabs, and escaped text. `--cat` keeps group state and trimmed paragraphs in caller backing, including arbitrarily long paragraphs and deep nested groups.

CSV input preserves quoted commas, escaped quotes, and embedded newlines. CSV, TSV, and TXT imports name their XLSX worksheet after the source filename without its extension. CSV-to-XLSX imports unquoted decimal and scientific numbers as numeric cells, preserving quoted numbers as text; fields of 4096 characters or more remain text. CSV-to-XLSX imports valid `yyyy-mm-dd` dates from 1900 onward as numeric date cells with matching display formatting; invalid and ambiguous date strings remain text. Fields beginning with `=` become formula cells, with cached results from the spreadsheet engine. CSV formula evaluation builds a workbook model only for inputs containing formulas; expressions unsupported by the engine are preserved without cached results for recalculation in Excel. Binary XLS inputs use the spreadsheet reader for conversion and `--cat`, preserving typed cells, formulas, and worksheets through XLSX before export. Invalid or unsupported XLS inputs fail without publishing output. BIFF8 standard line-chart sheets survive XLSX export with their title, source ranges, series, tab order and visibility; visible chart tabs print as a separate PDF page. Unsupported BIFF charts still fail explicitly without creating or replacing output. XLS workbooks with embedded ActiveX controls fail XLSX/PDF conversion without creating or replacing output; CSV remains cell-only. XLS import requires the asynchronous API and currently buffers the workbook. XLSX-to-XLSX conversion preserves worksheets, sheet names, numeric cells, formulas and date formatting. XLSX input calculates formulas with missing cached results before export, including shared formulas and references to other worksheets; supplied caches (including zero, false and empty strings) remain unchanged. Formula-bearing XLSX inputs use a workbook model for calculation, including on the streaming filesystem route. XLS-to-XLSX and PDF exports refresh supported arithmetic and WEEKNUM formulas with standard Sunday/Monday modes from current inputs, including formulas marked dirty. ODS-to-XLSX conversion preserves typed cells, sheet names and column positions; ODS-to-CSV exports the active worksheet and preserves explicit line breaks. XLS and XLSX PDF exports omit unused sheets while retaining drawings, printable cell formatting, and valid explicit print areas. Explicit cell URL hyperlinks remain clickable in PDF output without changing their labels or formatting; literal URL text does not create a link. Invalid print-area names such as `#REF!` do not add blank pages. ODS PDF and CSV exports refresh arithmetic formulas with local cell or column-label references and calculate missing results with the shared formula engine. Cached functions, named expressions, external references, and array formulas keep their supplied results to preserve Calc-specific semantics and date epochs. LibreOffice text-contains conditional rules retain their cell colors, and dynamic header/footer dates and times use the print time while fixed fields keep their saved text. For XLSX and ODS CSV exports, StarCalc filter token 9 (`save-as-shown`) selects displayed formatting when true or standard numeric, date, time, and percentage values when false, including fractional seconds. For XLSX and ODS CSV exports, StarCalc filter token 12 selects worksheets: `-1` exports all sheets and a positive number exports that one-based sheet, each named `<book>-<sheet>.csv`; omitted or zero keeps the default single-file export. These routes use the shared spreadsheet engine and independently selectable format modules. With a streaming filesystem, ODS-to-CSV/XLSX/PDF uses retained input ranges, caller-backed engine storage and staged output writes; its ODS parser still constructs the complete workbook model. `-convert-to` and `-outdir` are accepted alongside their double-dash forms, including `=value`. Compatibility options `--infilter`, `--pidfile`, and `--language` consume their values but do not configure conversion. PPTX and ODP presentations also export to HTML and DOCX with headings and paragraphs. `--cat` extracts readable text from XLSX and PPTX archives; CSV remains source text. Malformed ZIP inputs return an error diagnostic.

## Quick Start

```ts
import { Shell, createMemoryFileSystem } from "@poe-platform/safe-bash";
import { sofficeCommands } from "@poe-platform/safe-bash/commands/soffice";

const fs = createMemoryFileSystem();
const shell = new Shell({ fs }).use(sofficeCommands());

await shell.exec("soffice --headless --convert-to pdf --outdir /out /report.docx");
```

The workspace entrypoint exports `sofficeCommands()` for plugin registration,
`createSofficeCommands()` for the command collection, and
`createSofficeCommand()` for a single command. Each accepts an optional
`SofficeCommandsOptions` object; existing factory names remain available.

`runSofficeFileCli(args, { filesystem, stdout, stderr, cwd, signal, limits })`
shares the command's file authority, budgets and output lifecycle. Plain-text, RTF, DOCX, PPTX, XLSX and OpenDocument (ODT/ODS/ODP) `--cat`
(including CSV and Markdown source text) snapshots inputs in caller-backed storage,
then streams UTF-8 output with backpressure. It admits cumulative input/output limits
before publishing stdout and cleans up backing on cancellation or sink failure.
Plain-text and Markdown HTML/DOCX/PDF output, Markdown-to-text, plain-text copies, and
RTF-to-text/HTML/DOCX/PDF and OpenDocument-to-text/HTML/DOCX/PDF conversion, plus DOCX-to-text/HTML/DOCX/PDF, PPTX-to-text/HTML/DOCX/PDF, XLSX/CSV-to-text/HTML/DOCX/PDF/CSV/XLSX and plain-text/Markdown-to-CSV/XLSX, also retain intermediates in caller
storage and publish output through guarded staging. Existing file identity, hard links,
symlinks and permissions are preserved. Later input operands can reuse earlier generated
outputs. Text PDF conversion retains word wrapping and page content in caller storage,
including page-range and PDF-version filters. DOCX PDF images keep encoded media and decoded PNG pixels in caller storage, preserving JPEG colors and PNG transparency. PPTX PDF retains declared slide dimensions, positioned text boxes, images and tables in caller storage. Missing referenced slides or images and malformed conversions fail without replacing existing output. Large inputs require an external safe-fs backend; other conversion routes and
filesystems without the required retained capabilities still use buffered adapters.

For direct TypeScript conversion, use `await runSofficeCli(args, files, cwd,
{ signal })`. Failed ODS conversion preserves an existing destination. The
synchronous helper retains its synchronous routes and reports an error for
ODS-to-CSV/XLSX/PDF conversion and explicit CSV sheet selection; use the async API for those conversions. XLSX PDF layout and charts also require the async API; the synchronous helper retains its basic table rendering.

Unsupported output formats or conversion routes fail with `Error: no export filter` and a nonzero exit status before creating or replacing output files. ODS, XLS, and FODS output are unsupported; PNG output is supported only for PDF inputs.

Source paths and `--outdir` resolve relative to the working directory, including
`.` and `..`. Shell commands charge each loaded source once to the cumulative
input budget; option values and existing destinations do not count as inputs.

Use `--` before filenames beginning with a dash, for example
`soffice --convert-to txt -- -report.csv`. All following arguments are input paths.
