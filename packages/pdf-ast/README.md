# @poe-code/pdf-ast

Unified first-party PDF AST, parser, lossless editor, extractor, and 2D PNG rasterizer for TypeScript.

`@poe-code/pdf-ast` provides a three-layer PDF Abstract Syntax Tree (`COS Object Graph` → `Content Stream & 2D Display List` → `Semantic & Layout Extraction AST`) so applications can parse, inspect, edit, redact, merge, extract tables/text, and render PDFs to PNG with zero native dependencies. Unembedded Japanese, Chinese, and Korean text uses bundled
CJK fallback outlines, including kana and full-width punctuation, in both in-memory
and retained rendering. Fallback typefaces may differ from the original font. Predefined UniJIS, UniGB,
and UniKS UCS2 encodings and UniJIS, UniGB, UniKS, and UniCNS UTF16 encodings preserve text and CID widths, including vertical metrics;
Hangul syllables and jamo use bundled Korean fallback outlines.

`renderDisplayListToBitmapSteps`, encoding `...Steps` functions, and
`extractDocumentImagesSteps` expose bounded work generators for responsive
page and pixel processing. Synchronous APIs remain available. With
`separateMasks: true, deferJpxPixels: true`, image extraction reads JPX headers
and encoded bytes first; accessing `bitmap.data` decodes pixels. Retained image owners
accept `applyMasks: false, deferJpxPixels: true` to defer decoding until `rows()`.
Indexed images apply Decode in the index domain, clamp to the declared palette, and evaluate
color-key masks against the original packed samples. Invalid palettes and malformed
Decode values fail rendering; a null Decode value uses the default mapping.
Page rendering honors `/UserUnit` for physical DPI and SVG point dimensions,
including rotated pages and crop boxes; content coordinates remain in PDF user space.
Page rendering applies graphics-state `TR`/`TR2` color transfer functions, including
Identity resets and saved states, while image extraction preserves the raw samples.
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

Retained source parsing can keep wide resource maps in caller backing with
`valueArrays: { dictionaryStorage, storedDictionaryKeys: ["Font", "XObject", "Properties"], storedDictionaryPaths: [["Resources", "*"]] }`. Dictionary
paths select maps without changing same-named resource definitions. Resource
resolution visits one entry at a time, including indirect and encrypted maps.
Named lookup scans record keys and decodes only the last matching value; unused
and overwritten values are skipped with bounded scratch and caller backing.
Use `readPdfDictionaryEntries` or `readPdfDictionaryValue` for these dictionaries;
synchronous dictionary helpers require ordinary in-memory entries. The caller
keeps the backing alive until all dictionary consumers finish. Set
`deferDictionaryValues: true` with the same caller backing for dictionary, array,
string and container storage to defer resource definitions during parsing.
Named lookup expands only the selected definition; pass `{preserveDeferred: true}`
as its fourth argument to read fields individually from that definition. Retained
graphics-state evaluation uses this path, including indirect definitions and
selected soft-mask dictionaries. Device-color mask backdrops read at most four
components from caller backing; custom color-space component arrays still materialize. Mask subtype, form, backdrop and transfer fields
are read individually; unused fields remain backed. Transfer functions select only
their function fields, including nested stitching functions. Indirect function
arrays read one entry at a time, preserving backing for inline child definitions.
Numeric fields resolve individual numbers; ignored composite values retain backing
and keep the same numeric fallbacks. Stream decoding also
reads filter and encryption fields from backed root dictionaries without expanding
unrelated metadata. Form XObjects and soft-mask Forms read individual fields from
backing, including transparency-group fields; matrices and bounding boxes read
only their six and four consumed values. Selected image and mask dictionaries
also read individual metadata fields instead of expanding unused fields. Matte
and color-key arrays read only their four and six consumed values. Blend-mode,
font and dash arrays read only their consumed prefix; unused tails and ignored
array-valued numeric fields stay in caller backing. Root-array lookups preserve
the document’s nested-value backing policy, including font widths. Retained fonts
read selected font, descriptor, encoding and CID fields individually; Type3
glyph maps stay backed and font matrices read only their six used numbers.
For consumers that inspect individual array elements, `deferArrayValues: true`
with `deferDictionaryValues` also keeps nested dictionaries and strings backed
inside explicit arrays. Retained font resolution enables this for CID descendants.
Enumeration expands one at a
time. Explicit width, string and nested resource selectors remain backed.

Pass `imageStorage` to retained page evaluation to keep decoded image pixels in
caller-owned random-access backing. Bilevel scans without separate mask images retain
packed one-bit pixels and a two-color RGBA palette, including decoded colors and
opacity. Parser and evaluated path segments also use
fixed-size blocks in that backing; fill, clipping and pattern bounds replay
without collecting segment arrays. `renderOperationStreamWindow` reads these
pixels with a fixed range cache and streams downsampling through row buffers,
storing only the final reduced image in that same backing while preserving the
buffered sampling math. Keep the backing alive until
painting finishes, then close it. Content-stream dash declarations remain in caller backing through parsing, graphics-state
save/restore and rasterization, with one read page and no duplication of odd
patterns. Parsed stroke point lists and dash runs spill
to that backing with fixed caches for forward and reverse joins. Clip lists use
persistent fixed-size pages, preserving graphics-state snapshots and clip order;
text clipping streams glyph outlines into the same backing. Transparency-group
and soft-mask captures replay caller-backed operation records, retaining one
operation’s metadata at a time. Nested graphics and marked-content frames also
use linked caller-backed records, with only the active state resident. Individual
codec/color/font and operation metadata retain their own memory requirements. Stored geometry is
for the asynchronous raster driver; buffered display-list/SVG APIs retain their
existing synchronous representation.

`await renderRetainedPagePixels(page, storage, options)` returns
`{ width, height, pixels }` with row-major RGBA chunks. It replays retained page
operations into bounded windows and coalesces their transformed pixels in a
band before writing row-major caller storage in `chunkBytes`-sized writes.
Windows reshape to fit the band while retaining the `tileSize * tileSize`
pixel-area limit; large tiles share their scratch allowance with the band.
Crop boxes, quarter-turn rotation, output cropping
and asymmetric DPI require no full-page pixel allocation. Consume `pixels`
directly or pass it to `encodeRetainedPng`; stopping consumption cleans the temporary pixels. Use an
external backend for large pages. `tileSize` defaults to 128 and `chunkBytes` to
65536. `maxPixelWorkingBytes` admits driver scratch, excluding rasterizer window
surfaces and evaluator resources; individual decoded resources and metadata
still need bounded ownership. Each output byte is staged once and read once,
with fixed driver scratch independent of page width. With caller-owned image
backing, page operations are evaluated once and replayed per tile. A compact,
caller-backed bounds index skips off-tile fills and nonpainting glyphs without
reloading their paint records. Otherwise evaluation repeats. Both paths use
seekable staging before the first output chunk.

`PdfMutableObjectStore.delete(objectNumber)` removes a staged object without
loading its value or stream. Fresh reads and output iterators omit it; previously
returned snapshots remain readable until the store closes. Deleting an absent
object returns `false`, and later allocation does not reuse deleted identities.

`serializeRetainedCosNodeChunks(value, options)` writes caller-backed strings, arrays and dictionaries without expanding them. It yields owned chunks, enforces output and recursion limits, and borrows backing until iteration finishes. Mutable object writes use this path too. Set `preserveStringEncoding` to retain parsed literal/hexadecimal encodings. Retained info updates accept a string or an async string-producing callback for each key and value. Updates use a caller-backed name index and emit the final dictionary once, preserving entry order and the last duplicate key.

`editRetainedDocument(input, storage, { appendAttachments })` accepts an async
sequence of `{ filename, chunks }` attachments. Payloads are compressed through
caller storage; the name tree is flattened and sorted by PDF string bytes,
preserving duplicate names in their original order.
Set `attachmentPageIndex` to attach files only as PushPin annotations to a zero-based
page, leaving document-level attachments unchanged.

`editRetainedDocument(input, storage, { generateAppearances: true })` regenerates
form appearances using caller-backed traversal and streamed text operators. List
boxes show clipped option rows and selected-row highlights, preserve their font
resources, and scroll to the selection; combo boxes retain a single value. It
preserves text, choice, button, password and comb fields, including existing
appearances unless `NeedAppearances` requests regeneration. Individual COS
values and default-appearance tokens retain their existing memory requirements.
Generation runs before `flattenAnnotations`; without regeneration, stale form
widgets are preserved and reported through `onWarning`.

`PdfFileSource.open(fs, path, options)` provides retained random-access input
using the caller's safe-fs. `read(position, maxBytes)` returns owned bytes up to
`chunkBytes`, and `stream(position, length)` yields ranges under consumer
backpressure. Always close the source in `finally`. The range cache inherits `defaultStorageCacheBytes` from `safe-fs/storage`
(currently 8 MiB), with separate 64 KiB chunks; `maxInputBytes` rejects oversized inputs before any
payload read. Sources require retained-read support and never reopen a pathname
or fall back to whole-file reads. `releaseCache()` drops cached ranges after
accepted reads while keeping the same retained identity, so inactive inputs need
not retain their range buffers. The caller chooses and owns the backend;
memory-backed safe-fs still stores its files in RAM.

Sources and buffered `PdfDocument.load`/`create` accept a shared
`memoryBudget: new PdfMemoryBudget(maxMemoryBytes)`. Pass the same budget on
retained storage options. Source pages, decoded windows, caches, parser nodes,
edit tables, codec scratch and serialization buffers reserve before allocation.
Paged edit data spills through the supplied filesystem when its resident pages
cannot fit. Buffered documents also charge retained input buffers, cloned nodes,
decoded arrays and output copies. Their parser/edit arenas conservatively retain
admissions until the owner closes the budget; repeated parses and saves can
therefore require more allowance than the current live JavaScript objects.

Cache eviction, `releaseCache()` and source/storage `close()` release their
reservations. Call `memoryBudget.close()` in `finally` after a buffered operation
to release its arenas on success, failure or cancellation. A closed budget cannot
be reused. `new PdfMemoryBudget(maxMemoryBytes, hostBudget)` also reserves against
the host's allowance, so composed operations cannot reset a shared host budget.
Omission preserves existing behavior; `Infinity` admits without a configured
ceiling, zero permits no nonempty allocation, and negative, fractional, unsafe,
NaN and nonnumeric limits are rejected.

Returned source-read buffers transfer to the caller. Caller-owned producer and
result buffers outside the operation, filesystem backing, JavaScript engine/GC,
Wasm heaps and unrelated host allocations are outside this cooperative accounting.
It does not measure or cap process RSS. Memory-backed filesystems still retain
spilled files in RAM; use external storage when spill must leave the process.

`new PdfStagingStorage({ fs, directory }, maxBytes)` provides one aggregate
scratch-storage allowance. Pass that same storage instance to document/index,
content, font, image and output owners, and use `storage.fs` for input staging.
`liveBytes` includes pending writes and simultaneous merge inputs/outputs;
capacity returns after successful retained cleanup. Failed or uncertain cleanup
keeps its charge, so restart the operation only after reconciling backend state.
This view is for retained regular-file scratch staging, not publication. It does
not account for resident memory or make a RAM backend suitable for large spills.

