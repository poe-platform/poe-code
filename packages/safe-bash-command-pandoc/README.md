# safe-bash-command-pandoc

Convert documents in a virtual filesystem with Safe Bash, or pass bytes directly
to its document-conversion SDK. The implementation workspace stays private and
is bundled with Safe Bash.

```ts
import { convert } from "@poe-platform/safe-bash/commands/pandoc";

const result = await convert(
  [{ bytes: new TextEncoder().encode("# Hello\n") }],
  { from: "commonmark", to: "plain" },
  {}
);
```

The command exports `createPandocCommand`, `createPandocCommands`, and
`pandocCommands`, with `PandocCommandsOptions` and `PandocLimits`. Use
`shell.use(pandocCommands())` to register it. `createStandalonePandocCommand`
accepts explicit read/write callbacks for conversion without a Shell.

The SDK exposes `convert`, `readDocument`, `writeDocument`, `inspectFormats`,
`inspectCommand`, `formatCapabilities`, and `PandocError`. Inspect format
capabilities before conversion: support is format-specific and does not imply full native Pandoc
compatibility. DOCX output accepts raw `openxml` inlines. DOCX and PDF also preserve
supported semantic HTML embedded in Markdown: inline emphasis, breaks, links and images,
complete tables and code blocks, and containers around typed Markdown content.
Raw images use the same supplied resources, input-folder origins, limits and cancellation
as ordinary Markdown images. Comments are omitted. Unknown or interactive elements,
malformed scopes and presentation that the document model cannot preserve fail explicitly;
use a filter or export plugin to supply their document representation.
DOCX output preserves table column alignment and explicit widths, including cell alignment overrides. DOCX and PDF distinguish repeating column headers from section and row headings, including merged and mixed heading cells.
DOCX output preserves footnotes, including formatted paragraphs, links, lists, tables, and images in notes. Nested footnotes fail explicitly because Word does not permit them.
DOCX input preserves bold and italic from directly referenced character styles, with direct run properties (including explicit false values) taking precedence. Active single and double strikethrough both become strikeout; the document model does not distinguish the number of lines.
DOCX input reads final revision text: inserted and moved-to content retains its order and formatting; deleted and moved-from content is omitted. Conversion leaves the source document and its tracked changes untouched.
Direct small-cap formatting becomes `SmallCaps` in JSON and a `smallcaps` span in HTML, preserving the original text casing. DOCX and PDF output reject small caps explicitly.
DOCX input preserves footnote and endnote references and note text, including formatted paragraphs, hyperlinks, and tables. Each reference becomes a typed note, including repeated references; HTML and Markdown retain the matching note bodies. Embedded images retain their position, alt text, title, dimensions, and media bytes for extraction or further conversion. JSON output includes image references; the SDK document retains the media bytes.
VML text boxes retain their paragraphs, formatting, and links after the containing paragraph in plain, HTML, and Markdown output. Equivalent alternate representations are read once; floating visual positions are not preserved.
DOCX content controls retain their stored visible content, including nested controls and controls inside table cells. Form interactivity is omitted; bindings are never refreshed and produce a warning while preserving cached content. Legacy smart tags retain their visible text and inline formatting, including nested tags; annotation properties stay hidden. Simple fields retain their cached inline content and formatting, including dates and document properties; instructions stay hidden and field results are never recalculated.
DOCX input preserves static complex `HYPERLINK` fields with one quoted or unquoted target, including instructions split across runs and formatted labels. Fields are never evaluated and link destinations are never fetched; other field kinds retain their cached text. Malformed fields, hyperlink switches, nested complex fields, and complex fields spanning paragraphs fail explicitly.
DOCX and PDF writing use the shared Rust engines through WebAssembly. PDF embeds
PNG, JPEG, GIF, BMP and supported TIFF images using the same bounded Rust codecs
as native Safe Bash. GIF uses its first frame on the logical canvas; TIFF uses
its first page. BMP RLE8 and TIFF raw, PackBits, LZW, Deflate, JPEG and CCITT
compression are supported. Unsupported color profiles and malformed pixel data
fail explicitly. DOCX preserves original raster bytes after container validation;
it supports Office image profiles that the PDF decoder cannot render.
Both formats accept these raster types as embedded base64 image URLs in Markdown,
HTML and JSON, including streamed conversions. PDF applies PNG, JPEG and TIFF
orientation metadata to pixels and natural dimensions; authored display sizes remain intact.
DOCX uses Times New Roman for body text and Courier New for code, with explicit heading styles, paragraph spacing,
table padding, highlighting, and working internal bookmarks. DOCX imports retain internal links and their bookmark destinations in JSON, HTML, and Markdown. It preserves headings, bold/italic text, inline code, hyperlinks, lists,
tables, blockquotes, horizontal rules, strikeout, superscript, subscript, quotes,
and embedded raster images (including inline images in table cells). PPTX renders blockquotes as indented
content, preserves code, strikeout, superscript, subscript and quotes, and accepts
Div containers. PPTX table paragraphs preserve rich text and hyperlinks. RST writes Divs as containers and strikeout as a declared role
with the `strikeout` CSS class. PDF embeds Liberation Sans for body text, JetBrains Mono for code, and DejaVu Sans for additional glyph coverage. Bold, italic,
highlighting, super/subscripts, inline images, and internal links preserve their layout without system fonts.
DOCX preserves explicit LTR/RTL scopes and HTML inline direction overrides. PDF accepts ordinary LTR scopes; RTL scopes and directional overrides fail explicitly, including ASCII-only content. Unresolved HTML `dir=auto` and unsupported CSS bidi modes require an export plugin or explicit supported direction.
PDF text shaping is not available: scripts requiring shaping or bidirectional layout, and combining-mark sequences, return `E_CAPABILITY` instead of producing incorrect text. Precomposed Latin, Greek, Cyrillic, and supported symbols remain available; this PDF restriction does not apply to DOCX text.
ODT reads and writes headings, rich text, links, lists, simple tables, quotations,
code, rules, sections, and embedded raster images. The CLI infers `.odt` in both
directions; the SDK uses `from: "odt"` or `to: "odt"`. ODT preserves named text
style inheritance and repeated table cells; table spans and unsupported drawings
return diagnostics.
Other unsupported blocks and inlines return diagnostics. XLSX input becomes one named
table per sheet, retaining cached values and calculating missing formula results.
PDF input uses semantic text, tables and image extraction. Single-column PDFs keep
pictures between their surrounding text, across pages, with unchanged decoded pixels.
URI annotations on paragraphs and headings stay attached to their visible text labels.
Plain output uses link labels, spaces for soft breaks, four-column decimal list
prefixes, 72-character rules, and a final newline even for empty documents.
Bullet lists use the compact spacing of Pandoc 3.11. Markdown input expands tabs
to four-column tab stops before parsing, including inside code blocks.
Both `html` and `html5` accept HTML input and produce HTML5 output.
HTML input preserves head titles and author meta tags as Pandoc inline metadata.
HTML MathML preserves inline/display equations, fractions, roots and scripts as
math nodes; other MathML containers retain their text. HTML output renders simple
TeX math as text, emphasis, subscripts and superscripts. Unsupported formulas
retain escaped dollar-delimited TeX with a warning. Markdown output uses
TeX dollar delimiters. The `markdown` and `md` readers parse `$inline$` and
`$$display$$` math; `-tex_math_dollars` disables this extension.
DOCX exports this math as editable Word equations, preserving inline/display placement.
The bounded TeX subset includes ordinary identifiers and operators, braced groups,
subscripts and superscripts (including combined scripts), fractions, square roots,
sums, products, integrals, and the symbols listed by the shared
[Word math writer](../docx-ast-rust/src/math.rs). Unknown commands, environments,
text commands such as `\text`, malformed groups/scripts, and nesting beyond the
writer's 64-level limit fail before replacing the destination. JSON and SDK
Math nodes retain the original TeX source; DOCX stores editable Office Math.
DOCX input preserves basic Office Math text, fractions, subscripts and superscripts
(including combined and nested scripts) as inline or display Math nodes, including
equations in table cells. Unsupported or malformed equations produce a loss warning;
`--fail-if-warnings` stops conversion before replacing the destination.
The shell command infers omitted input and output formats from file extensions.
Stdin and extensionless inputs default to `markdown`; stdout and extensionless
outputs default to `html5`. Explicit `-f`/`-t` override inference; `--yes` is
not required.
`markdown`, `md`, `markdown_github`, `markdown_mmd`, `markdown_phpextra`, and
`commonmark_x` select the supported GFM reader and writer, including tables
and strikeout. The `.md` suffix also selects GFM, so pipe tables work without
an explicit input format. Use `-f commonmark` to read pipe-delimited lines as ordinary text, or `-f commonmark+pipe_tables` to recognize tables. File suffix inference is case-insensitive. GFM separates checkbox items from ordinary bullets; the Markdown reader keeps both in the same list. JSON preserves the checkbox symbols (☐ and ☒), and HTML renders labeled checkboxes.
Markdown and GFM output keep hard line breaks inside table cells as `<br />`, including breaks imported from Word. With `-raw_html`, the SDK rejects these breaks unless `lossy` is enabled; lossy conversion replaces each break with a space and reports `W_TABLE_LOSS`. The command uses lossy conversion; add `--fail-if-warnings` to reject the loss before replacing the destination.
`markdown_strict` selects the CommonMark reader and writer. These
compatibility names use the documented engine features; they do not enable
additional dialect-specific extensions, except that `markdown` and `md` output preserve
alphabetic and Roman ordered-list numbering (disable with `-fancy_lists`).
The `markdown` and `md` readers parse headed Pandoc simple tables using dash-defined
column widths and header alignment; disable this with `-simple_tables`.
The `markdown` and `md` readers parse Pandoc multiline tables with wrapped cells
and blank-separated rows; disable this with `-multiline_tables`.
The `markdown` and `md` readers parse rectangular Pandoc grid tables, including
headerless tables and multiline cells; disable this with `-grid_tables`.
The `markdown` and `md` readers keep bare URLs and email addresses as text;
enable links with `+autolink_bare_uris` or use `gfm`. Angle-bracket links remain supported.
The `gfm` reader preserves generated heading IDs in JSON, including repeated-heading
suffixes. Disable generation with `-f gfm-gfm_auto_identifiers`.
The `markdown` and `md` readers apply smart quotes, dashes, and ellipses; disable
this with `-f markdown-smart`. Code and escaped punctuation remain literal.
The `markdown` and `md` writers preserve citations such as `[@doe2020, p. 4]`,
including prefixes, suffixes, and author modes; disable with `-t markdown-citations`.
The `markdown` and `md` readers parse superscripts (`x^2^`) and subscripts
(`H~2~O`); disable with `-superscript` and `-subscript`. Spaces inside these
constructs must be escaped with a backslash.
The `markdown` and `md` readers parse leading `%` title, author, and date lines
into metadata; disable with `-f markdown-pandoc_title_block`.
YAML front matter strings become `MetaInlines`, preserving Markdown formatting
such as emphasis, strong text, and code, including inside lists and maps.
The `markdown` and `md` readers turn standalone images with nonempty alt text into
figures, using the alt text as the caption. Disable this with `-f markdown-implicit_figures`.
Markdown output keeps table captions attached using `: Caption` after the table, preserving inline formatting. Disable this with `-t markdown-table_captions`.
Markdown output preserves image width and height attributes such as `{width="50%" height="1in"}`;
disable this with `-t markdown-link_attributes`.
The `markdown` and `md` readers and writers preserve footnotes (`[^note]` with a matching
`[^note]:` definition), including formatted, multi-paragraph notes and notes in lists.
Writers generate numbered labels. Disable footnotes with `-footnotes`; writing notes
without the extension follows the usual explicit loss policy.
The `markdown` and `md` readers preserve `| ` line blocks, including empty lines
and indentation. Disable this with `-f markdown-line_blocks`.
The `markdown` and `md` readers support definition lists with `:` or `~`
markers, repeated definitions, and indented blocks; disable with `-definition_lists`.
The `markdown` and `md` readers and writers preserve bracketed spans (`[text]{#id .class}`),
including nested inline content and key/value attributes; disable with `-bracketed_spans`.
Inline HTML `<span>` tags also preserve attributes and Markdown children as native spans;
disable with `-native_spans`.
Code spans with raw format attributes (`` `<b>hi</b>`{=html} ``) become typed raw
inlines; Markdown output preserves their format tags using the same syntax. Disable
with `-raw_attribute`. Raw output follows the selected raw-content policy.
The `markdown` and `md` readers preserve fenced divs (`::: {.note}`), including
nested blocks, IDs, classes and key/value attributes; disable with `-fenced_divs`.
HTML div blocks retain their IDs, classes, attributes and child structure in the
`markdown` and `md` readers; disable with `-native_divs`.
Markdown headings preserve IDs, classes and key/value attributes (`# Heading {#custom .loud}`);
disable with `-f markdown-header_attributes`. Headings without explicit IDs receive
unique Pandoc identifiers in the AST, including JSON output; disable automatic IDs
with `-f markdown-auto_identifiers`.
Fenced code blocks also preserve IDs, classes and key/value attributes
(`{#demo .python}` after the opening fence); disable with `-fenced_code_attributes`.
HTML output places code-block attributes on `<pre>` and renders custom keys as
`data-` attributes, so `{key=value}` becomes `data-key="value"`.
The `markdown` and `md` readers recognize Roman ordered lists such as `iv. First`
and `v. Second`; disable this with `-fancy_lists`.
HTML ordered lists retain their `start` and `type` attributes when converted to JSON or Markdown. XLSX input uses the first row as table headers, preserves literal
cell whitespace, and calculates formulas whose results are missing.
Shell arguments accept `--read`/`-r` and `--write`/`-w` as format aliases,
attached short values such as `-fcommonmark -thtml -ooutput.html`, and bare
`-M draft` or `--metadata=draft` as boolean true. `-v` reports the same
TypeScript converter identity as `--version`.
`inspectCommand(args)` and the shell command also inspect bundled Pandoc 3.11
assets: `--list-highlight-languages`, `--list-highlight-styles`,
`--print-highlight-style STYLE` (all eight listed styles),
`-D html` / `--print-default-template=html5`, and
`--print-default-data-file=abbreviations` (also `templates/default.html5`).
HTML output highlights recognized fenced code languages by default, with line
anchors and styles in standalone documents. Unknown languages remain plain code.
Highlighting uses Highlight.js grammars with Pandoc token classes; token boundaries
can differ from native Pandoc's Skylighting grammars. Highlighted blocks are held
in memory individually, including when the rest of the document uses working files.
The static inspection assets do not enable template conversion.
Other templates/data files are unavailable; inspection never reads user files.
`--completion=bash` and `--bash-completion` emit Bash completion for the
TypeScript converter's supported options and configured format registry.

