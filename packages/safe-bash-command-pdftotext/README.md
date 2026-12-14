# `@poe-platform/safe-bash/commands/pdftotext`

`createPdftotextCommand(options?)` creates one command, `createPdftotextCommands(options?)` returns the command family, and `pdftotextCommands(options?)` registers it as a shell plugin. `PdftotextCommandsOptions` describes configuration; all three factories accept no arguments.

Extract structured, layout-preserving, raw, XHTML bounding-box, HTML metadata, or TSV text from PDF documents inside `safe-bash` virtual shells or directly from TypeScript. Page rotation applies to reading order, layout, word coordinates, and crop regions; bounding-box and TSV page headers retain the unrotated page size, matching Poppler.

Ordered text modes coalesce repeated text at the same position, including painted text repeated as a clipping mask. `-raw` preserves both source runs; standalone invisible OCR and clipping-only text remain extractable.

## Features

| Mode / Option | CLI Flag | Description |
| --- | --- | --- |
| Logical Reading Order | *(default)* | Sorts blocks and multi-column flows in the page's primary text direction (including RTL), separates flows rather than individual paragraphs with blank lines, rejoins hyphenated line wraps (`-remove-hyphens all`, the default; `soft` removes only soft hyphens, `none` preserves both), and emits page breaks (`\f`). |
| Physical Layout | `-layout` / `-fixed <pitch>` | Preserves narrow table columns, wide word gaps, multi-column horizontal alignment, and baseline vertical spacing. `-fixed` selects layout with indentation and column gaps measured in the supplied character pitch (points). |
| Raw Content Order | `-raw` | Emits text in PDF content-stream operator order. |
| XHTML Bounding Boxes | `-bbox` / `-bbox-layout` | Outputs `<doc>`, `<page>`, `<flow>`, `<block>`, `<line>`, and `<word>` coordinates scaled by `-r <dpi>`. |
| Poppler TSV | `-tsv` | Emits hierarchical `level`/`page_num`/`par_num`/`block_num`/`line_num`/`word_num` bounding boxes and confidences. `par_num` identifies the flow; `block_num` restarts within each flow. |
| HTML Metadata | `-htmlmeta` | Wraps extracted text in an HTML document with `<meta>` tags from `/Info`. |
| Crop Area & Ranges | `-f`/`-l`, `-x`/`-y`/`-W`/`-H` | Restricts extraction to specific page ranges and rectangular crop regions. |
| Line Endings & Page Breaks | `-eol unix\|dos\|mac`, `-nopgbrk` | Controls line terminator bytes and form-feed (`\f`) output. |
| PDF to HTML / XML (`pdftohtml`) | `pdftohtml -xml` / `-s file.pdf` | Emits a frameset (`name.html`), page index (`name_ind.html`) and flowing content (`names.html`) by default; `-noframes` writes one HTML file, positioned single-document HTML with `-s`, or Poppler `pdf2xml` XML with `-xml`. Page sizes, text boxes, reading order, and links follow page rotation. |

## Quick Start

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { pdftotextCommands } from "@poe-platform/safe-bash/commands/pdftotext";

const fs = createMemoryFuseFileSystem();
const shell = new Shell({ fs }).use(pdftotextCommands());