`new CosRangeLexer(source, options)` reads COS tokens asynchronously from a
retained source. Await `nextToken()` or `skipWhitespaceAndComments()`, and set
`offset` to seek between operations. It uses the buffered lexer's grammar,
including numeric and malformed-string recovery, with one input chunk plus the
source cache. Returned tokens own their bytes. The active token is additional
memory: set `maxTokenBytes` to bound decoded strings and encoded names/numbers.
`start`, `end`, `knownCommands`, and `signal` control scanning. The caller closes
the source after use; the lexer does not collect a document or own its handle.
`compactNumbers: true` keeps numeric scratch bounded and canonicalizes spellings longer than 2048 characters, preserving binary64 rounding, signed zero, token spans and integer classification. It is available on retained value, document and content parsers; the default preserves source spellings. `CompactPdfNumber` exposes the same bounded decimal accumulator for syntax-validated numeric input: append character codes, then convert its `spelling` with `Number`. It does not validate numeric grammar.
`compactKeywords: true` scans unknown keywords with a bounded prefix (64 characters or the longest supplied known command), then marks their spelling with an ellipsis and `truncated: true`. Recognized commands, token spans, byte admission and malformed-content recovery are preserved.
With `stringStorage`, decoded literal/hex strings use caller backing and bounded
chunks; tokens expose `storedBytes` with empty `bytes`. Retained content parsing
uses this backing for text and array elements when `pathStorage` is supplied.
`decodeStoredPdfString(storedBytes, signal)` yields decoded text chunks directly
from that backing, preserving PDFDocEncoding, UTF-8/UTF-16 BOMs and malformed
surrogate recovery. Reads use at most 4 KiB and tolerate borrowed capability
buffers. `decodePdfString` remains the buffered string convenience API with
bounded decoder scratch.
Arrays expose `storedItems` with empty `items`; iterate their elements with
`readStoredItems<PdfCosNode>(array.storedItems, signal)`. Source COS parsing and
retained `lookup` also accept `arrayStorage`, `storedArrayKeys`, `storedArrayPaths`, and
`storeRootArray` to back selected arrays without collecting their elements. Set
`valueArrays` when opening a retained document to apply these options to page
lookups too, including inline font resources. Set `containerStorage` to that same
backing to spill deep suspended parser frames; a fixed window of 32 shallow
frames avoids repeated writes for ordinary dictionaries. Each frame retains
only the key suffix needed by `storedArrayPaths`. Completed ordinary values
still follow the selected array/string backing policy. Selected keys also apply when an
indirect array lookup carries that key context. Optional-content visibility can
consume backed `ON`, `OFF`, and `OCGs` arrays; membership queries use at most two
caller-backed indexes rather than resident layer sets, including annotation appearances. `storedArrayPaths` matches a suffix
of enclosing dictionary keys, with `"*"` matching one key. For example,
`[["ExtGState", "*", "D"]]` backs inline graphics-state dash declarations while
leaving unrelated annotation and action `/D` arrays unchanged. Use
`arrayPathPrefix` when parsing an indirect dictionary with known enclosing keys.
The third `lookup` argument supplies this prefix without replacing the document's
backing configuration; retained graphics-state evaluation carries it automatically.
Retained font resolution uses these options for direct and indirect width tables
when `resourceStorage` is supplied, including encrypted objects. `/Differences`
uses caller-backed declaration maps as well: retained fonts expose asynchronous
`storedEncoding.unicode(code)` and `storedEncoding.glyphName(code)` lookups;
buffered fonts retain their resident `differences` and `glyphNames` maps.
Individual glyph-name strings still have token-sized memory requirements. Retained evaluation reads
text and TJ elements incrementally, including multibyte character boundaries.
Keep the backing alive while using these tokens, arrays or events.

`iterateCMapCharacters(cmap, bytes)` and
`parseToUnicodeCMap(mapping).iterateBytes(bytes)` decode text characters lazily.
Vertical CID text uses the encoding CMap writing mode, DW2/W2 advances and
glyph origins, preserving columns in both buffered and retained extraction.
Overlapping zero-advance nonspacing marks stay attached to their base letter
when extracting words; genuine gaps after the letter still separate words.
Predefined UniGB-UTF16-H/V and UniJIS-UTF16-H/V maps supply Unicode labels without ToUnicode and
map character codes to the correct CIDs for horizontal and vertical metrics.
They avoid token-sized string copies and glyph arrays; returning early stops
reading the token. `readCMapCharacters` and `decodeBytes` remain buffered
convenience APIs. The shared page evaluator uses lazy glyph decoding.

`parseCharacterCMap(bytes, { maxWorkingBytes, onAllocation })` and
`parseToUnicodeCMap(bytes, { maxWorkingBytes, onAllocation })` admit conservative
lexer scratch and expanded mapping state before allocation. The callback lets a
containing owner account for the same allocations; its failures propagate even
when malformed optional mappings would otherwise be ignored. Input bytes remain
caller-owned. This accounting does not cover embedded font program parsers.

Retained `lookup` and `page.attributes()` keep reference-cycle membership in
bounded caches backed by the supplied index storage. `doc.pageAncestors(dict)`
visits page dictionaries in inheritance order with the same cancellation, depth
limits and owned scratch cleanup; returning early releases its traversal index.

`page.evaluateSteps(storage, options)` pulls complete retained-page paint
operations, including annotation appearances and form widgets.
Appearance states include `Off`; appearances use normalized rectangles and clip
to their transformed bounding boxes. Page content has its own graphics-state
scope, so its final transform or clip cannot hide or move subsequent appearances.
When `/AP /N` is absent or null, Highlight, Underline, StrikeOut, Squiggly,
Square, Circle, Ink and Line annotations render from their geometry, colors, border
widths/dashes and opacity. Highlights use Multiply blending. Generated geometry
is limited to 65,536 coordinate values/segments per annotation; malformed or
excessive geometry fails explicitly. Text annotations honor the standard Note, Key,
Comment, Help, NewParagraph, Paragraph and Insert icon names, defaulting to Note;
FreeText annotations render their contents with default appearance fonts/colors, wrapping,
alignment, background, border and opacity.
Text and choice widgets without normal appearances render their inherited
values, default fonts and colors, background and solid/dashed/underline borders.
They support alignment, multiline wrapping, automatic text sizing, comb cells,
password masking, rotation, choice display labels and selected list rows.
Checkbox and radio widgets without appearances preserve their own selected/Off
state, custom marks, colors, borders and rotation; a shared field value does not
select every sibling. Push buttons render their normal Form icon and caption with
inherited text style, all seven caption/icon layouts, scaling, alignment and
clipping. Button actions are never executed. Supplied appearances, including
empty streams, retain precedence. Synthesized text uses simple WinAnsi fonts;
signatures and composite-font field values still require supplied appearances.
Widget text is limited to 65,536 characters and choices to 4,096 entries.
`hideAnnotations` matches the buffered page option. A resource prepass preserves
fonts and other resources supplied by later appearances; each prepass cursor
closes before the next annotation, then appearance events stream on demand.
The same staging allowance and conservative resource admission cover page
preparation and evaluation. Individual paths, composite captures and admitted
raster images still use the shared resident representation; this is not yet a
bounded page renderer. Use `page.annotations()` separately for link metadata.

`page.streamRawText(storage, options)` emits UTF-8 raw-mode page text from
retained evaluation. Text extraction skips raster image decoding while preserving
form and annotation text. `streamRawTextChunks(glyphs, storage, options)` formats an
existing glyph stream the same way. It preserves ActualText, paragraph spacing,
clipping/diagonal filters and hyphen joining, while staging one line at a time
to determine its final geometry. Optional `crop: [x0, y0, x1, y1]` selects whole
words by bounding-box center in page coordinates, staging one word in addition
to the current line and preserving original paragraph boundaries. `chunkBytes` bounds output buffers;
`maxWorkingBytes` admits formatter scratch before input is pulled: two shared
cache budgets plus `8 * chunkBytes + 4096` bytes, doubled for cropping. Page resource
and rendering allocations still belong to the evaluator described above.

`page.streamLayoutText(storage, options)` streams physical rows with optional
`fixedPitch`, `lineSpacing` and `crop`. `index.layoutText(options)` yields bounded
string chunks from an existing layout index; row and word orders stay on caller
storage, including when trimming long whitespace suffixes.

Plain-text extraction restores logical Unicode order for Arabic and other RTL
runs, with directional embedding controls. Latin text and numbers keep their
character order. Logical extraction visits separated blocks and columns in the
page's primary text direction; raw mode keeps content-stream word order and
formats multiword ActualText replacements as intact bidi runs.

`page.streamLogicalText(storage, options)` streams UTF-8 in logical reading order,
with optional `crop`, `rejoinHyphens` and `chunkBytes`. It owns and closes its
caller-backed text index. Use `streamLogicalTextChunks(index, options)` to format
an existing index without transferring ownership.

`encodePostscriptPageChunks(index, pageNumber, options)` streams the text-only
PostScript page representation from a retained index, escaping literal strings
without collecting line text. The caller supplies the document header/trailer
and keeps ownership of the index.

`streamHtmlPageText(document, page, index, storage, options)` streams styled HTML
or XML text from an index created with `retainFontNames: true` and
`preserveSpaces: true` to retain literal space runs. Font, size and colour changes
produce separate text runs with their own geometry, including changes inside a
word. Word text and spacing remain intact. XML font IDs use
caller storage; an optional `images` iterator runs between font definitions and
text. The caller owns the document and index throughout consumption.