## Configuration

`ConversionOptions` requires `from` and `to`. Writer options are `yes` (explicit
metadata defaults), `standalone`, `metadata`, `metadataJson` (ordered maps; null
deletes keys), `metadataFiles` (explicit JSON inputs), `rawContent` (`reject`,
`escape`, or `retain`), `lossy`, and `failIfWarnings`. The CLI defaults to lossy
conversion, projecting unsupported container attributes with diagnostics; the SDK
remains strict unless `lossy: true` is selected. HTML raw blocks and inlines pass through HTML
output unchanged by default; incompatible raw inlines (such as TeX) are omitted.
Use `rawContent: "escape"` or `"reject"` to override
this behavior. Conversion does not sanitize raw HTML. `--fail-if-warnings` rejects these
diagnostics, and `--lossy` remains accepted for compatibility. Plain, CommonMark, and GFM output accept
`wrap` (`none`, `auto`, or `preserve`) and positive `columns` (default 72 when
wrapping is requested). Markdown wrapping preserves inline code, links, and fenced
blocks. Markdown aliases include `markdown`, `md`, `markdown_strict`,
`commonmark_x`, and `markdown_github`; file inference also accepts `.markdown`,
`.mkd`, `.mdown`, and `.mdwn`. CommonMark, GFM, RST, and LaTeX accept
`columns`, `standalone`, `metadata`, `toc`, `ascii`, `eol`, and `rawContent`;
output effects depend on the writer. Other wrapping writers, including HTML
and JSON, accept `none`. HTML accepts
`numberSections`, `toc` (linked contents in standalone output, through level 3),
and `ascii` (numeric entities). `shiftHeadingLevelBy` (−6 through 6) adjusts
headings, `stripComments` removes raw HTML comments while preserving code, and
`eol` (`lf`, `crlf`, or portable `native` = LF) selects text line endings.
The command exposes the corresponding hyphenated flags and accepts
`--standalone=false`. These options extend the bounded writers; they do not
imply complete native writer equivalence.

