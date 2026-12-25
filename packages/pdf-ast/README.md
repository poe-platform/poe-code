# PDF AST

Make a PDF useful beyond opening it in a viewer. PDF AST lets an application extract text and tables, fill forms, combine pages, render previews, or create and edit a document through one TypeScript model. Set `includeNames: true` when copying pages to retain catalog name trees, including named destinations and JavaScript entries. Duplicate names keep the first source value; destinations follow the copied pages and scripts remain unexecuted data.

Use it in a document workflow that needs both an answer from the file and a revised file to hand back: inspect a form, fill supported fields, then render the result for review. Buffered APIs suit simpler in-memory work; retained sources and caller-backed storage support workflows that need explicit ownership of larger data. `javaScripts({ firstPage, lastPage })` selects page and annotation actions with inclusive, one-based bounds while retaining document, name-tree, and field actions; omitted bounds include all pages. Script `contents()` yields bounded UTF-8 chunks, decoding PDFDocEncoding and BOM-marked Unicode identically for strings and streams without executing the script.

Redaction operates on supported content structures and saves a rewritten file; previewing a black rectangle alone is not the redaction operation. The content, rendering, and memory limits below remain part of choosing the right API.

```mermaid
flowchart LR
    PDF["PDF received by the application"] --> Model["Inspect its document model"]
    Model --> Extract["Text and tables for downstream work"]
    Model --> Edit["Fill forms or edit pages"]
    Edit --> Save["Revised PDF for the recipient"]
    Model --> Preview["Rendered pages for visual review"]
```

## Quick Start

```typescript
import { PdfDocument, rgb } from "@poe-code/pdf-ast";

// 1. Create a document and draw content
const doc = PdfDocument.create();
doc.setTitle("Architecture Report");

const page = doc.addPage([612, 792]);
page.drawRect({ x: 48, y: 720, width: 516, height: 36, fill: rgb(0.1, 0.2, 0.45) });
page.drawText("SYSTEM ARCHITECTURE", {
  x: 64,
  y: 732,
  size: 18,
  font: "Helvetica-Bold",
  color: rgb(1, 1, 1)
});
page.drawText("Secret Token: 12345-ABCD", { x: 64, y: 680, size: 12, font: "Helvetica" });

// 2. Redact sensitive regions directly from the content stream AST
page.redact([[60, 670, 320, 700]], { replacementText: "[REDACTED]" });

// 3. Extract text, semantic AST, or render to PNG
const text = doc.extractText({ mode: "logical" });
const pngBytes = page.renderToPng({ scale: 1.5 });
const pdfBytes = doc.save({ normalizeContent: true });
```

Metadata and form strings use PDFDocEncoding where possible and UTF-16BE
otherwise, preserving Unicode characters through editing and saving.
Text fields and list boxes preserve horizontal composite font CMaps, Type3
encodings, and embedded simple-font encodings when generating appearances.
The selected font must represent the requested text; missing characters are
reported rather than silently omitted. Font parsing and inverse mappings share
the caller's memory budget.
Plain-text form updates replace `/V` and remove optional rich-text `/RV`,
including same-value updates, while preserving field flags and generated appearances.
Retained FDF imports preserve `/RV` alongside `/V`; retained form updates accept
`richValue` to carry that markup through filling.

For custom fonts embedded with `doc.embedFont(bytes)`, `page.drawText()` rejects
characters missing from the font with `PdfError` code `E_CAPABILITY`, naming the
character and Unicode codepoint. The whole run is checked before page content,
font resources or allocation accounting change; use a font that covers your text.

When preserving the catalog, repeated tagged pages get separate structure branches,
ParentTree keys, and annotation references. Unsupported duplicate relationships
raise `E_CAPABILITY` before output is produced. Repeated pages also get independent
article beads and threads, retaining source reading order and article metadata. Page selection removes article beads
for omitted pages and drops empty articles, while preserving article reading order
and metadata independently of the output page order.

After `page.redact()`, saving rewrites the file and removes unreachable objects,
including obsolete content streams and discarded image/Form resources. Affected
marked-content spans lose their `ActualText` replacement text, and unused named
property dictionaries are removed. Untouched spans keep their accessibility text.
Redaction edits individual Form occurrences, including nested and transformed
Forms, so uncovered text and graphics remain and shared occurrences stay intact.
Unsupported text structures and exceeded editing budgets raise an error.
This also applies when `incremental: true` is requested, since previous revisions would
retain the removed content. Content still used on other pages remains intact;
redact each occurrence that needs removal.