`page.indexText(storage, options)` retains logical-order blocks, lines, words and
geometry on caller storage. Select `mode: "layout"`, `"bbox"` or `"raw"` to change
ordering; `page.indexRawText()` preserves raw order. Geometric and logical sorts
keep identities and temporary arrays in caller backing, sharing storage admission
with text records. Logical ordering detects aligned text columns, including
asymmetric prose and sidebars, while preserving sparse row order. Hyphens join
only across continuation lines in the same text flow.
Set `retainFontNames: true` to expose each word’s `fontName()` as a repeatable,
bounded string stream backed by the same caller storage. Names come from the
word’s first glyph and stay available until the index closes.
`PdfRawTextIndex.create(glyphs, storage, options)`
accepts an existing glyph stream, including `PdfRawTextGlyph` values with a
`storedActualText` byte range on caller-owned storage. Stored replacements decode
in bounded chunks and adjacent equal replacements collapse by decoded content,
even across different encodings. An explicit `actualText` string takes precedence.
Keep replacement storage alive until index creation finishes. `page.indexRawText()`
automatically retains inline ActualText in its supplied filesystem and cleans up
that temporary backing after index creation. For low-level evaluation, use
`retainActualText: true` with `pathStorage` or `imageStorage`; returned glyphs
borrow that backing. Direct raw-text formatting also accepts stored replacements, with 48 KiB of
additional decoder scratch admitted before reading them. `page.streamRawText()`
retains inline ActualText automatically and owns its temporary backing until the
iterator closes. Synchronous extraction requires string replacements and rejects
stored-only replacements explicitly. To retain named `/Properties` replacement
strings before page traversal, open the document with
`valueArrays: { stringStorage: backing, storedStringKeys: ["ActualText"] }`.
Named-property evaluation preserves this selection through indirect string chains;
keep this caller-owned backing alive through evaluation and extraction.
Traverse `blocks()`, `lines()`, `words()` and
chunked `word.text()` without collecting arrays; close the index after all
borrowed iterators finish. `maxWorkingBytes` includes the shared storage cache
budget plus 16 KiB of scratch (64 KiB for stored replacement decoding). Geometric
ordering admits three cache budgets plus 320 KiB; logical ordering admits four
plus 336 KiB. Layout emission admits five plus 144 KiB, including its bidi source.
These allowances include the fixed 64 KiB duplicate cache/filter and bounded
decoded-glyph buffers; JavaScript object/table metadata is additional.
Duplicate heads spill to indexed storage when the packed cache fills; hash
matches still compare complete text and geometry.
For the five-page SSA SS-5 form, the packed cache reduced cumulative requested
reads from 545 MB to 94 MB and writes from 286 MB to 39 MB. A local HTTP/PGlite
agent-filesystem replay took 33.8 seconds versus 121.0 seconds before the cache
change, with byte-identical layout text. These are cumulative I/O requests,
not peak memory or network transfer; timings depend on the runtime and storage.
Layout assigns equal left edges once and scans compact column records in
storage order. Caller glyph strings and evaluator resources are separate.
`maxStorageBytes` bounds page-rounded backing
allocation, with optional word, line and block limits. Traversals and large
individual strings yield to cancellation.

`page.annotations()` pulls link rectangles, contents, and external or internal
URIs from a retained page. Named and legacy destinations share the buffered
page API's interpretation. Destination page traversal uses caller-backed
storage, closes its membership index before yielding a result, and stops when
the target is found. With caller-backed `Kids`, pending destination traversal
cursors also stay in that backing instead of retaining recursive generators.
Named-destination search uses the same cursor backing and a caller-backed active
identity index; cycles skip only the active branch, preserving later siblings.
Annotations are returned individually; callers own any results they collect.
Individual COS arrays/dictionaries still use the object reader's admitted
representation.

`doc.outlines()` yields outline titles and zero-based destination page indices.
`doc.outlineDetails()` also includes one-based hierarchy levels, accepts PDF name
titles, and omits untitled entries. Set `includeUntitled: true` to retain empty
ancestor records, or `includeNameTitles: false` to accept only string titles.
Both readers use caller-backed traversal.
It resolves direct and named destinations and stages traversal records on caller
storage; closing the document releases suspended iterations.

`doc.pageLabels()` streams page-label definitions in source number-tree order,
including duplicate indices, with `index`, `start`, optional `prefix` and `style`.
Traversal state uses caller storage; closing the document releases suspended
iterations. Individual COS values remain subject to object-reader admission.

`doc.fonts({ firstPage, lastPage })` lazily inspects fonts in the selected
one-based page range, inherited resources, forms, patterns, annotations and
AcroForm defaults. It reports font names, types, encoding, embedding, Unicode
mapping and indirect references without decoding font programs. Exact duplicate
tracking uses caller-backed storage; closing the document releases suspended
font traversals.

`doc.images({ firstPage, lastPage })` yields lazy image occurrences from page
content, forms, patterns, Type 3 glyphs, annotation appearances and unreferenced
page resources. Each exposes its dictionary, resources, transform, reference and
encoded byte length. Consume `image.contents({ native: true })` before advancing
the iterator to unwrap transport filters while preserving JPEG, JPX, JBIG2 or
CCITT bytes; the default applies the normal stream decoder. These are stream
bytes, not RGBA pixels. Image occurrences expire on advancement. Content and deep
graphics-state stacks use caller-backed staging, released on return or document
close. Supply external storage for large inputs.

`evaluateRetainedContentSteps(document, content, parameters, storage, options)`
pulls paint operations from decoded content chunks and retained resources. Pass
`page.streamContents()` as content and the page geometry/resources as parameters.
Forms, Type3 glyphs, fonts, images, masks and shading share caller-backed staging;
returning or failing closes every content cursor. `maxStagingBytes` covers their
combined live scratch files, and `maxResourceBytes` conservatively admits
resource allocations across the traversal. The font cache retains at most
`maxCachedFonts` entries (16 by default). With `imageStorage`, paths, captures,
and CID-to-glyph tables use the caller-owned backing. CID lookup reads only the
selected byte pair, including odd trailing bytes. Font programs and individual
resource metadata still have separate resident ownership. Unicode and encoding
CMap sources parse incrementally from retained tokens; skipped comments do not
become resident source buffers. Mapping tables and individual tokens remain
separately admitted state.

Form XObjects support nested content through `maxFormDepth` (100 by default),
available on buffered text extraction, page evaluation/rendering, and retained
evaluation/text/render options. Set a non-negative safe integer to choose the
maximum content depth at a Form invocation; zero rejects all Form invocations.
Circular Forms terminate with `E_LIMIT` at that limit. This is separate from
the COS parser's `maxRecursionDepth`. Retained resource and staging budgets and
cancellation still apply at every depth. Pattern and soft-mask nesting retain
their separate limits.

`renderRetainedShading(document, node, settings, storage, options)` renders a
selected shading through retained reads. It shares the buffered renderer for
all seven PDF shading types, decodes selected ICC profiles, skips unrelated resources,
and stages only addressable indexed palette entries. `maxWorkingBytes` and
`onAllocation` cover selected resource snapshots, mesh geometry and the result
surface together. Mesh records and sampled function tables use caller-authorized
backing with fixed caches. Sample interpolation visits vertices incrementally;
PostScript source, instructions and nested parser frames also use caller backing;
execution uses the native calculator arithmetic with a separate fixed stack per
evaluation. Selected resource metadata remains resident.

`doc.formFields()` streams field summaries containing `name`, `type` and `value`.
It preserves hierarchical names, inherited values, widget grouping and repeated
fields while keeping traversal state on caller storage. Returning early or
closing the document releases its field traversal. `doc.formFieldDetails()` adds
flags, justification, length, alternate/default values and button state, with
`values()` and `options()` iterators for selected values and deduplicated choices.
Consume these borrowed iterators before advancing to the next field; advancing,
returning or closing the document releases them. Option deduplication uses caller
storage. Individual COS values and field strings still require resident memory.

`replaceRetainedPdfName(chunks, oldName, newName, storage, options)` streams
literal resource-name replacement with owned output chunks and caller-backed
prefix matching. It preserves the legacy editor's matching inside strings and
comments; it is not a PDF tokenizer. `chunkBytes`, `maxOutputBytes`, and `signal`
control output and cancellation. Input chunks and the two name strings are
borrowed; long-name prefix state spills through the supplied storage. Use an
external filesystem backend for large workloads. Completing, returning, or
failing the iterator releases its scratch storage.

`doc.attachments()` on a retained document visits embedded name trees,
catalog/page associated files, and file-attachment annotations in document order.
Each result exposes `index`, `name`, and `contents()`, which streams decoded
payload chunks only when requested. Listing leaves attachment payloads untouched.
Duplicate names and name-tree cycles use caller-backed indexes; filename equality
is exact, including Unicode code units. Returning early or closing the document
releases traversal staging. Keep the document open while reading contents.

`doc.structure({ includeText: true })` streams logical structure items. Element
items expose `depth`, `role`, the parsed element `dictionary`, and optional
`mappedRole`; text items expose `depth`
and UTF-8 `contents()` chunks that must be consumed before advancing the walk.
Object-reference items expose `kind: "object"`, `depth`, and the original COS
`reference` with its object and generation numbers.
Text includes ActualText/Alt values and page MCID/MCR content. Page operators,
marked-content state and text segments use caller-backed staging, preserving
text-object grouping and nested-BT recovery without collecting a page AST or
all extracted text. Trimming scans stored segments without retaining whitespace
tails. Closing or returning the walk releases its staging; active-path cycles
are skipped while repeated sibling references remain visible. Individual COS
values remain subject to parser admission. Omit `includeText` to inspect roles
without decoding page contents.

`doc.destinations()` visits legacy and name-tree destinations in stored order.
Each entry has a `name` and, when valid, a `target` containing `pageNumber` and
`kind`, and `operands` (numeric coordinates/zoom or `null`). Page references use a caller-backed index; malformed named entries remain
visible without a target. `doc.urls({ firstPage, lastPage })` exposes original URI octets in `urlBytes` and UTF-8 display text in `url`, and visits annotation
URI actions and their chains, yielding `pageNumber` and `url`. Cycles are tracked
in caller storage, with URL deduplication scoped to each annotation. Both walks
release their indexes on completion, return, error or document closure.

`doc.javaScripts()` visits JavaScript name trees, document actions, form fields,
then page and annotation actions. Each result exposes a Poppler source label in
`name` and lazy UTF-8 `contents()` chunks. Shared actions appear at each occurrence,
including both field and widget contexts. Action chains use the existing
eight-level recovery policy and bounded cycle tracking; name-tree and field
cycles use a caller-backed index. Payloads stream/decrypt only when consumed. Returning early
or closing the document releases traversal staging, and closing cancels active
payload reads. Parser-owned dictionary/string values remain subject to parser
admission; streamed scripts and the full result list are never collected.

Image occurrences also accept `contents({ raw: true })` for malformed-filter
recovery. Raw reads preserve ownership and byte limits and still decrypt:
default stream encryption is removed, while explicit chains decode through the
last `Crypt` filter. Remaining image/transport filters stay encoded. The same
option is available on `PdfObjectReader.decodeStream()`.

`PdfRetainedDecodedImage.open(doc, occurrence, storage, options)` combines native
JPEG/JPX/JBIG2 decoders, CCITT and plain samples with color resolution, soft and
explicit masks, matte correction, color keys and stencil fills. Its `rows()`
iterator yields owned RGBA rows once; completion, errors, early return and
`close()` release staging. Consume the occurrence before advancing `doc.images()`.
Raw/decrypted input and intermediate samples/masks use caller-authorized storage;
no full RGBA plane is collected. `nativeContents()` streams the retained native
payload and `nativeContents("globals")` streams JBIG2 globals when
`globalsByteLength` is defined. Read these before rows complete or the owner
closes; `nativeByteLength` indicates native payload availability. Set `maxWorkingBytes`, `maxStagingBytes`,
`maxOutputBytes`, `maxDepth`, `chunkBytes` and `signal`. Admission combines codec,
color, mask and row state; native compressed/decoder state remains intrinsic.
Document/parser caches, decryption scratch, the caller's current input chunk and
backend-owned storage are additional. Use external storage for large images.
Malformed filters retain buffered recovery behavior; backend errors propagate.