const result = await shell.exec("pdftotext -layout /report.pdf -");
console.log(result.stdout);
```

The workspace entrypoint exports `pdftotextCommands()` for plugin registration,
`createPdftotextCommands()` for the command collection, and
`createPdftotextCommand()` for a single command. Each accepts an optional
`PdftotextCommandsOptions` object; existing factory names remain available.

Configure `limits: { maxInputBytes: 16 * 1024 * 1024 }` to bound command input. `PdftotextLimits` is exported for typed configuration; omitted limits default to `Infinity`. Long-running command loops yield to timers and cancellation, including Workers with frozen clocks.

`pdftotext` uses retained reads and caller-backed staging for input and
line formatting. Stdout streams incrementally with backpressure, so commands
such as `pdftotext -layout report.pdf - | head -1` stop extraction early.
It supports page ranges, passwords, encodings,
line endings, crop regions, `-cropbox`, `-clip`, `-nodiag`, `-urls` and `-htmlmeta`; file publication is atomic. Scratch lives in
`TMPDIR` (or `/tmp`) on the supplied filesystem. Use an external backend for
large spills. Both commands share the caller’s `memoryBudget` for retained input,
indexes, page/font resources, images and output staging. Reservations retire with
their page, image or invocation, including cancellation and output failures. The
shell’s `maxMemoryBytes` controls this shared working-memory allowance. URL appendices search staged page text and deduplicate links on
caller storage. Crop selection stages whole words and preserves their original
paragraph grouping. `-cropbox` applies to bounding-box and TSV output; ordinary
text retains words outside CropBox. `-raw -tsv` streams its page rows with the same retained
input, content evaluation, encoding and publication path. `-raw -bbox` and
`-raw -bbox-layout` keep word text and block/line geometry in caller-backed
records and stream XHTML, including crop selection. Page evaluation also
retains admitted rendering resources. Late extraction errors can follow partial
stdout; named output files are replaced only after extraction succeeds.

The `pdftotext -enc ASCII7` option transliterates symbols such as `©`, `•`, `½` and `æ` to `(c)`, `*`, `1/2` and `ae`. `-enc Latin1` writes ISO-8859-1 bytes, substitutes `•` with `·` and `™` with `TM`; `-enc UTF-16` writes UTF-16 big-endian bytes without a BOM. File output and stdout use the same encoding.

`pdftohtml` preserves mixed font families, sizes, styles and colours as separate positioned HTML/XML text runs with their own bounds and links, including changes within a word. XML output appends `.xml` to an explicit output name unless it already ends in `.xml`: `result.html` becomes `result.html.xml`, with images named `result.html-<page>_<image>.png`. XML output omits characters forbidden by XML 1.0 in text and attributes while preserving valid Unicode and tab, LF and CR whitespace. It preserves literal runs of spaces in XML and uses nonbreaking spaces to preserve them in HTML. It respects PDF copy permissions unless `-nodrm` or a valid owner password via `-opw` is supplied. `-upw` authenticates only as the user, even when the user and owner passwords are identical; when both options are present, owner authentication is tried first, then user authentication. Invisible and clipping-only text is omitted unless `-hidden` is supplied. Use `-wbt <percent>` to set the gap that inserts a word space, as a percentage of text height (default 10). It scales page and text coordinates and image dimensions by 1.5 by default, matching Poppler; use `-zoom 1` for unscaled PDF coordinates. Page dimensions are truncated to whole numbers after scaling, so A4 pages report 892 × 1262 at the default zoom and 595 × 841 at zoom 1. XML font families omit style suffixes by default; use `-fontfullname` to preserve full font names. XML text coordinates are integers by default; `-noroundcoord` emits six decimal places. XML and flowing HTML write extracted images beside the output, named `<base>-<page>_<image>.png` (or `.jpg`), with relative image references. Positioned HTML preserves vector graphics and images in one nontext page background named `<base><page padded to three digits>.png` (or `.jpg`), keeping text selectable without painting it twice. Backgrounds follow page rotation, page selection and zoom; `-i` omits them. HTML content includes author, keywords, creation date and subject metadata, with numeric page links such as `#2`; existing `#page2` links also resolve. Single-document mode (`-s`) writes `<base>-html.html` and an empty `<base>s.html` companion; with `-noframes` it writes `<base>.html`. Positioned HTML (`-c` and `-s`) preserves text sizes, font families, bold/italic styles and colours, using pixel coordinates and nonwrapping lines. Complex mode (`-c`) writes a frameset, a page index and a positioned HTML file per selected page, plus a linked `<base>-outline.html` when the document has an outline. Outline nesting and valid page destinations are preserved; informational headings remain unlinked. `-noframes` combines them into one HTML file. In complex mode, `-stdout` still writes files and stdout reports `Page-N` progress (suppressed by `-q`). Other stdout output (`-stdout` or `-`) writes markup to stdout and referenced images beside the output base (the input base by default); use `-dataurls` to embed the images or `-i` to omit them.

Output parent directories must already exist. Only input file operands count as file reads; existing output files and filenames matching option values are not preloaded.

Malformed page content makes commands return status 1 with a PDF diagnostic naming the command and input, before publishing staged output files. Cancellation and resource-limit failures remain separate errors. The buffered APIs (`extractPdfToTextBytes`, `runPdftotextCli`, `runPdftohtmlCli` and `runPdftohtmlCliSync`) can throw `PdfError` while extracting page content; async calls reject with the same typed error as synchronous calls. Callers should handle `E_PARSE` and `E_CAPABILITY` without swallowing cancellation, resource limits or unrelated exceptions.