Local HTML templates use `template` (an `InputSource`) and `variables` (a JSON
map), with `$body$`, `$name$`, `$$`, `$if(name)$…$else$…$endif$`, and
`$for(name)$…$endfor$`. Partials, map interpolation, loop separators and other
template expressions are rejected. `includeInHeader`, `includeBeforeBody`, and
`includeAfterBody` accept ordered `InputSource` arrays; includes imply standalone
HTML unless a custom template is supplied. The corresponding flags are
`--template`, `--variable`/`-V`, `--variable-json`, `--include-in-header`/`-H`,
`--include-before-body`/`-B`, and `--include-after-body`/`-A`.
Short include flags accept attached paths, such as `-Hheader.html`.

`--defaults`/`-d` reads an explicitly named VFS YAML map. Use `from`/`reader` and
`to`/`writer` to select formats; explicit flags override scalar defaults.
Supported defaults cover the writer flags above, template variables, metadata,
include arrays, `input-files`, and `output-file`. Repeated defaults combine
ordered file lists and maps. YAML anchors and acyclic aliases are supported; unsafe
execution keys and cyclic values are refused. `limits.yamlAliases` optionally bounds
alias expansion per defaults file; omission or `Infinity` disables that budget.
`-dsettings.yaml` is also accepted. Explicit CLI operands replace `input-files`
defaults; `-` in that list reads the supplied stdin once.
SDK callers can use `resolveConversionArgs(args, files, signal, context)` with
explicit read/write callbacks, then pass its options and operands to `convert`
with the returned `limits` in the conversion context. Those remaining limits
keep defaults, templates, includes and document inputs within one budget.
`fileScope`/`--file-scope` parses document operands separately.
`sandbox`/`--sandbox` retains explicit VFS authority and never provides a native
Pandoc sandbox or additional filesystem isolation.