`encodeRetainedTiff(width, height, rgbaChunks, storage, options)` writes TIFF
with uncompressed, PackBits, DEFLATE, LZW, or JPEG strips. It stages compressed
bytes in the caller's filesystem to determine the strip length, then emits a
header and bounded payload chunks. `maxStagingBytes`, `maxOutputBytes`,
`maxWorkingBytes`, `chunkBytes`, `dpi`, `dpiY`, and `signal` control admission and
publication. `dpiY` defaults to `dpi`; set it for unequal axis resolutions.
`encodeTiff(bitmap, dpi, compression, dpiY)` and `encodeTiffSteps` accept the same
optional Y resolution. Working admission covers conservative row/codec scratch; the
current caller input chunk and filesystem caches are additional. JPEG uses
YCbCr metadata matching its 1:1 component sampling. Staging is removed on
success, failure, cancellation, and consumer return.

`encodeJpegChunks(width, height, rgbaChunks, options)` writes sequential JPEG
chunks while retaining only eight RGBA rows and one MCU's entropy bytes.
It shares the buffered encoder's quality and pixel conversion, including
zero-filling truncated input. Set `colorSpace: "cmyk"` for four-component Adobe CMYK output
(the default is RGB). Buffered `encodeJpeg` and `encodeJpegSteps` accept the same
color space as their third argument. Set `dpi` and `dpiY` for JFIF resolution
(defaults: 72 DPI and the X resolution, respectively); buffered encoders accept
them as their fourth and fifth arguments. Set `chunkBytes`, `maxWorkingBytes`,
`maxOutputBytes`, and `signal` to control output ownership, admission and
cancellation. The caller's current input chunk and fixed codec tables are
additional memory; upstream retained image rows provide bounded input chunks.

`PdfRetainedJbig2.open(source, width, height, options)` reads encoded input and
optional retained `globals` through fixed range caches, skipping unused extension
payloads. With `bitmapStorage`, packed page, text/halftone-region pixels, halftone
gray-code planes, shared pattern pixels, arithmetic/refined symbols and Huffman
collective symbol bitmaps, symbol descriptors, width tables, export flags, custom Huffman and symbol-ID tables, and dictionary indexes
use caller backing with a fixed 64 KiB bitmap cache. Small symbols share aligned
backing pages, and composition updates packed bytes to reduce storage traffic.
Generic regions stream through a bounded
template-row window, and sequential/random-access segment headers use bounded
passes, with extended reference lists read on demand from the source. The retained PDF adapter supplies safe-fs backing and shares its
staging/cleanup budgets. It emits owned RGBA `rows()`; standalone files use their
embedded dimensions. `maxWorkingBytes` conservatively counts persistent decoder
allocations, peak released dictionary/region/header scratch and one RGBA row;
source caches and fixed shared codec tables are additional. `maxOutputBytes`
bounds decoded output. Sources stay caller-owned and may close after opening;
call `close()` to cancel pending row reads and release decoder references.
Without backing, the convenience decoder retains its packed page bitmap.
Fixed arithmetic context tables and bounded template-row windows remain resident.

`PdfRetainedJpx.open(source, options)` reads encoded JPEG 2000 ranges through a
fixed cache and skips unused container boxes without copying their payloads.
It admits tile grids, codeblocks, tag trees and wavelet buffers before allocation.
Its `rows()` iterator assembles owned RGBA rows with tile overlap precedence,
avoiding additional full sample/RGBA planes. With `coefficientStorage`, coefficient
planes, arithmetic bit-model arrays, wavelet scratch, converted tile samples,
precinct trees, packet/codeblock records, and resolution/subband descriptors use caller backing.
Fixed page, component and four-resolution caches bound active metadata; component descriptors and iterator bounds use backing. Wavelet levels and independent color components are consumed incrementally. Large stored wavelets sweep rows, and nearby dirty coefficient windows flush together to avoid repeatedly reloading scratch pages. Tile-part indexes preserve interleaved input while decoding one tile at a time. The retained PDF image adapter supplies this backing
through the caller's safe-fs and includes it in shared staging and cleanup budgets.
Compressed codeblocks read their encoded segments without concatenation. Quantization override indexes use caller backing; quantization and precinct parameters read bounded source ranges. Fixed coding flags and arithmetic context state remain resident; without backing, the convenience decoder also retains its sample/wavelet planes. `maxWorkingBytes` uses conservative cumulative
allocation charges (not measured heap); caller source caches and resolved color
state are additional. Set `maxOutputBytes` to bound output, supply `color` for
resolved PDF color spaces, and call `close()` to release tiles. The source stays
caller-owned and can close after opening the decoder.

`PdfRetainedJpeg.open(source, options)` reads encoded JPEG ranges through a fixed
cache and admits decoder allocations before decoding. `rows()` yields owned RGBA rows without full RGB or
RGBA planes; `width`, `height` and `components` describe the decoded image.
`maxWorkingBytes` conservatively charges parse allocations, including metadata,
and reuses one row-scratch allowance; `maxOutputBytes` admits image dimensions.
Supply caller-owned `coefficientStorage` to keep DCT blocks and converted samples
in backing storage with fixed block scratch. Retained PDF image decoding supplies
this storage through the injected filesystem, shares its staging budget with
image/mask streams, and cleans it on every exit. Without it, the standalone
convenience decoder retains coefficient planes.
The source stays caller-owned and can close after `open()`; call `jpeg.close()`
to release decoder references. PDF Decode and ColorTransform options are supported.

JPEG, JPEG 2000 and JBIG2 options also accept `onDecoderAllocation(bytes)`
to admit input scratch and intrinsic decoder state to a containing owner before
allocation. Their `decoderBytes` total matches these admissions. Row scratch is
separate, and the containing owner controls release of its reservations. Retained
image decoding uses this hook for its shared image/mask working allowance.

`resolveRetainedImageColor(document, colorNode, resources, storage, options)`
resolves only the selected color resource using the buffered engine's color rules.
ICC profiles supply component metadata without decoding their payload. Indexed
palettes keep at most 256 addressable entries while validating the complete
stream. Calibrated and tint-function state survives document closure; function
streams use caller-backed staging before admitted materialization.
`maxWorkingBytes`, `maxNodes`, `maxDepth` and `maxStagingBytes` bound that state;
object-reader/parser and I/O caches are additional memory.
The retained image decoder instead uses `openRetainedImageColor`: sampled tint
tables stay in caller storage until the image closes. Row conversion and indexed
palettes share asynchronous sample evaluation, including JPEG 2000 tint rows.

`convertRetainedContentColor(document, colorNode, name, components, resources,
storage, options)` converts vector paint colors with the same calculations as
buffered evaluation. It resolves selected resources and ICC profiles asynchronously
and retains only the selected Indexed palette entry while validating the remaining
decoded stream. Calibrated and tint-function
state uses the same admission options as retained image colors. The RGB result
has no borrowed-source lifetime.

`decodeRetainedSampleRows(source, width, height, bitsPerComponent, color, options)`
converts decoded sample planes to owned RGBA rows using the same color conversion
as buffered extraction. It preserves packed row padding, truncated sample rules,
Decode mappings, calibrated/tint colors and optional retained alpha samples.
`maxWorkingBytes` admits row buffers and tint-channel scratch before reading;
`maxOutputBytes` admits total RGBA output. Caller-owned source caches and resolved
color-space state are additional memory. Sources remain open and caller-owned.

`applyRetainedImageMask(rows, width, height, mask, options)` applies a retained
RGBA mask to exact RGBA input rows. Set `mode` to `soft` or `explicit`; soft masks
also accept an RGB byte-valued `matte`. Nearest-neighbor resampling keeps one mask
row resident and skips unused rows. Output rows own their bytes, and early return
or cancellation closes the row producer while leaving the mask source open.
`maxWorkingBytes` admits input/output rows, mask row and range scratch;
`maxOutputBytes` admits total output. The source cache is additional memory.

`parseContentRangeOperators(source, storage, options)` yields normalized content
operators without collecting a page AST. Its recovery rules are shared with
`parseContentStream` and `parseContentOperators`. Inline images carry a dictionary
and `start`/`end` ranges in the caller-owned source; stream their payload only when
needed. Excess operands use a 32-value resident tail and caller-backed immutable
runs, removed when iteration completes, fails, or returns early. Restored operands
omit formatting spans rather than exposing offsets into private recovery storage. `maxNodes`,
`maxDepth`, and `maxTokenBytes` bound active operands; `chunkBytes` and
`maxStagingBytes` control recovery storage, including simultaneous merge inputs
and output. Use external storage for large content streams and consume results
incrementally. For decoded retained pages:

```ts
const content = await PdfFileSource.fromStream(fs, scratch, page.streamContents());
try {
  for await (const op of parseContentRangeOperators(content, { fs, directory: scratch })) {
    // Process this operator before advancing; image bytes remain in content.
    if (op.inlineImage) {
      const { start, end } = op.inlineImage;
      for await (const bytes of content.stream(start, end - start)) await sink.write(bytes);
    }
  }
} finally {
  await content.close();
}
```

`parseContentRangeEvents(source, storage, options)` applies the shared content
grammar to a retained source, yielding text, paths and group boundaries without
collecting a group tree. Inline images borrow `{ source, start, end }` ranges.
For decoded chunks, `parseContentStreamEvents(page.streamContents(), storage,
options)` owns the staging source and cleans it on completion, early return,
cancellation or failure. Consume borrowed image ranges before closing the
iterator. This seek-dependent parser stages all decoded content before its first
event; `maxStagingBytes` covers both that content and live operand recovery runs.
Concurrent cursors and intrinsic path/operand memory require enclosing admission.

`serializeContentEventChunks(events, storage, { chunkBytes, maxOutputBytes, signal })`
serializes those events with the same bytes as `serializeContentAst`. It consumes
borrowed image ranges and stored strings, text arrays and paths before advancing the event cursor,
uses the shared caller-backed storage cache budget for group state, and emits owned output
chunks on demand. Early return, cancellation and errors close the event cursor
and group backing. Input operand dictionaries/arrays retain their parser's memory
requirements; use an external storage backend for large content.

`parseCosRangeObject(source, offset, options)` parses one indirect object at a
known offset. Stream objects return their dictionary in `value` and a `stream`
byte span; consume the payload with `source.stream(start, end - start)`. Correct
`/Length` values let the parser seek over payloads, and a `resolveLength` callback
can use your object index for indirect lengths. Damaged lengths use bounded
range scanning. `maxNodes`, `maxTokenBytes`, and `maxRecursionDepth` bound the
active structural value; the source remains caller-owned. This low-level API
returns encoded object data, before document-level decryption or stream decoding.

`scanCosRangeObjects(source, options)` discovers object bodies and trailers in
damaged PDFs without collecting their payloads. Its candidate scanner is shared
with the buffered repair loader. Objects retain stream byte ranges; duplicate
bodies remain in file order. Consume events incrementally and keep the source
open. Structural budgets, I/O errors, and cancellation remain fatal during repair.

Pass `recovery: "repair"` to `openPdfObjectReader` or `PdfRetainedDocument.open`
to recover damaged xrefs into caller-backed indexes. Security trailers are
selected before authentication; compressed members are discovered only after
successful authentication. Direct bodies take precedence over recovered packed
members. Bad indexed object offsets can also be rescanned lazily, with at most
64 corrected offsets cached. Strict mode remains the default for retained APIs.

