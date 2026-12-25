# Document conversion with pandoc

Turn a draft into the format its next reader needs. `pandoc` can take Markdown notes to a Word document for editing or a PDF for distribution, so a reporting workflow can reuse its source instead of maintaining separate copies by hand.

Use the shell command in a document pipeline or call the byte-oriented SDK from an application. Supported readers and writers share a document model; check format capabilities when the result must preserve tables, notes, images, or equations.

```mermaid
flowchart LR
    Need["Markdown report draft"] --> Action["pandoc: choose a supported output format"]
    Action --> Result["Editable document or PDF to share"]
```

| Task                     | Use                                       |
| ------------------------ | ----------------------------------------- |
| Convert Markdown to text | `pandoc -f commonmark -t plain /input.md` |
| Create a Word document   | `pandoc /input.md -o /report.docx`        |
| Create a PDF             | `pandoc /input.md -o /report.pdf`         |
| Convert notes or notebooks | `pandoc -f org -t ipynb /notes.org -o /notes.ipynb` |
| Export slide markup | `pandoc /talk.md -t revealjs -o /slides.html` |
| Publish styled HTML     | `pandoc /input.md -s --toc --toc-depth=2 --css=book.css --highlight-style=tango` |
| Reuse Word formatting   | `pandoc /input.md --reference-doc=brand.docx -o /report.docx` |

## Convert document bytes

```ts
import { convert } from "@poe-platform/safe-bash/commands/pandoc";

const result = await convert(
  [{ bytes: new TextEncoder().encode("# Hello\n") }],
  { from: "commonmark", to: "plain" },
  {}
);
```

The CLI infers Pandoc Markdown for `.md` and `.markdown` files, with the same extension defaults as stdin or `-f markdown`. Use `-f gfm` or a `.gfm` suffix for GitHub Flavored Markdown.

For shell pipelines, register `pandocCommands()` from the same module and run the commands above.

## Behavior and limits

Use `inspectFormats` and `formatCapabilities` to select supported reader/writer combinations. The SDK also exposes `readDocument`, `writeDocument`, and structured `PandocError` diagnostics. Format support is specific to the implemented document model, not full native Pandoc parity.

HTML templates support nested fields (`$author.name$`), conditionals, loops with `$sep$`, and chained `uppercase`/`lowercase` pipes. For example, `$for(author)$$author.name/uppercase$$sep$, $endfor$` joins author names. Inside a loop, `$it$` refers to the current item; interpolating a map prints `true`. Supply values with `--variable-json` or SDK `variables`, and the template with `--template` or SDK `template`.

Native AST, Jupyter notebooks (`ipynb`), Org, man, Typst, and JATS have readers and writers. Native handles document metadata and table tuples; notebooks preserve code and text outputs without executing cells. Org, man, Typst, and JATS cover prose, headings, emphasis, and code, with lists where supported. Unsupported constructs fail explicitly; Org includes, roff requests to load files, Typst evaluation, and XML DTDs are unavailable. Notebook attachments and nontext outputs require a separate resource conversion.

`revealjs`, `slidy`, `slideous`, `s5`, and `dzslides` export HTML slide markup. Load that markup with the corresponding presentation framework. Heading levels and horizontal rules determine slide boundaries; conversion does not fetch presentation assets.
`--metadata-file` accepts JSON and YAML maps, with later files and CLI metadata overriding earlier values. `--defaults` accepts publishing options, ordered JSON/Lua filters, bibliography files, and resource search directories. HTML supports repeated stylesheet links, table-of-contents depth, and the built-in highlight themes. Use `--syntax-highlighting=none` or the deprecated `--no-highlight` alias to keep code unhighlighted (`highlightStyle: "none"` in the SDK). DOCX reference files supply styles and page geometry; ODT reference files supply styles. ODT output preserves resolved Span font families, sizes, RGB text colors and backgrounds, including scoped family changes, explicit black text resets and transparent background resets. Resolved paragraph/Div styles preserve solid top, bottom, left and right borders in points with RGB colors, per-edge padding, and later `none` resets. Soffice HTML script spans retain their 80% size and signed baseline offsets without changing generic superscript or subscript defaults. Named Span identifiers, including empty HTML anchors, become point bookmarks in ODT so fragment links retain their destinations. Reference body text is never copied. These options are also available as `metadataFiles`, `tocDepth`, `css`, `highlightStyle`, and `referenceDoc` in the SDK.

DOCX preserves supported rich text, tables, footnotes/endnotes, bookmarks, links, and embedded raster images. Import reads final revision text and cached field/content-control results without evaluating fields, refreshing bindings, or changing the source. PPTX exports table captions, merged cells, column widths and alignment, multiple header rows and footers, including tables inside lists. Reference decks retain their content placeholder geometry and flow overflow into the next column. Markdown footnotes and EPUB note references survive supported round trips. PDF input extracts semantic text, tables, pictures, and supported link annotations.

DOCX exports supported TeX math as editable Word equations and imports Office Math fractions, scripts, radicals, matrices, delimiters, sums/integrals, equation arrays, accents, bars, limits, functions, and grouping braces as inline/display math nodes. HTML MathML rectangular matrices retain their rows, cells and fences through JSON and editable DOCX output. Unsupported matrix layouts (including labels, spans and unequal row lengths) fail before replacing the destination. Unsupported or malformed imported DOCX equations produce loss warnings; `--fail-if-warnings` stops before replacing the destination. Small caps survive supported JSON/HTML conversion but DOCX and PDF output reject them.

PDF output uses bundled fonts, OpenType text shaping, Unicode bidirectional layout, and supported raster codecs. Arabic, Hebrew, and combining sequences retain their logical text for extraction; missing font coverage and unsupported emoji sequences fail explicitly. Supported image dimensions preserve physical sizing. Media is not downloaded implicitly. Resources, JSON/Lua filters, and citation processing use supplied capabilities. Streaming Lua filters preserve exact signed 64-bit integers, wrapping arithmetic and logical shifts, and support `pcall` for errors raised by `error` or `assert`, preserving the error value; cancellation, resource limits, and capability failures still stop conversion. The citation engine is Frank Bennett's citeproc-js, licensed under CPAL or AGPL. Use `nocite: '@doe, @roe'` metadata to include uncited references, or `nocite: '@*'` to include the entire bibliography, even without body citations. Bibliography input supports CSL JSON and basic BibTeX entries; BibTeX string definitions and formatted citation affixes are unsupported. Supply CSL style and locale data when you need a particular citation style; the built-in defaults are minimal.

LaTeX tables support `l/c/r`, paragraph columns (`p{3cm}`, `m{2em}`, `b{.25\linewidth}`), `X`, repeated specifications (`*{2}{r}`), intercolumn spacing, and cell prefixes/suffixes. Positive multiples of `\linewidth` retain relative widths; absolute dimensions use automatic widths. Inline `\texttt` code decodes escaped punctuation, spaces, and hexadecimal `\char` literals, preserving code written by either LaTeX writer. Other constructs require an explicit raw/loss policy; macros and includes are not expanded inside code. TeX execution remains unavailable.

All exported default resource limits are `Infinity`. Set input, resource, output, AST, archive-expansion, page, image, and work limits for the conversion. See [the typed options](src/types.ts) for supported adapters and budgets.

For caller-backed conversions, `workingFiles.cacheBytes` inherits SafeFS `defaultStorageCacheBytes`. Multiple live page and integer-table caches add their memory costs; the per-cache budget is not a process-wide memory cap.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