Resources use `resourcePath` (ordered VFS directories) and `extractMedia` (VFS
output directory). RTF embeds local pictures from the configured VFS, using each
input document’s directory or `resourcePath`; `extractMedia` is optional. SDK callers
can also supply embedded resources or an explicit resolver. PNG/JPEG pictures preserve
explicit `width` and `height` in `in`, `pt`, `cm`, `mm` or `px`, including DOCX display
sizes; a single dimension preserves the raster aspect ratio. Unsupported image
metadata and invalid dimensions fail explicitly. RTF input preserves positive
`picwgoal`/`pichgoal` display sizes (1440 twips per inch); omitted goals retain
intrinsic image sizing. Non-default picture crop and scale controls fail explicitly.
No media is downloaded implicitly. PDF options are `pdf`
(`pageSize`: `a4` or `letter`; `orientation`: `portrait` or `landscape`; `margin`,
`font`, `fontSize`, `lineHeight`), `pdfPage` (`width`, `height`, `margin`, in points),
and `pdfFonts` (ordered supplied font inputs). The packaged named fonts are `sans` (default) and `mono`;
`serif` requires an explicit supplied font. PDF preserves bold, italic, underline,
strikeout, horizontal rules, and left/center/right table alignment. Bold and
italic use synthetic styling of the supplied font. PDF also preserves alphabetic
and Roman list numbering, merged cells, and nested tables with headings, code,
lists, quotations, and rules inside cells. Tables support at most 64 columns;
vertically merged groups must fit a printable page. Intermediate table-body
headers and row-header columns retain header emphasis without repeating as leading table headers. EPUB options are `epub.title`,
`epub.language`, `epub.identifier`, and `epub.chapterLevel` (1–6).
EPUB conversion requires no `--yes`: missing metadata defaults to the first
heading (or `Untitled`), language `en-US`, and a deterministic content identifier.
Explicit publication metadata takes precedence.
EPUB footnotes retain their note references and text through Word round trips;
return links remain navigable in EPUB without becoming part of the imported note.

`ConversionContext` accepts `resourceFiles`, `resourceCwd`, `resources`, `reader`,
`writer`, `output`, `signal`, `yield`, and `limits`. Output supports atomic
publication or an explicitly supplied streaming destination; streaming output
can remain partial after failure. Inputs contain `bytes` or `chunks`, with
optional `source` and `base`. File adapters prefer the caller’s `readStream`
capability for document operands, defaults, metadata, templates, includes, fonts,
and local image resources. `CommandInputs.readFile` remains a compatibility
fallback. File reads are lazy and close on cancellation or budget failure; the
`convert` convenience API retains document ASTs and output in memory.

`convertToOutput(inputs, options, {output, workingFiles})` returns an output summary
instead of a complete payload. Its CSV/TSV → HTML, Pandoc JSON and plain text paths use a bounded
page cache and the caller’s safe-fs backing storage for source data and table
widths; individual fields can exceed the cache. `workingFiles` supplies a native
`FuseFileSystem` as `fs` (for example, `createMemoryFuseFileSystem()`), an
absolute `directory`, and optional `cacheBytes` (inherits safe-fs `defaultStorageCacheBytes`, in 16 KiB
pages). Use an external filesystem backend for large data: a memory filesystem
still retains the backing bytes in RAM. No host scratch directory is used.
Pandoc JSON stores tree nodes, parent links, subtree boundaries and string contents
in that backing store. Construction and serialization keep no resident document
index or traversal stack; long fields retain their original inline semantics.