`readCosXrefRevision(source, offset, options)` yields classic or binary xref
rows on demand and returns the trailer as the generator's final value. It keeps
one decoded chunk and the bounded trailer structure, with `maxEntries` and
`maxDecodedBytes` budgets. Common filters use `decodePdfStreamChunks` by default;
a `decodeStream` callback can override decoding for other codecs. `maxRowBytes`
admits predictor row storage before allocation. Early return closes the decoder but leaves the source open. Rows retain file
order, including duplicates; callers must resolve within-revision precedence
before combining revisions. This primitive does not follow `/Prev` or hybrid
xref links or replace the buffered document loader.

`decodePdfStreamChunks(dict, input, options)` streams direct filter dictionaries
with Flate, LZW, ASCIIHex, ASCII85, run-length and CCITT decoding, including TIFF/PNG
predictors. `chunkBytes` bounds owned output chunks, `maxDecodedBytes` bounds
each decoded stage, `maxRowBytes` admits predictor rows, and `signal` cancels
pending input. Flate retains a 32 KiB history plus bounded Huffman tables and
preserves PDF.js/pypdf damaged-stream recovery. LZW uses a fixed 4096-entry
prefix dictionary; predictors retain at most two rows. Buffered `decodePdfFilter`
also enforces `maxDecodedBytes` for LZW, ASCIIHex, ASCII85 and run-length filters,
including every stage of `decodePdfFilterPipeline`. JPEG, JPX, JBIG2 and Crypt
filters pass encoded bytes through as in the buffered decoder. CCITT accepts
optional Group 3 end-of-line markers even when `EndOfLine` is false or omitted,
and rejects invalid or truncated rows instead of returning compressed bytes as
samples. Input can be an async iterable or a factory such as
`() => source.stream(start, length)`; decoding reads it once. CCITT retains two
packed rows and bounded lookahead, with the same row and output budgets. `inflatePdfChunks`,
`decodePredictorChunks` and `decodeCcittFaxChunks` expose the individual stages
for callers that already manage filter parameters.

These streaming stages accept the same `memoryBudget` instance as sources.
Predictors and CCITT reserve their rows and one output copy; zlib-framed Flate
reserves its history, output buffers, and dynamic Huffman tables before allocation.
LZW, ASCII and run-length stages reserve their native codec state and output
buffers. The final stream-output copy is charged while yielded. Reservations survive
suspension and are released on completion, early return, failure, or cancellation.
Consumers retaining chunks after advancing the iterator must account for them.
Raw/gzip compatibility decoding reserves native inflater storage and output buffers.
Buffered decoding and parser/edit state are not yet covered by this admission.
Object readers charge resident decoded object-stream backing buffers and header
tapes until eviction or close, plus header construction buffers and retained read
windows. Spilled sources share the same allowance. Returned ASTs and parser-owned
copies remain outside this accounting.

`PdfObjectIndex.build(entries, { fs, directory }, options)` sorts streamed
cross-reference entries into caller-backed retained storage. Supply revisions
newest first: the first entry for an object wins, including free entries. Set
`duplicate: "last"` when indexing the rows within one revision. Use
`get(objectNumber)` for binary lookup, `entries()` for ordered iteration, and
`close()` to remove owned staging. Compressed entries preserve their object-stream
number and index. Construction retains one `runEntries` batch and active merge
caches, with logarithmically many dormant run handles; it never retains every
entry in a Map. `chunkBytes` (a multiple of 32), `cacheBytes`, `maxEntries`,
`maxStagingBytes`, and `signal` control I/O and admission. The staging budget
includes merge inputs and output simultaneously. Lookups reuse checked, privately
staged index blocks, keeping at most `cacheBytes` of search windows in addition to
the source cache instead of requesting metadata for each lookup. Both this index
and `PdfFileSource` inherit `defaultStorageCacheBytes` from `safe-fs/storage`
when `cacheBytes` is omitted. Internal retained adapters inherit these budgets
and the shared integer-table entry limit; explicit caller capacities pass through
unchanged. Each resident map gets its own budget;
it is not an aggregate process memory cap. Choose external injected storage
for large indexes; a memory filesystem still stores those files in RAM.

`openPdfCrossReference(source, storage, options)` discovers the header and last
`startxref`, follows incremental `/Prev` links, and combines classic and hybrid
xref streams into a caller-backed `index`. Duplicate rows use last-row precedence
within a revision and newest-first precedence across revisions. It returns the
newest trailer plus inherited root, info, encryption and file-ID metadata. Close
`result.index` after use; the input source stays open. Cycle tracking uses another
external index, not an unbounded in-memory set. `maxRevisions` bounds traversal;
`index` options apply to each index construction (the combined index and a nested
builder can coexist). Trailer/value limits and the streaming decoder callback
are the same as `readCosXrefRevision`. This API requires valid xrefs; repair scanning,
object loading, decryption and the buffered document API remain separate.

For stdin or intermediate data, `new PdfObjectReader(source, index, storage, options)` resolves indexed COS
objects with `await reader.get(objectNumber, generationNumber)`. Stream payloads
remain retained source ranges. Compressed members are parsed individually from
caller-backed decoded streams and fixed-width header tapes; the default cache
holds eight streams. `objectStreamCacheEntries`, `cacheBytes`, `chunkBytes`,
`maxStagingBytes`, and `maxObjectStreamMembers` control that storage. Header and
decoded bytes share the staging budget, admitted before writes. Parsing has no implicit
node, token or depth limits, including xref bootstrap and recovery; callers can
set `maxNodes`, `maxTokenBytes` and `maxRecursionDepth`. Returned ASTs belong to
the caller and are not cached. `close()` removes owned staging after accepted
reads finish, leaving the source and index open. `reader.decodeStream(number,
generation)` emits decoded payload chunks under consumer backpressure.
Repeated compressed-object lookups share one `chunkBytes` parser window per
staged header and decoded stream, in addition to their source caches. Windows
are discarded with the owning stream; public `PdfFileSource.read()` calls retain
their source-change checks, including cache hits.
Indirect stream-length and filter-reference chains use caller-backed ancestor
indexes rather than retaining discarded objects in recursive calls.
`maxTraversalStagingBytes` controls each index traversal; depth limits, cycle
detection and cleanup also apply to these chains.

`openPdfObjectReader(source, storage, { password, ...options })` discovers the
xref index and authenticates encrypted documents before lazy loading. It returns
`{ crossReference, reader, encryption?, close }`; its `close()` owns both the
reader and index, while the input source stays open. Encryption dictionary
references share the configured node/depth admission limits. String and stream
crypt filters, attachment filters, explicit `/Crypt` positions, signature
contents and plaintext metadata/xref exclusions are preserved. Compressed
members are decrypted through their container once. The constructor also accepts
an already authenticated `encryption` state and `encryptionObjectNumber`.

`decryptPdfStreamChunks(state, number, generation, input, options)` uses the
stream cipher selected by `derivePdfEncryptionKey`, with fixed 512-byte cipher
input state and owned output chunks. `type` selects attachment semantics;
`cryptFilter` selects an explicit filter. `decodePdfEncryptedStreamChunks` also
applies a resolved stream dictionary's filter chain. Both honor cancellation and
decoded-byte limits; retained-input factories support decoder replay. Cipher
block scheduling preserves the buffered decoder's truncated AES recovery.

`PdfRetainedDocument.open(source, storage, options)` opens a read-oriented
retained document with authenticated `objects`, `crossReference`, and
`encryption` state. Iterate `doc.pages()` to visit pages under consumer
backpressure, including inline page dictionaries. Each page provides its
`index`, optional `reference`, `dict`, async `attributes()` (inherited boxes,
rotation and resources), and `streamContents()` (decoded content chunks with
the same array separators as `PdfPage.getRawContentStream`). `doc.lookup(node)`
resolves reference chains while retaining stream identity; `doc.info()` decodes
string/name metadata. `doc.streamInfoValue(key)` reads one field using caller-backed
metadata containers and bounded decoded chunks. It emits an empty chunk for a
present empty value and nothing for an absent/nontext value. Duplicate keys use
the last definition. Temporary storage is admitted before allocation against
`maxTraversalStagingBytes`; closing the reader or document releases it.

Page walks keep only their active path and use caller-backed indexes for global
cycle/duplicate tracking, with a 64-reference resident tail. `maxPages` is an
optional admission limit; `maxPageTreeDepth` defaults to 100 and
`maxTraversalStagingBytes` bounds aggregate live traversal staging per iterator.
The existing object/parser limits bound each active structural value. A walk
removes its indexes on completion, error or early return. `doc.close()` cancels
active work, closes suspended walks and releases its reader/xref; the caller
still owns the input source and any page values it retains. This read-oriented
API does not yet replace the editing, extraction or rendering engine used by
the commands.

`PdfFileSource.fromStream(fs, directory, chunks,
options)` writes bounded chunks into retained staging in the supplied directory.
It seals the file before reading, verifies its identity and content revision,
and removes its staging directory when the source closes. Writes apply
backpressure to the input iterator; failed or cancelled spooling cleans up
without replacing the original error. The injected backend must support retained
staging writes and cleanup. This primitive does not publish output destinations.

`encodeSvgPathDataChunks(segmentsOrStoredPath, pageHeight, options)` streams
SVG path `d` attribute bytes from a segment iterable or caller-backed
`PdfStoredPath`. It preserves buffered coordinate spelling and accepts an optional
`matrix` transform. `chunkBytes`, `maxSegments`, and `maxOutputBytes` control
output and admission; cancellation and early return retire the source iterator.
The serializer retains one segment and a fixed output buffer instead of a whole
path string. The caller keeps ownership of backing storage.

`encodeSvgPathPaintChunks(operation, pageHeight, options)` streams path or glyph
paint elements from resident or caller-backed geometry and dash records. It
preserves stroke transforms, hairlines, zero-length dash outlines, opacity and
glyph labels. `chunkBytes`, `maxSegments`, `maxDashEntries`, `maxOutputBytes` and
`signal` bound output, record admission and cancellation; `scale` controls stroke
resolution. The caller owns source storage and enclosing clip/mask/blend wrappers.
Use `renderRetainedPageToSvg` for full-page composition.

`encodeSvgImageChunks(image, pageHeight, storage, options)` streams an SVG
`<image>` element, including its PNG data URL, from `decodedRgba` or caller-backed
`storedRgba` pixels. It preserves the buffered SVG encoder's RGBA PNG bytes and
matrix transform. `chunkBytes` bounds reads and emitted allocations;
`maxOutputBytes` includes markup and base64, and `maxStagingBytes` bounds PNG
staging. Keep source pixel storage alive until consumption ends. Cancellation,
early return and failures release the encoder's scratch storage. Use `renderRetainedPageToSvg` to compose a complete page.

`encodeSvgSoftMaskChunks(mask, pageGeometry, storage, options)` streams a mask
image using bounded raster tiles and caller-backed pixel staging. Alpha and
luminosity masks retain backdrop and transfer-function behavior. `tileSize` and
`maxPixelWorkingBytes` bound tile/range-driver scratch; nested compositor surfaces
and source resources have separate ownership. `maxStagingBytes` covers concurrent
tile, PNG pixel and compression staging. Cancellation, early return and failures
release owned scratch.