Text, paths, and stencil images preserve shading and tiling pattern fills in
bitmap and SVG output, including uncolored tiles and transformed Forms.
Text patterns follow glyph contours while preserving text clipping and strokes.
Stencil images' transformed alpha masks are available as `clipImages` on
display-list paints; source image extraction remains independent of painting.
ExtGState soft masks and Form group opacity apply to bitmap and SVG output;
SVG rasterizes soft masks at the export scale. Non-isolated Forms blend their
contents against the page backdrop, then apply group opacity and masks once.
Separate group alpha prevents the copied backdrop from being painted twice,
including on partially transparent pages. SVG uses a raster fallback for pages
whose non-isolated groups need this backdrop or use knockout; other pages keep
Forms as vectors. Knockout groups remove earlier siblings by object shape,
independently of constant opacity and graphics-state soft masks.
The viewer background stays outside page blend calculations in bitmap and SVG.

`resolveRetainedFont(document, storage, resources, name, options)` resolves one
font through retained object reads. With `resourceStorage`, TrueType programs,
name offsets and glyph point scratch use caller backing. Table and character
lookups read bounded ranges; simple and compound glyph segments stream into
caller-backed paths, including patterned fills and text clips. Path blocks reserve
only their populated records, so dense text previews do not pay a full block for
each short glyph outline. Glyph scratch is
reused after iteration, and cancellation and backend errors retain their identity.
CFF and OpenType CFF programs also use caller-backed source views, bounded
INDEX/DICT readers and operand pages. Native charstring repairs execute in glyph
order against a caller-backed copy, preserving the original source and metadata.
Type 1 programs use caller-backed token spans, decrypted programs, glyph/name records,
encodings and subroutine return frames. Conversion and Unicode lookup retain bounded
caches; binary, hex, PFB and CID-keyed containers share this path. `maxWorkingBytes`,
`maxStagingBytes`, `onAllocation` and cancellation apply to this font operation.
The returned font belongs to the caller; this does not account for the document's
separate parser/decoder state or qualify aggregate Worker memory usage.

## Feature Index

| Capability               | Entry Point                                                                                                                       | Description                                                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create & Load PDFs       | `PdfDocument.create()`, `PdfDocument.load(bytes)`                                                                                 | Parse PDF 1.0–2.0 documents (`xref` tables, XRef streams, `/ObjStm`, `/Prev` revisions, damaged `startxref` repair, recoverable truncated Flate streams)                                                                                                                |
| Page Drawing Canvas      | `page.drawText()`, `page.drawRect()`, `page.drawPath()`, `page.drawImage()`                                                       | Draw styled text, vector graphics, and raw RGB/RGBA bitmaps and embedded PNG images with transparency, including Adam7 PNGs                                                                                                                                                                                    |
| Content-Stream Redaction | `page.redact(regions, options)`                                                                                                   | Physically strip glyphs and vector paths intersecting redaction boxes and paint replacement labels                                                                                                                                                                      |
| Text & Table Extraction  | `doc.extractText()`, `doc.extractTables()`, `doc.toSemanticAst()`                                                                 | Spatial reading-order clustering (`logical`, `layout`, `raw`, `bbox`), table recovery, and semantic AST conversion preserving numbered list starts, restarts, and URI links over visible paragraph and heading text                                                     |
| Page Merging & Forms     | `doc.copyPagesFrom()`, `doc.getFormFields()`, `doc.setFormField()`                                                                | Deep-clone pages across PDFs and inspect or fill `AcroForm` fields                                                                                                                                                                                                      |
| Form Data & Flattening   | `parseFormDataBytes()`, `flattenDocumentFormFields()`                                                                             | Parse FDF, XFDF (including namespace-prefixed elements), and `dump_data_fields` stanzas; FDF strings/arrays and XFDF values stay in string arrays so commas and spaces remain literal; bake widget appearances as resource-isolated Forms without rewriting their bytes |
| Image Extraction         | `extractDocumentImages(doc.cos, options)`                                                                                         | Extract XObject, nested Form XObject, and inline images with CTM PPI, `/SMask` alpha, `/ImageMask` stencils, and PDF.js JPEG/JBIG2/JPEG 2000 decoding                                                                                                                   |
| Security & Encryption    | `doc.save({ encrypt })`, `PdfDocument.load(bytes, { password, encryptionKey })`                                                                  | Read Standard Security Handler `R2`–`R6`; inspect authenticated password matches, recovered user password, permission mask and ciphers with `getPdfEncryptionInfo(doc.cos.encryption)`; write fresh AES-256 `R6`, AES-128 `R4`, or RC4 `R2`/`R3` encryption; accept Unicode or raw byte passwords and explicit file keys                        |
| Raster & Vector Export   | `renderPdfPageToBitmap()`, `encodePng()`, `encodeJpeg()`, `encodePpm()`, `encodePgm()`, `encodePbm()`, `renderDisplayListToSvg()` | Paint text, images, and paths in PDF content order with curved/even-odd path clips and glyph clipping for text modes 4–7; export PNG, JPEG, PPM/PGM/PBM, and SVG with a pure-TypeScript rasterizer                                                                      |

## Integration notes