Single-input JSON → JSON conversion also retains the complete wire document in
caller storage. Strings, nesting state, duplicate-key indexes, schema traversal,
table-span occupancy, and numeric metadata-key ordering do not require resident
document collections. Output preserves constructor bytes and binary64 numeric
semantics, validates the complete document before publication, and preflights
finite output budgets. Retained JSON conversions support finite `inputBytes`, `outputBytes`, `work`,
`diagnostics`, `fonts`, `includes`, `images`, `binaryBytes`, `layoutWork`, `parts`,
`compressedBytes`, `expandedBytes`, `resources`, `resourceBytes`, `tableRows`,
`tableColumns`, `tableFieldText`, `tableCells`, `attributes`, `depth`, `nodes`, and `text`,
line endings, and the same non-transforming options as the table path. It uses
two page caches of at most `cacheBytes` each, plus integer-table caches using shared defaults.
JSON/RTF/CSV/TSV → JSON, plain, HTML, RST, CommonMark/GFM, LaTeX, RTF and ODT
retain finite `references` limits through SDK and command. This includes supported
writer options, metadata, streamed JSON/Lua filters, templates/includes and image
resource search/embedding. Input acquisition, decoding, parser edges, table spans,
resource deduplication and output checks preserve native budget diagnostics.
JSON/RTF/CSV/TSV → JSON/plain/HTML/RST/CommonMark/GFM/LaTeX/RTF/ODT also supports finite `retainedBytes` with LF/native/CRLF
line endings, heading shifts and HTML-comment removal, plus supported standalone,
ASCII, contents, numbering, wrapping and raw-content options, metadata overrides
and JSON metadata files, streamed JSON/Lua filters, and HTML templates/includes
with variables and image resource search/embedding (JSON/RTF accept one input). CSV/TSV retain
multiple operands, ragged rows and literal cell text with native acquisition, decoder
and cell-construction quota order. RTF retains token, font, run and picture quota
charges, including binary picture payloads. Plain output includes wrapping, indentation
and explicit raw-source policies. HTML supports standalone output, contents,
numbering, ASCII escaping and source metadata. CommonMark includes wrapping and
reference links; GFM includes nested cell and caption projections. LaTeX includes
standalone metadata, labels, notes and repeated table headers. RTF includes streamed
PNG/JPEG resources, search paths and collision-safe resource names. ODT includes
XML escaping, nested blocks, image resources and archive output. Acquisition, decoding, parsing, AST
normalization and output encoding keep their existing cumulative quota charges
while document data lives in caller storage. Output sink writes preserve native
4096-byte accounting and failures. Other reader/writer pairs and citeproc still use
the compatibility path. JSON/RTF reject multiple operands before reading input. Zero-input SDK conversions
also use caller storage for the retained writers above, including filter responses
and metadata, regardless of the selected reader.
MediaWiki operands, including separate file-scope documents, also use these retained writers, including finite byte
and reference quotas, JSON/Lua filters, templates and metadata. Source spans,
paragraphs, code blocks, tables, lists and nested inline continuations use caller
storage. File-scope images preserve each operand’s source through metadata merges,
Lua filters and heading/comment transformations.
JSON `metadataFiles` merge into retained generations before filters. File contents,
merge keys, duplicate-key indexes and recursive map/list work stay in caller
storage; null deletion, last-key-wins JSON parsing and native number conversion
are preserved. One file is retired before the next is acquired. Merging uses at
most seven page caches, each bounded by `cacheBytes`, plus integer-table caches using shared defaults.
`metadataJson` option layers share one retained snapshot and merge directly from
it after metadata files, before filters. They add two page caches independently
of layer count and do not count resident option values as input bytes. The SDK
map and one immediate key enumeration remain resident at admission, as with
template variables. Typed SDK `metadata` maps also retain their snapshot,
schema validation, enum translation and recursive merges after JSON layers.
Their caller-owned graph, one immediate own-key vector and one property name
remain admission costs; traversal and table geometry live in storage. They add
one wire page cache plus the shared option scratch cache after admission.
RTF/ODT retain image origins through typed merges and Lua filters: replacement
images use caller resource settings while unchanged images keep their input base.
HTML `includeInHeader`, `includeBeforeBody`, and `includeAfterBody` inputs also
stream into caller storage before document acquisition. Include replacement
generations use one additional page cache, preserve raw text and replacement
tokens, and retire before output commit. CLI `-H`, `-B`, and `-A` use this same
path. Custom HTML templates retain their source, block continuations, body and
output in the same caller storage. Variable values and nested loop bindings use
one additional page cache. The SDK's `variables` object is already resident at
entry; admission additionally enumerates one object's keys at a time and reads
one complete property name. It avoids cloning the value graph and stores its
traversal state externally. CLI `-V` and `--variable-json` use the same retained
conversion path; CLI option parsing still constructs the input map.
JSON filters with `applyJsonStream` also use retained generations: each validated
response replaces the prior document before the next filter starts. At most five
page caches coexist (two document pairs and one response spool), independently
of filter count. Filter image-origin admission currently materializes each URI;
the trusted runtime's own document state is separate and must be measured.
Single-input RTF → JSON/plain/HTML/CommonMark/GFM/RST/LaTeX/RTF/ODT also uses caller-backed
source, parser state, document nodes and real Lua or JSON filters. Embedded picture
bytes stay in caller storage independently of filter document generations; JSON
output continues to reject resource sidecars even after a filter removes the images.
Embedded pictures survive Lua filter generations; JSON filters reject relative
image targets whose origin cannot be preserved. Finite font-count, include-count, image-count, binary-byte,
layout-work, archive-part, compressed-byte and expanded-byte budgets also retain
this path and their existing failures. ODT members remain in caller storage while
document validation precedes package-budget admission.
HTML image embedding (`embedResources: true` or `--embed-resources`) streams
image bytes and base64 text through caller storage, including local VFS images
and pictures retained from RTF. Templates and Lua image origins are preserved.
Finite retained-byte budgets on these image paths still use the compatibility path.
Single-input JSON → plain text uses the same retained document and streaming
JSON filters. Its writer jobs, diagnostic paths, intermediate text, wrapping and
indentation use caller storage, including long words and nested lists. It preserves
the existing plain writer's constructors, raw-content policy and diagnostics.
Rendering uses three page caches (the document pair and writer); filter validation
still uses up to five. Plain text accepts `wrap` and `columns` on these paths.
JSON → JSON/plain/HTML also supports `shiftHeadingLevelBy` and `stripComments` through
caller-backed rewrite jobs and scalar slices. Rewrites run after filters, retain
both generations only until the old one is retired, and use at most four page
caches plus integer-table caches using shared defaults. Metadata remains unchanged by these block
transformations, matching the convenience converter.
Single-input JSON → HTML retains writer calls, output, heading identifiers,
footnotes, attributes and table occupancy in caller storage. It supports the
existing HTML constructors, URL/attribute policy, raw-content diagnostics,
`standalone`, `toc`, `numberSections`, `ascii` and line endings. Unicode heading
normalization and duplicate identifiers stay bounded even for long text. Rendering
uses three page caches plus integer-table caches using shared defaults; filter validation still uses up
to five. The SDK and command select this path with the same options.
JSON and CSV/TSV → CommonMark/GFM retain writer continuations, intermediate text,
code fences, link-reference collision indexes and table-span occupancy in caller
storage. Markdown aliases and extension switches, wrapping, task markers, rich
tables, loss diagnostics and post-filter transforms preserve the existing writer
behavior. Long targets, code runs and nesting do not grow resident writer state;
the document pair and writer use three page caches plus integer-table caches using shared defaults.
JSON and CSV/TSV → RST also retain writer continuations, source-name collision
checks, identifiers, notes, tables and output in caller storage. Existing roles,
list-table rules, indentation, projections and diagnostics remain available; long
name searches keep their pattern and failure links in caller pages.
JSON and CSV/TSV → LaTeX retain labels, deferred notes, table columns/span
occupancy, repeated headers, writer jobs and output in caller storage. The fixed
standalone preamble, document metadata, math allowlist and URL/image-path checks
keep their existing behavior. Legacy filters and finite retained-byte budgets continue through the compatibility converter.