`renderRetainedPageToSvg(page, storage, options)` streams a complete SVG from a
`PdfRetainedPage`, including glyphs, images, clips, transparency groups and masks.
It preserves vector output and uses tiled raster composition only for groups that
need the page backdrop. Page rotation, crop boxes, DPI and pixel crops match the
buffered renderer. Paint records and mask IDs use bounded caches on caller backing;
`maxOperations` bounds paint admission and `maxOutputBytes` includes all markup.
The function owns its evaluation backing and cleans it on completion, cancellation
or early return. Fonts, resource metadata and nested compositor surfaces retain
their own budgets; this API does not establish an aggregate resident-memory bound.

`encodeRetainedPng(width, height, rgbaChunks, storage, options)` preserves the
buffered PNG byte layout while staging pixels and compressed bytes through the
injected filesystem. It detects opaque input automatically; `alpha: "rgba"`
keeps the alpha channel. `maxStagingBytes` admits aggregate live staging and
`maxOutputBytes` bounds the final file. Chunks are owned and bounded by
`chunkBytes`; cancellation, failure and early consumer return remove staging.
The underlying scanline, compression and framing codecs are filesystem-independent.

`encodePortableBitmapChunks(format, width, height, rgbaChunks, options)` emits
PPM, PGM or PBM from incremental RGBA input, using a fixed output buffer rather
than a full image. It preserves grayscale rounding, monochrome row padding and
white padding for missing samples. `chunkBytes`, `maxOutputBytes` and `signal`
control chunk size, admission and cancellation; the codec is filesystem-independent.

`PdfStagedOutputs.create(storage, entries, options)` stages named chunk producers
without keeping their payloads in memory. `entries()` returns names, sizes and
streaming `contents()` readers after every producer succeeds. Repeated names keep
their first position and select the last payload. `maxStagingBytes` admits the
aggregate data and index storage before writes; `chunkBytes`, `maxNameChars` and
`signal` control bounded I/O and cancellation. Call `close()` to remove owned
staging. Publication remains the caller's responsibility.

`serializeCosNodeChunks(node, options)` emits owned, bounded output chunks for
COS values, including streams and escaped strings. Consumers control progress
by advancing the iterator; `signal`, `maxOutputBytes`, and `maxRecursionDepth`
limit the operation. `serializeCosNodeBytes` remains the buffering convenience
API over the same serializer. Input nodes and their existing raw stream bytes
remain caller-owned; this API does not make the document object graph lazy.

`doc.saveStream(options, storage)` yields owned PDF output chunks;
`doc.saveTo(sink, options, storage)` awaits each sink write. Both retain the
existing save options, including encryption, incremental revisions, object
streams, normalization, and linearization. Rewrites preserve application trailer
references such as LibreOffice hybrid-document `/AdditionalStreams`, including
their embedded data, while discarding the stale `/DocChecksum`. Standard saves
stream directly.
Linearization needs `{ fs, directory }` storage to replay the final length and
hint offsets; its retained staging is removed when iteration ends or fails.
`chunkBytes`, `maxOutputBytes`, and `signal` control output delivery. File
publication remains the caller's responsibility.

These APIs remove the complete serialized-output buffer. The document graph,
encrypted object copies, and object-stream compression inputs still reside in
memory; they are not yet a bounded-memory document engine.

This source is an I/O primitive. `PdfDocument.load`, editing, and rendering still
use the buffered document engine; they do not yet accept `PdfFileSource`.

## Feature Index

| Capability | Entry Point | Description |
| --- | --- | --- |
| Create & Load PDFs | `PdfDocument.create()`, `PdfDocument.load(bytes)` | Parse PDF 1.0–2.0 documents (`xref` tables, XRef streams, `/ObjStm`, `/Prev` revisions, damaged `startxref` repair, recoverable truncated Flate streams) |
| Page Drawing Canvas | `page.drawText()`, `page.drawRect()`, `page.drawPath()`, `page.drawImage()` | Draw styled text, vector graphics, and embedded RGB/PNG images, including Adam7 PNGs |
| Content-Stream Redaction | `page.redact(regions, options)` | Physically strip glyphs and vector paths intersecting redaction boxes and paint replacement labels |
| Text & Table Extraction | `doc.extractText()`, `doc.extractTables()`, `doc.toSemanticAst()` | Spatial reading-order clustering (`logical`, `layout`, `raw`, `bbox`), table recovery, and semantic AST conversion preserving numbered list starts, restarts, and URI links over visible paragraph and heading text |
| Page Merging & Forms | `doc.copyPagesFrom()`, `doc.getFormFields()`, `doc.setFormField()` | Deep-clone pages across PDFs and inspect or fill `AcroForm` fields |
| Form Data & Flattening | `parseFormDataBytes()`, `flattenDocumentFormFields()` | Parse FDF, XFDF (including namespace-prefixed elements), and `dump_data_fields` stanzas; FDF strings/arrays and XFDF values stay in string arrays so commas and spaces remain literal; bake widget appearances as resource-isolated Forms without rewriting their bytes |
| Image Extraction | `extractDocumentImages(doc.cos, options)` | Extract XObject, nested Form XObject, and inline images with CTM PPI, `/SMask` alpha, `/ImageMask` stencils, and PDF.js JPEG/JBIG2/JPEG 2000 decoding |
| Security & Encryption | `doc.save({ encrypt })`, `PdfDocument.load(bytes, { password })` | Read Standard Security Handler `R2`–`R6`; inspect authenticated password matches, recovered user password, permission mask and ciphers with `getPdfEncryptionInfo(doc.cos.encryption)`; write fresh AES-256 `R6` encryption or explicit RC4 `R3` |
| Raster & Vector Export | `renderPdfPageToBitmap()`, `encodePng()`, `encodeJpeg()`, `encodePpm()`, `encodePgm()`, `encodePbm()`, `renderDisplayListToSvg()` | Paint text, images, and paths in PDF content order with curved/even-odd path clips and glyph clipping for text modes 4–7; export PNG, JPEG, PPM/PGM/PBM, and SVG with a pure-TypeScript rasterizer |

## Quick Start