Page assembly (including `copyPagesFrom`) rejects XFA forms with `E_CAPABILITY`
before producing output. Callers assembling only rendered pages can explicitly set
`omitXfa: true` on `copyPagesFromSteps` or retained page copying to omit the forms.
Catalog-preserving page extraction retains the original
XFA packets alongside the selected static pages; it does not remap dynamic XFA layouts.
Ordinary document rewrites and rotations remain available. When combining layered
PDFs, page assembly preserves each source's default visibility and keeps
same-named layers distinct. Alternate configurations change only their source's
layers. Merges reject usage applications, non-View configuration intents, and
ambiguous defaults rather than silently change the appearance.

For larger files, `PdfFileSource.open(fs, path)` and `PdfRetainedDocument` use
retained input and caller-owned working storage. Sources and indexes inherit
SafeFS's `defaultStorageCacheBytes` (currently 8 MiB) per cache; this is not a
single allowance for the entire document. Keep sources and backing alive until
all readers finish, then close them on every outcome.
`editRetainedDocument` accepts `pageLabels` in strictly increasing zero-based
index order; descending or duplicate indices reject the edit and release its
working storage while leaving the source document open.

Use `splitRetainedPagesChunks(document, indices, storage, options)` to produce
independent single-page PDFs with one shared source index. It yields
`{ index, chunks }` for each zero-based index; consume each output before advancing
and close the iterator to release its backing. `maxOutputBytes` bounds the total
bytes across the split. The source document remains caller-owned.

Pass one `PdfMemoryBudget(maxMemoryBytes)` to source, storage, and buffered
document options to share cooperative memory admission. Paged edits can spill
through supplied storage; buffered parser/edit arenas retain admissions until
the budget closes. Call `memoryBudget.close()` in `finally`. Caller-owned results,
filesystem backing, Wasm heaps, and runtime overhead are outside this allowance;
memory-backed scratch still occupies RAM.

Nested Form content is bounded by `maxFormDepth` (100 by default), separately
from COS parser recursion. Circular Forms fail at this limit. Retained extraction
supports logical and layout ordering, and preserves replacement text and Unicode
marks through caller-backed indexes.

`renderDisplayListToBitmapSteps`, encoding `...Steps` functions, and
`extractDocumentImagesSteps` expose bounded work generators for responsive
page and pixel processing. Synchronous APIs remain available. With
`separateMasks: true, deferJpxPixels: true`, image extraction reads JPX headers
and encoded bytes first; accessing `bitmap.data` decodes pixels. Retained image owners
accept `applyMasks: false, deferJpxPixels: true` to defer decoding until `rows()`.
Indexed images apply Decode in the index domain, clamp to the declared palette, and evaluate
color-key masks against the original packed samples. Invalid palettes and malformed
Decode values fail rendering; a null Decode value uses the default mapping.
Raster options accept `cairoAntialias`: `none` disables smoothing, `fast` lowers vector sampling, and `subpixel` / `best` refine grayscale font coverage. `default`, `gray`, and `good` retain standard sampling. These portable quality profiles do not reproduce native Cairo hinting pixel for pixel. Set `useFreeType: false` when evaluating a page or rendering retained pixels to suppress ordinary fonts while preserving Type3 programs and nontext content.

Page rendering honors `/UserUnit` for physical DPI and SVG point dimensions,
including rotated pages and crop boxes; content coordinates remain in PDF user space.
Page rendering applies graphics-state `TR`/`TR2` color transfer functions, including
Identity resets and saved states, while image extraction preserves the raw samples.
Image extraction follows page content, invoked Forms and selected normal
annotation appearances, fitting each appearance to its rectangle for PPI.
Like Poppler `pdfimages`, it skips tiling pattern cells, Type 3 glyph programs
and unpainted resources.
`renderDisplayListWindowSteps(list, {x, y, width, height}, options)` renders a
pixel window in the scaled, unrotated media-box grid. Page, group and mask
surfaces use that window, and image-mask caching is bounded. It preserves the
full renderer's pixel calculations. Evaluated paths/images and nested layer
state remain caller-owned or resident; this API alone is not a complete bounded
file renderer. Its driver handles cropping, rotation and anisotropic resampling.

`encodeRetainedPng` accepts `alpha: "opaque"` for known-opaque RGBA streams,
validates their alpha and length while compressing, and spills compressed output
through the caller filesystem using the existing bounded storage cache.

`renderOperationStreamWindow(page, operations, window, options)` accepts a
replayable async operation source and paints each operation before advancing.
Opaque output first scans for compositing effects to preserve background colors;
transparent output needs one pass. Sources close on success, failure and
cancellation. This avoids collecting a page display list; individual evaluated
paths, decoded resources and nested captures still retain their existing memory
ownership.

`@poe-code/pdf-ast/image` exposes `PdfRetainedReader` and the PDF image renderers
for applications that only need pages and pixels. It shares page inheritance,
cancellation and caller-owned backing with `PdfRetainedDocument`; document-wide
extraction remains available on `PdfRetainedDocument` from the main entry.