JSON and CSV/TSV → RTF retain writer continuations, sorted font/color indexes,
list definitions, table columns and output in caller storage. RTF export separates
adjacent tables with a non-table paragraph, preserving each table's rows and cells.
Local pictures use
`resourceFiles.readStream`, honoring ordered `resourcePath` directories; data URI decoding, PNG validation and JPEG decoding
also use bounded transfers and caller backing storage. Custom image providers can
supply `resources.resolveStream(id, base, signal)` as an async byte iterable for
retained RTF and ODT output. Each chunk is consumed into caller storage before the
next pull, so producers may reuse their buffers. Cancellation calls the producer’s
`return()` directly, even with a pending pull or cancellation during stream creation.
Pending destination writes also release the conversion wait on cancellation or context
closure, without accepting another chunk.
Resolvers should honor `signal` while waiting for data. For large identifiers,
provide `resources.resolveSource(id, base, signal)` instead: `id.length` counts
UTF-16 code units and `id.chunks()` replays the identifier in chunks of at most
4096 units without collecting it. Chunk boundaries may split surrogate pairs;
consume the identifier before the returned byte stream finishes.
Retained writers prefer `resolveSource`, then `resolveStream`, then `resolve`.
Source-only and stream-only providers also work with buffered convenience APIs,
which collect their bytes when required by an adapter. Explicit
byte-only `resolve` and `readFile` capabilities remain buffering boundaries.
For filesystem resources, image query strings and fragments stay in caller storage
through identity and budget accounting, including embedded HTML output. Filesystem
paths, diagnostic messages and legacy string resolver IDs still materialize; this does not
qualify all resource handling or conversion formats for bounded Worker memory.
Malformed base64 image data reports `E_RESOURCE` consistently across both paths.

JSON and CSV/TSV → ODT retain XML continuations, list styles, image indexes and
ZIP members in caller storage. PNG, JPEG, GIF, BMP and TIFF metadata use bounded
source reads; TIFF directory traversal also uses caller storage. Image dimensions
are parsed incrementally. The output preserves package member order, image density,
XML escaping and warning rejection. Other ODT input and compatibility paths still
materialize documents; the Worker measurement plan remains incomplete.

For media extraction, supply `workingFiles` and `resourceFiles.writeStream` to
spool external resources in caller storage and publish them in 16 KiB chunks.
The publisher must consume through EOF, await writes, and honor exclusive
creation (`flag: "wx"`). The command uses atomic streaming publication when the
injected provider advertises it. Resource resolution, preflight collision checks,
and cleanup remain in effect. Embedded image conversion and providers exposing
only `writeFile` still use byte buffers; the document AST and resource name index
remain resident. Resource byte budgets remain cumulative across streamed reads.

EPUB reads also accept `workingFiles` through `readDocument` and `convert`.
Streamed archives and expanded ZIP members use the bounded page cache and caller
backing storage, including ZIP names, span validation and member locations;
unused members are still CRC-checked. XML parts feed the parser incrementally.
Retained-byte admission charges the archive cache and, for each XML part, twice
the effective cache budget plus an 8 KiB working buffer. The effective budget is
`workingFiles.cacheBytes ?? defaultStorageCacheBytes`; XML preserves explicit
caller budgets.
For `convertToOutput` from EPUB to plain text, HTML, Markdown, RST, LaTeX, RTF,
ODT or JSON with `workingFiles`, XML trees,
chapter/note ASTs, publication metadata and navigation use caller backing storage;
media stays replayable from the archive. Cross-chapter notes, finite budgets and
streamed JSON/Lua filters use that retained route. EPUB property, note, navigation
and relation token lists are scanned with a fixed control vocabulary. Fallback
chains share validated suffixes in caller storage, avoiding repeated chain walks.
Individual URI/manifest identity and other control values still use strings.
Language and direction survive filters and reach the writers; JSON rejects these fields as in the convenience API. Other EPUB output
pairs and buffering convenience APIs still materialize trees and resources.