```typescript
import { PdfDocument, rgb } from "@poe-code/pdf-ast";

// 1. Create a document and draw content
const doc = PdfDocument.create();
doc.setTitle("Architecture Report");

const page = doc.addPage([612, 792]);
page.drawRect({ x: 48, y: 720, width: 516, height: 36, fill: rgb(0.1, 0.2, 0.45) });
page.drawText("SYSTEM ARCHITECTURE", { x: 64, y: 732, size: 18, font: "Helvetica-Bold", color: rgb(1, 1, 1) });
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

After `page.redact()`, saving rewrites the file and removes unreachable objects,
including obsolete content streams and discarded image/Form resources. Affected
marked-content spans lose their `ActualText` replacement text, and unused named
property dictionaries are removed. Untouched spans keep their accessibility text.
This also applies when `incremental: true` is requested, since previous revisions would
retain the removed content. Content still used on other pages remains intact;
redact each occurrence that needs removal.

`page.evaluateDisplayList().operations` exposes paints in content-stream order,
including nested Forms and patterns. Isolated transparency Forms and Forms with
group opacity, blending, or soft masks appear as `group` operations; `softMask` preserves
Alpha/Luminosity mask content, backdrop, and transfer values. Standard-font glyph outlines are attached
to `glyph.outline`, keeping letters separate from page drawing paths. The `glyphs`, `paths`, and
`images` arrays remain available for inspection and extraction.
`evaluateContentStreamSteps(options)` accepts an iterable of content nodes and
yields one evaluated operation at a time, including capture/mask membership.
Returning from its iterator closes the input.
`evaluateContentSteps(options)` exposes the underlying suspension protocol:
answer `{ kind: "node" }` with `.next(node)` (or `undefined` at EOF), and consume
`{ kind: "paint", ... }` before resuming. A driver can await input between steps. A `{ kind: "font", name, resources }`
request asks only for the font the current text uses; answer it with a resolved
font (for example from `resolveRetainedFont`) or `undefined`. The synchronous
driver caches selected fonts, while retained callers control their own cache.
`parseContentSteps()` shares the buffered parser’s grammar, requesting normalized
operators and inline-image bytes and emitting content events. Group boundaries
and incremental text fragments feed the evaluator without building a group tree;
individual path geometry, operands and inline-image bytes still need admission. It avoids a page-wide output list;
composite captures use caller backing when `imageStorage` is supplied.
Retained mesh shading streams free-form triangles and stores lattice vertices
and patch control points in the caller's filesystem. Fixed caches and one-patch
tessellation preserve global subdivision density without retaining a whole mesh.
Fill and clip rasterization replay projected edges and cubic points with
row-sized crossing scratch and a fixed 64 KiB edge cache; scratch is local to each
render. Stroke outlines and their projected raster edges also stream. Retained parser paths, stroke
points, dash expansion and geometric clip lists use caller backing. Sampled
functions for vector colors, masks and shading use range reads from caller storage.
Image tint rows also read sampled tables from caller storage. PostScript
instructions replay from storage without collecting a syntax tree. Individual
operation and font metadata still have separate memory ownership.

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

All 14 standard PDF fonts use bundled PDFium/Foxit outlines and PDF.js metrics.
Standard-font decoding, mapping and outline allocations are admitted to the
containing font owner; owned renderers do not share another request’s budget.
PNG and SVG preserve font styles without installed system fonts; SVG exports
glyph paths with accessible labels. Embedded Type1C and CIDFontType0C fonts use
PDF.js CFF decoding, including their encoding, CID selection, and font matrices.
Embedded Type 1 (`/FontFile`) programs use PDF.js decryption and conversion,
including PFB/hex containers, Differences, and composed accents. Embedded
TrueType CID fonts select outlines through `/CIDToGIDMap`, independently of
the Unicode labels used for extraction. TrueType subsets may omit `cmap`;
simple fonts recover glyph selection from PDF encodings and `post` names.
`parseTrueTypeFont(bytes, { onAllocation })` reports metadata, name/width tables,
TrueType point/contour scratch and compound outline allocations before creating
them. Input remains caller-owned. Embedded CFF copies, indices, dictionaries,
charset/FDSelect expansion and charstring parser scratch also report admission;
Type1 token growth, decryption, CID tables and recursive charstring conversion
also report admission; skipped comments use constant lexer scratch. TrueType character maps use direct range lookups over the font bytes without
expanding ranges into per-character Maps. Ordered ranges use binary search;
overlapping ranges retain their existing last-match behavior.
Embedded Type0 Encoding CMaps resolve
source character codes to CIDs before width and TrueType/CFF glyph selection.
Retained evaluation with caller resource storage keeps Unicode and Encoding CMap
ranges in fixed-depth backed trees and streams destination arrays into that same
storage. Mapping overrides, variable-width codes, and Unicode recovery match the
buffered APIs; range size does not expand resident mapping tables.
OpenType CFF tables use the same PDF.js outline renderer. Its path cache retains
at most 256 KiB of conservatively sized outlines; evicted outlines are rebuilt
on demand. Outline compilation and conversion report allocations to the
containing font owner before growing state, including subroutine expansion.
CID CFF matrices normalize directly without recompiling a duplicate font.
Type1 outlines consume converted glyphs directly, without compiling and reparsing
a whole CFF stream; compiled bytes remain a lazy convenience. Conversion copies
and mapping state report allocations to the containing owner.
CFF font-program parsing reports its intrinsic allocations to the same owner;
Type1 token growth, decryption, CID tables and recursive charstring conversion
also report admission; skipped comments use constant lexer scratch. `doc.embedFont()`
preserves full OpenType CFF programs with their matching PDF font metadata,
including widths for every embedded glyph.
Word spacing follows encoded one-byte spaces, including remapped characters.
Retained font width records use caller-backed indexes and a bounded lookup cache;
ordered records use binary search and overlapping declarations preserve their
last-match behavior. CID width ranges remain compact without one entry per CID. Explicit font width tables honor MissingWidth (zero when absent), preserving
Type 3 spacing and advances for codes outside the declared table.
ToUnicode maps decode mixed one- through four-byte character codes, including
ligatures and supplementary Unicode characters. When ToUnicode is absent,
Adobe-Japan1 CID fonts recover text from the registered collection; unknown CIDs
produce no extracted characters and retain their glyphs for rendering. Partial
ToUnicode maps keep their explicit labels without guessing missing entries.
Bitmap, PNG, and SVG rendering honor page rotation; pixel crops use displayed
coordinates after rotation.
Pass `useCropBox: true` to render the visible page area in any bitmap, PNG, or
SVG entrypoint. CropBox coordinates are normalized and intersected with MediaBox;
an empty intersection falls back to MediaBox, which remains the default when
cropping is not requested. Display lists retain `cropBox` metadata without
changing content coordinates. `getDisplayListCropBox(list)` exposes the resolved
visible bounds for applications choosing their own output size.
Rendering also honors nonzero and negative MediaBox origins. Display-list
`origin` metadata positions the page without changing extracted or edited PDF
coordinates, including clipped artwork, shading, and soft masks.
Sampled PDF functions interpolate gradients, soft masks, and tint colors across
all input axes, including packed 1–32-bit samples and reversed encoding ranges.
Exponential and stitched functions preserve their input domains and output
ranges, with the same tint evaluation for paths and images.
Function-shading bounds clip in shading coordinates, independently of the
function-domain matrix and any page rotation or shear.
Triangle, lattice, Coons, and tensor mesh shadings use PDF.js's stream decoding
and tessellation, preserving curved control points and shared patch edges.
Calculator functions use PDF.js's JavaScript evaluator for arithmetic, bitwise
operations, conditionals, and stack operations, without dynamic code execution.
CMYK paths, gradients, and images use PDF.js's color conversion, including
indexed palettes and spot colors with a CMYK alternate space.
CalGray, CalRGB, and Lab use PDF.js's calibrated color conversion for paths,
gradients, images, indexed palettes, and spot-color alternate spaces.
ICCBased vector colors, shading and mask backdrops honor RGB/gray matrix/TRC
profiles, including Adobe RGB, and 16-bit ICC LUT profiles with XYZ or Lab PCS,
including CMYK spot-color alternates, in buffered and retained rendering. LUT
profiles use the perceptual A2B transform. Unsupported
or malformed profiles use their PDF Alternate color space or component fallback.
Bitmap strokes preserve joins, miter limits, caps and dash continuity, and apply
opacity once across overlapping segments of the same stroke.
Zero-length dashes preserve round and square dots in bitmap and SVG output,
including patterns set through graphics-state dictionaries.
Bitmap and SVG strokes retain unequal scaling and shear. Evaluated paths keep
their segments in page coordinates; when `strokeMatrix` is present, stroke width
and dash values are in that matrix's user coordinates. Paths without it retain
the page-coordinate convention. Thin strokes retain at least one device pixel.
Glyph outlines render even when text has no usable Unicode mapping. Unicode fallback covers characters present
in the bundled standard, Symbol, and Dingbats fonts; embed a font for other scripts.
A damaged optional ToUnicode stream does not prevent rendering embedded glyphs;
text extraction may be unavailable for those glyphs.

JPEG decoding uses PDF.js for baseline/progressive, grayscale, RGB, CMYK, and
YCCK images, with PDF `/Decode` and `/ColorTransform` handling.
JBIG2 decoding supports shared `/JBIG2Globals` dictionaries, arithmetic coding,
and MMR regions. JPEG 2000 decoding handles JP2 containers, raw codestreams,
and multiple tiles; image dimensions come from the codestream. Decode failures
raise errors instead of producing placeholder pixels. Rendering and image extraction
share these decoders, including inline images; extraction retains original encoded
image bytes and JBIG2 globals for native-format export.

Short or damaged stream lengths are recovered without discarding trailing
drawing commands; correct lengths preserve delimiter-like bytes inside streams.

Circular indirect-reference chains raise a PDF parse error; long acyclic reference
chains resolve without recursive JavaScript calls.

Resource limits default to `Infinity`. Set `maxObjects`, `maxDecompressedBytes`,
or `maxRecursionDepth` when parsing to enforce explicit budgets. For serialization,
pass `maxObjects`, `maxOutputBytes`, or `maxRecursionDepth` to `serializeCosDocument`.
`maxObjects` also bounds cross-reference entries before object loading (with one
additional slot for the reserved free object zero).
The depth limit covers indirect-reference chains and nested COS arrays/dictionaries,
including repaired files and compressed object streams.
Writing and encryption dictionary traversal have no default depth ceiling.
Serialization budgets include generated object streams and linearization objects.
`maxDecompressedBytes` bounds each decoded stream and image RGBA buffer, including
masks and codec header dimensions. It is a per-buffer limit, not a total document
memory limit; codec working memory can exceed the final pixel buffer size.

For cooperative hosts, `PdfDocument.loadSteps`, `doc.saveSteps`, and `doc.copyPagesFromSteps` return generators that pause between bounded object/page batches. Yield to your host event loop between steps and check cancellation before resuming; the final generator value matches the synchronous method.

`serializeRetainedCosDocumentChunks(options, storage)` writes ordinary PDFs from
objects in increasing object-number order. Supply `{ value: dictionary, stream:
{ length, chunks } }` to emit encoded stream bytes without buffering the payload.
Already serialized bodies may instead supply `{ body: { length, chunks } }`;
these exclude `obj`/`endobj`. Their producer owns COS syntax and stream encoding,
while the writer checks exact length, output admission and cancellation.
Cross-reference offsets use the shared storage cache budget backed by the supplied safe-fs; use an
external backend for large indexes. The caller owns stream encoding/encryption
and atomic publication. `maxIndexBytes`, `maxObjects` and `maxOutputBytes` admit
backing slots and output before use. Object-stream generation and linearization
remain available through the existing serializer.

`retainedCosObjects(document, storage, options)` supplies every live indirect
object, including unreachable objects, in identity order for rewriting or editing.
Pass it to `serializeRetainedCosDocumentChunks` with the document's root, info,
ID and version fields. Encoded payloads stream directly; decrypted payloads use
caller backing to establish their output length. `streamMode: "compress"` or
`"uncompress"` decodes and rewrites each payload through caller staging; the same
option is available on `saveRetainedDocumentChunks`. Consume each object's stream
before advancing and keep the source/document open until iteration ends.
Use `decodeLevel: "none"` to preserve encoded streams during uncompression, or
`"generalized"` to decode general-purpose filters while preserving RunLength
streams and filter chains containing RunLength. `"specialized"`, `"all"`, and
an omitted level retain the existing RunLength decoding behavior. The same
option applies to retained page copying and buffered saves. Content normalization
can still decode Flate at `"none"`; it preserves RunLength at `"none"` and
`"generalized"`, including when decoded bytes were previously cached.
`maxObjects`, `maxStreamBytes` and `signal` govern admission and cancellation.
This low-level COS path preserves the graph; it does not flatten page trees or
encrypt output. `findPdfStartXref(source, options)` locates the latest cross-reference
revision's header-relative pointer with bounded reverse reads. Add the `offset`
from `readPdfHeader(source, signal)` before passing it to `readCosXrefRevision`,
which returns the raw rows without collecting the document. Buffered and retained
document readers handle prefixes before `%PDF-` automatically; their object spans,
xref entries and revision offsets address the original source bytes.

`PdfMutableObjectStore` holds edited objects and encoded stream chunks on the
caller filesystem. Reserve references with `allocate()`, replace values with
`set()`, resolve owned snapshots with `get()`, and pass ordered `outputObjects()`
to the retained writer. Output bodies replay staged syntax in 16 KiB chunks
without reconstructing arrays, dictionaries or strings. Stream dictionaries
have a separate staged output form with the corrected length; `get()` preserves
the accepted value. Use `objects()` only when parsed values are needed. A replacement becomes visible after all payload bytes arrive;
older snapshots remain valid until `close()`. The shared byte-cache budget and bounded
integer-table caches do not grow with object count. Backing is append-only until close,
so `maxStagingBytes` includes superseded values; parser limits govern individual
COS values. Close the store on every outcome.
Use `setSerializedValue({ objectNumber, generationNumber, body, stream })` when
the value is already produced as COS syntax chunks. For a stream, `body` is its
dictionary with the correct `/Length` and encoding entries, and `stream` supplies
encoded bytes separately. Both declared lengths are admitted before either input
is consumed; neither dictionary nor payload needs a resident buffer.

`QpdfJsonValues.open(tree, storage, { signal })` converts a completed
`@poe-code/json-ast` backed tree into COS syntax with `chunks(position)`.
Dictionary order, duplicate keys, decoded-name collisions, reference tokens and
string encodings follow QPDF JSON import semantics. Its indexes use caller
storage; strings and containers stream without a resident value tree. Keep the
source tree open while reading, and close the view to release its indexes.

`QpdfJsonDocument` imports UTF-8 QPDF JSON chunks with `apply(chunks, options)`
and emits reconstructed PDF bytes with `chunks()`. Repeated `apply` calls update
the same caller-backed object store, including deletion, generation changes,
inline base64 streams and borrowed `dataFile(path)` sources. Catalog fallback
preserves insertion order across updates. Start from an existing retained PDF
with `QpdfJsonDocument.fromDocument(document, source, storage)`. The caller owns
input/datafile handles; close the JSON owner on every outcome and discard it
after a failed update. Use `maxInputBytes` on each update and `maxOutputBytes`
on output, and stage completed output before publishing. `syntaxError` can
provide caller-specific JSON diagnostics without collecting the source.
`PdfMutableObjectStore.getStream(number)` borrows encoded bytes independently
of dictionary parsing; existing snapshots survive deletion and replacement.

`saveRetainedDocumentChunks(document, storage, options)` saves the complete
object graph with the ordinary document-save page-tree behavior: inherited page
attributes become explicit, page parents point to the root, and the root's
`Kids` array streams from caller-backed reference records. Object snapshots and
encoded payloads remain on caller storage. Set `removeUnreferencedObjects: true`
to keep only objects reachable from the output trailer and pages; shared resources
and application trailer references remain. The same option is available on
`PdfDocument.save` and `saveStream` and forces a full rewrite even when
`incremental: true` is supplied.
Authenticated input saves without
output encryption. Use `maxPages`, `maxObjects`, `maxOutputBytes`,
`maxRecursionDepth`, `chunkBytes` and `signal` to control the operation; keep the
source/document open while consuming it and stage bytes before publication.
Use `version` to override the output PDF version and `omitId: true` to omit the
original trailer identifier; both are preserved by default. Existing linearization
dictionaries retain the ordinary writer layout; `linearize: true` also enables
that layout for ordinary inputs. Linearized output stages on caller storage so
its fixed-width offsets can be patched before any output is yielded.
Use `objectStreams: "generate"` to pack eligible objects and emit compressed
cross-reference entries. Membership, payloads and indexes use caller storage;
compression runs incrementally and upgrades older output versions to PDF 1.5.
`qdf: true` writes editable QDF layout with indirect stream lengths and comments
for the `fix-qdf` editing workflow. It is available for buffered, streamed, and
retained saves and page copies.

`normalizeContent: true` suppresses object-stream packing, as in the ordinary
writer. Retained objects preserve encoded stream snapshots; this option does
not force decoding streams that have not been edited.
`removeInfo` keeps an
existing modification date and removes the catalog metadata link;
`removeMetadata`, `removeStructure`, `removeAcroform` and `removePageLabels`
remove the corresponding document entries while preserving other objects.
Pass `rotations` as an iterable or async iterable of `{ pageIndex, degrees,
relative? }` edits. Indices are zero-based, angles are multiples of 90, and
ordered relative edits accumulate without collecting the selection.

`editRetainedDocument(document, storage, options)` applies ordered rotations and
information/metadata/structure/form/label removals to a caller-backed editable
graph. Pass `formUpdates` as an iterable or async iterable of `{ name, value }`
records to fill fields in order, including checkbox states, choices, inherited
text styling and generated appearances. Field traversal and appearance output use
caller storage; each individual field value and COS container remains resident.
`parseRetainedFormData(source, storage, { signal })` reads text, XFDF or FDF from
a retained source and yields these records with duplicate-field ordering preserved.
Its input text, tokens, field names and overwrite state use caller storage;
individual names, values and lexical tokens remain resident. The source is borrowed.
Pass `infoUpdates` as an iterable or async iterable of `RetainedInfoUpdate`
records to edit Info strings, trailer ID members, page geometry, page labels and
bookmarks. Info changes apply in order; page properties retain their last value
and first-seen page order, then apply rotation, dimensions, media and crop boxes.
Labels and bookmarks follow, using caller-backed records. Page numbers are
one-based; label indices are zero-based. Individual text values remain resident.
Use its `document` for subsequent copies and close the result when done.
The result exposes `pageCount` and `getPage(index)` for bounded indexed access
without retaining a page array. Pass `bookmarks` as an iterable or async iterable
of `{ title, level, pageNumber }` to replace outlines in order. `title` accepts a
string or a function producing an async iterable of string chunks. Titles are
retained separately from hierarchy records, so sibling updates do not reload
large values. `PdfTextStore` provides caller-backed text identities with repeatable
`text(id, utf16Offset?)` and byte-compatible PDF `serialized(id)` streams; call `close()` to
release its backing. Levels and page
numbers are one-based integers; destinations clamp to the available pages and
level jumps descend through the last child. Empty input or a document without
pages preserves existing outlines. Hierarchy frames and sibling state use caller
storage, with depth bounded by `maxRecursionDepth` when configured. Pass `stamps` as an iterable of
`{ source, mode: "overlay" | "underlay", pages }`, where `source` is a retained
document and `pages` yields zero-based `{ sourceIndex, targetIndex }` pairs.
Set `preserveStreams: true` on a stamp to keep separate encoded content streams
and apply all resource collision renames in one pass using caller backing.
Keep each source open until its stamp is consumed. Stamps preserve pair order
and duplicates, scale/center content to the target page, align rotations and
rename conflicting resources. Content, page indexes and clone identities use
caller storage; stamps run after rotation edits and before rotation flattening.
It preserves unsaved stream dictionaries, trailer identifiers and logical page
identities across edits. Set `flattenRotation: true` to bake page rotation into
streamed content and transform explicit page boxes and annotation rectangles.
Content sharing is preserved through caller-backed reference counts.
Set `flattenAnnotations: "all"`, `"print"`, or `"screen"` to flatten annotation
appearances or fallback field/annotation text into page content. Links and
popups survive; visibility flags follow the selected mode. Appearance matrices,
resource collisions, text isolation and shared content identities are preserved.
Appearance bytes, rename records, survivor indexes and text serialization use
caller storage. Annotation flattening runs after rotation flattening and before
inline-image conversion and resource pruning.
Set `removeUnreferencedResources: true` to prune unused page resources while
following names in content, annotation appearances, forms, and patterns. Name
tokens and transitive membership use caller-backed storage.
Set `linearize: true` to append a linearization marker
for subsequent saving; this preserves existing markers and is also the behavior
of qpdf `--linearize`. Pass `pageLabels` as an iterable or async iterable of
`{ index, style?, start?, prefix? }` entries to replace page labels. Indices are
zero-based; entry order and duplicates are preserved, and an empty iterable
creates an empty label tree. Labels take precedence over `removePageLabels`.
Set `flattenForms: true` to bake form widgets after field updates and appearance
generation. Encoded appearances stream unchanged into isolated Form resources;
field traversal and baked identities use caller storage. Fallback text and form
clearing preserve PDFtk behavior. Hidden and invisible widgets are removed without
painting their appearances or fallback values. Individual COS containers and field values
remain resident.
Pass `removeAttachments` as an iterable of keys and `attachments` as an iterable
of `{ key, filename, length, chunks, description?, replace? }` inputs to edit
embedded files. Payload chunks stream into caller storage; `length` must match
the supplied bytes. Removing an absent key throws `PdfMissingAttachment`.
Removal runs before addition, and `replace: true` replaces
the first matching key. Pass `attachmentCopies` to append embedded files before
removal/addition while preserving existing child name trees and indirect arrays.
`copyRetainedAttachments(sourceDocument, storage, { prefix?, signal? })` supplies
these inputs from another retained document, staging one decoded payload at a
time. Keep the source document open until iteration finishes. Close the edited
graph after saving or copying it.
`encryptRetainedPdfChunks(source, storage, options)` encrypts a retained PDF source
with the same password, revision, and permission options as buffered encryption.
Set `encryptMetadata: false` with AES-256 encryption to leave XMP metadata
readable while encrypting document strings and other streams (default: `true`).
Pass `{ encryption: input.encryption }` to reuse an authenticated input’s passwords,
permissions, crypt filters and file key; the buffered `encryptCosDocument` and
`doc.save({ encrypt: { encryption } })` APIs accept the same option.
Stream payloads use fixed-size cipher blocks and caller-provided backing.
The caller keeps ownership of the source and supplies the backing filesystem.
Range COS parsing can retain selected string values with `stringStorage` and
`storedStringKeys` (or `storeRootString` for an indirect string value). Other
strings keep their buffered representation. Retained object readers accept these
options through `valueArrays`; keep the backing alive while consuming descriptors
with `decodeStoredPdfString`. Authenticated object-string decryption uses bounded
cipher blocks and the string crypt filter, including when the stream filter differs.
Default retained documents keep source strings buffered; select replacement-text
keys at document open time to cover inline and indirect named resources.
`PdfRetainedDocument.openStore(store, storage, { rootRef, infoRef })` reads an
existing `PdfMutableObjectStore`; the caller keeps ownership of that store.
Use `externalizeInlineImages: { minBytes: 1024, compress: true }` to move inline
image payloads into image objects while streaming page content through caller
storage. Resource collisions, shared contents and nested content groups preserve
the buffered editor's behavior. Save or copy with `normalizeContent: true` to
emit streams decoded by edits without encoded filters; untouched encoded streams
remain encoded.

`createRetainedPageCopy(document, indices, storage, options)` owns a copied graph
on caller storage. Use `openDocument()` to compose more retained operations or
`chunks()` for PDF output, then `close()` to release its backing. Stream length
references survive composition until the final save.

`copyRetainedPagesChunks(document, indices, storage, options)` emits a standalone
PDF for a synchronous or asynchronous iterable of zero-based page indices.
Set `version: "1.4"` to choose its PDF header version; generating object streams
requires at least PDF 1.5.
Metadata fields stream from the first source. Set `preserveInfo: true` to copy its complete Info dictionary, including dates, custom keys, and indirect values. Use `metadataSource(key)` with a
repeatable async string iterable to choose another source without collecting its
information map; it takes precedence over the convenience `metadata` object.
Use `pageRotation(document, index)` to override a source rotation before
indirect values are cloned. Use `pageBoxes(size, index)` to override copied
`mediaBox` and/or `cropBox` after cloning; `size` is the unrotated source size,
and returning `undefined` preserves both boxes. Each supplied box must contain
four finite coordinates. A selection can carry caller-backed `resourceState`
membership to preserve resource materialization across repeated batches.
Order and repeated pages are preserved, along with shared resources, forms,
optional content and document metadata. Links to repeated pages target the first
copy, including self-links; removing an extra copy leaves those links intact.
The single-page spelling
`copyRetainedPageChunks(document, pageIndex, storage, options)` remains available.
Selection records, source identity maps and target object bodies use caller
backing; the flat output page tree and encoded stream payloads stream in chunks.
To combine sources, pass a synchronous or asynchronous iterable of
`{ document, indices }` as `copyRetainedPagesChunks(sources, storage, options)`.
Each source is fully copied before the iterable resumes, so a source generator
can close that document and its input before opening the next. Metadata comes
from the first source unless `metadata` supplies an override; pass `{}` to keep
only the default producer. Forms accumulate with the ordinary page-copy behavior.
With `includeOutlines: true`, full-document selections flatten source outlines,
preserving titles and destinations with source offsets. Entries without a resolved
destination remain informational headings.
Traversal frames, outline records, title strings, and page-reference indexes use
caller storage. `document.streamOutlineDetails()` yields `pageIndex`, `level`, and
a repeatable `title()` string stream. `pageIndex` is `undefined` when an entry has
no resolved destination. Consume titles before closing the outer
iterator; document closure also releases their backing. `outlineDetails()` and
`outlines()` remain conveniences that collect one title at a time.

With `includePageLabels: true`, full-document selections retain source page labels
offset by the preceding copied pages. Label records and the final number tree use
caller storage and streamed output.

With `includeAttachments: true`, all source embedded files are merged; the first
occurrence of each filename wins. Attachment payloads are recompressed in bounded
chunks and staged before their source closes; the destination name tree streams
from caller-backed records.
Page and form reference lists remain on caller storage. Source-specific indexes
close after each source, and `maxPages` applies across the whole operation.
Page copying scans each source page tree once; outline destination resolution
may build an additional caller-backed page index. Supply `maxPages`, `maxObjects`,
`maxOutputBytes`, `maxRecursionDepth`, `chunkBytes` and `signal` as needed.
Individual COS arrays and dictionaries still materialize under parser limits.
Consume or return the iterator to release scratch storage, and stage output
before publishing it atomically.