CSV/TSV also feeds the retained filter and writer pipeline, including multiple
inputs, chained `applyJsonStream` filters, heading/comment transforms and standalone
HTML options. Filters see all input tables before transforms run. Source retirement
precedes output commit, including cleanup failure and cancellation.

The unfiltered backed CSV/TSV paths support line endings (and ASCII conversion for HTML) and finite
`inputBytes`, `outputBytes`, `tableRows`, `tableColumns`, `tableCells`, and
`tableFieldText` limits. With filters, finite input/output, work, diagnostics, font, include, image, binary-byte,
layout-work, archive-part, compressed-byte, expanded-byte, resource-count and resource-byte budgets are supported;
finite row, column and field-text limits remain on the retained reader path, including typed metadata.
Finite table-cell budgets with filters still use the compatibility converter. Limits for unrelated formats
(`glyphs`, `pages`, `objects`, `xmlDepth`, `xmlNodes`, `macros`, `directives`, `entities`,
`entityBytes`, `yamlAliases`) do not force these retained conversions to buffer.
Additional transformations, other finite limits,
and other format pairs
currently use the existing buffered converter. With `workingFiles`, `convertToOutput`
also retains Markdown source and body nodes, including joined and file-scoped
operands, for JSON, plain text, HTML, Markdown, RST, LaTeX, RTF and ODT using the
supported retained options.
Filters must expose `applyJsonStream`, including the streamed Lua capability.
YAML frontmatter, file-scoped metadata merging and image-source identities use
backing storage. YAML source, collections, aliases and typed metadata are processed
with bounded working buffers. `workingFiles.cacheBytes` bounds backing-page caches,
not total conversion memory. The Safe Bash command uses the
output-only API for stdout and selects backing storage in the injected filesystem
at `TMPDIR` or the command directory. `-o` streams into the supplied filesystem’s atomic
`publish` operation with retained parent authority and a revision receipt. A backend
without atomic publication rejects file output before reading the input. SDK hosts can use
`createFileOutput(fs, path, {expected, parent, maxBytes, signal})` with
`convertToOutput`; the sink retains the supplied publication guards and waits for
commit before completing. Standalone hosts can pass `workingFiles` to
`createStandalonePandocCommand` explicitly. For standalone file output, supply
`CommandInputs.createOutput(path, signal)` returning a streaming sink such as
`createFileOutput`. The host supplies path resolution and publication guards;
the adapter creates the sink lazily after preflight and awaits commit or cleanup.
This capability takes precedence over `writeFile`, which remains a buffered
compatibility option. These remaining buffered paths are
not yet suitable for files larger than Worker memory.

Conversion-only `filters` is an ordered list of `{kind: "json", path}`,
`{kind: "lua", path}`, or `{kind: "citeproc"}` requests. Shell equivalents are
`--filter`/`-F`, `--lua-filter`/`-L`, and `--citeproc`/`-C`.
Supply `ConversionContext.filters.apply(document, request, context)` (or the
same capability to `createPandocCommand`) to process them after metadata merges
and before writing. The callback receives the target format as `context.to`.
An optional `supports(request)` check rejects unsupported requests before any
input is acquired. Requests are snapshotted before these checks. Returned documents
are validated with the conversion limits; cancellation and callback errors prevent publication. Without an
explicit capability these requests fail `E_CAPABILITY` before input acquisition.
Paths identify requests for the trusted adapter; they never enable implicit
host execution, filesystem access, or citation support.

`createJsonFilterCapability(runtime)` adapts an explicitly supplied JSON-filter
runtime to this capability. Its `run({path, args, stdin, stdout, signal})` method
receives Pandoc JSON API `[1,23,1,2]` bytes and the base target writer name as its
sole argument (extension suffixes are removed; aliases are preserved). Await `stdout.write(bytes)` for each output chunk and return the numeric
exit status after runtime cleanup. Alternatively, supply
`runStream({path, args, stdin, stdout, signal})`, whose `stdin` is an async byte
iterable. This enables retained JSON conversion in `convertToOutput`; the CLI
also streams interpreter input and output. The adapter slices input and output
into owned chunks of at most 16 KiB, allows one outstanding output write, and
closes unread input on completion. Runtimes must await writes and honor aborts.
Providing both methods preserves legacy document calls while using `runStream`
for retained conversions.
The runtime always receives a scoped cancellation signal: caller cancellation and
output-write failures abort it, and it closes when the runtime returns or throws.
Output is copied and charged against shared input budgets (and retained-byte
budgets on the compatibility path), then decoded and validated before the next filter or
writer runs. Invalid JSON, nonzero status, cancellation, and limit failures prevent
publication. Document-level resources, language, and direction stay outside the
JSON protocol and are preserved across filters. Source documents with relative
image targets are rejected because their source-directory information cannot survive
arbitrary JSON filtering. Absolute and URL image targets retain their existing writer
and resource policies. Lua uses the explicit capability below. For genuine CSL
citations and bibliography, import `createCiteprocFilterCapability` from
`@poe-platform/safe-bash/commands/pandoc` and supply `{style, locale, references}`. Here
`style` and `locale` are CSL XML strings and `references` is an array of CSL JSON
items with unique string IDs. Pass the result as `filters`; `--citeproc` and `-C`
then process Markdown citations or citation-bearing Pandoc JSON. Markdown and `md`
read citations by default; use `markdown-citations` to keep them literal or
`gfm+citations` to enable them in GFM. Processing includes author suppression, textual
citations and note styles, and append the bibliography. Prefixes and suffixes
currently require plain text. No styles, locales or bibliography files are fetched.
Use trusted CSL data: citeproc-js runs synchronously without instruction isolation.
The engine is Frank Bennett's citeproc-js, licensed under CPAL or AGPL.

The Safe Bash plugin accepts the same capability as `pandocCommands({filters})`.
For example, with your already configured `jsonRuntime`:

```ts
import {createJsonFilterCapability} from "@poe-platform/safe-bash/commands/pandoc";
import {pandocCommands} from "@poe-platform/safe-bash/commands/pandoc";

const filters = createJsonFilterCapability(jsonRuntime);
shell.use(pandocCommands({filters}));
await shell.exec("pandoc -f commonmark -t html -F ./identity.py sample.md");
```

The runtime owns filter loading and execution. Registration does not grant it
filesystem or process authority, install an interpreter, or enable ambient lookup.

Local Lua AST filters can run in the supplied JavaScript Lua VM. Configure a
stream reader for trusted scripts, then pass the capability to the SDK or shell plugin:

```ts
import {createLuaFilterCapability} from "@poe-platform/safe-bash/commands/pandoc";
import {readFuseStream} from "@poe-platform/safe-fs/core";
const filters = createLuaFilterCapability({
  readStream: (path, signal) => readFuseStream(configuredFileSystem, path, {signal, chunkSize: 65536})
});
await convert([{bytes: new TextEncoder().encode("Hello")}], {
  from: "commonmark", to: "html", filters: [{kind: "lua", path: "uppercase.lua"}]
}, {filters});
// uppercase.lua: function Str(el) el.text = string.upper(el.text); return el end
```

The VM exposes basic Lua, string, table, math and UTF-8 libraries and `FORMAT`.
Its bundled VM works without Node globals or built-in modules, including in Workers.
The stream reader compiles source incrementally, without collecting the script first.
Compiler-owned source copies are capped at 64 KiB even when a reader supplies larger
chunks; source bytes count toward cooperative work and cancellation checkpoints.
The shell uses the injected filesystem’s stream reader when available; an explicitly
buffered reader remains supported for compatibility. For the retained JSON/CSV
conversion routes targeting JSON, plain text, HTML, Markdown, RST, LaTeX, RTF or ODT,
and the RTF text conversions described above,
`convertToOutput` with `workingFiles` runs Lua through caller-backed
compiler, VM, tables, strings and document storage with fixed page caches. Use an
external safe-fs backend for large files. RTF/ODT preserve image-origin sidecars in caller storage, including unchanged
targets across filter generations and post-filter transformations. Other conversion routes and the buffered
`apply` convenience API still use the resident VM; streaming source alone does not
bound their allocations. Streams close after compilation, syntax errors or cancellation.

For bounded diagnostic delivery, configure `onError(error, message)` on the Lua
capability and consume the async byte stream inside that callback. It runs before
scratch storage closes; the same error is then thrown by conversion. The command
writes these chunks to stderr. Without `onError`, the SDK collects the error text
into `Error.message` for compatibility. Retaining the iterator after the callback
returns is unsupported.

Neither VM exposes host filesystem/process libraries. Conversion work limits,
yield checkpoints and timer cancellation apply to retained execution, including
native library loops and callbacks. Use trusted scripts; this is not an isolation
boundary. `readStream` takes precedence when both readers are supplied.
Both `createLuaFilterCapability({readFile})`
and `createLuaFilterCapability(loadScript)` accept the same filters. Their buffered
results are snapshotted before runtime setup yields, so later reader buffer reuse
cannot change the acquired script. Prefer `readStream` for bounded acquisition. Define global
callbacks, return one callback table, or return a list of tables to run in order.
Within each table, inline callbacks run before `Inlines`, block callbacks, `Blocks`,
`Meta`, and `Pandoc`. Callback identities remain fixed if the script changes globals.

Callbacks cover the document's inline and block elements, including headers,
paragraphs, code, links, images, spans, divs, lists, tables, and raw content.
Return an element, a replacement list (empty deletes the element), or nil to
preserve the original. Use `pandoc.Header`, `pandoc.Para`, `pandoc.Plain`,
`pandoc.Code`, `pandoc.CodeBlock`, `pandoc.Link`, `pandoc.Image`, `pandoc.Span`,
`pandoc.Div`, `pandoc.RawInline`, `pandoc.RawBlock`, and the inline constructors
such as `pandoc.Str` and `pandoc.Emph` to create replacements. `pandoc.List`
provides list operations; `pandoc.utils.stringify` extracts text from elements.
For example:

```lua
return {
  {Header = function(el) el.level = 2; return el end},
  {Para = function(el) return pandoc.Plain(el.content) end}
}
```

`FORMAT` contains the target writer name without extension suffixes and is
available while the script loads. Scripts run in a fresh VM; script bytes and
returned AST values share conversion budgets. This capability does not process
citeproc; use the separate CSL capability above.

`limits` configures optional resource budgets. EPUB, ODT, and PPTX archive paths and
text metadata use `text`; binary archive metadata uses `binaryBytes`. Every exported `defaultLimits` value
is `Infinity` (disabled); finite limits accept nonnegative safe integers, and explicit `Infinity` is accepted: `inputBytes`,
`resourceBytes`, `outputBytes`, `nodes`, `depth`, `work`, `retainedBytes`, `text`,
`attributes`, `tableCells`, `tableFieldText`, `tableRows`, `tableColumns`,
`resources`, `diagnostics`, `references`, `entities`, `entityBytes`,
`compressedBytes`, `expandedBytes`, `parts`, `xmlDepth`, `xmlNodes`, `binaryBytes`,
`macros`, `includes`, `directives`, `fonts`, `glyphs`, `pages`, `objects`, `images`,
and `layoutWork`. See [the exported types](src/types.ts) for adapter contracts.

## Environment variables

The runtime exposes no environment variables. The RST development conformance
runner accepts `PANDOC_DOCUTILS_PYTHON` to select its Python executable (default:
`python3`).
