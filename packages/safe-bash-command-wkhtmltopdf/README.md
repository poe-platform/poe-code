# wkhtmltopdf

Turn a generated HTML report into a PDF the recipient can keep. `wkhtmltopdf` renders supported static text, tables, images, and CSS layout, removing a manual print-to-PDF step from a reporting workflow.

Use the built-in renderer for its supported document profile, supplying a font file when needed, or a trusted renderer for other layout capabilities within the adapter's admitted inputs and options.

```mermaid
flowchart LR
    Need["Generated static HTML report"] --> Action["wkhtmltopdf: render the supported layout"]
    Action --> Result["PDF ready to distribute"]
```

| Task                 | Command                                             |
| -------------------- | --------------------------------------------------- |
| Convert an HTML file | `wkhtmltopdf report.html report.pdf`                |
| Supply a CJK font    | `wkhtmltopdf --font-file fonts/report.ttf report.html report.pdf` |
| Use print CSS       | `wkhtmltopdf --print-media-type report.html report.pdf` |
| Scale body content   | `wkhtmltopdf --zoom 1.5 report.html report.pdf` |
| Choose page size     | `wkhtmltopdf --page-size A4 report.html report.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wkhtmltopdfCommands } from "@poe-platform/safe-bash/commands/wkhtmltopdf";

shell.use(wkhtmltopdfCommands());
const result = await shell.exec("wkhtmltopdf report.html report.pdf");
console.log(result.stdout);
```

## Behavior and limits

The default renderer handles static content and a limited CSS profile; it is not a browser. Unsupported layout features fail explicitly. Registration is opt-in, and `limits.maxPages` can cap the final page count. Tables use equal-width rectangular columns, optional `colspan`, and plain cell text with embedded PNGs. Row spans other than literal `rowspan="1"`, and nested semantic formatting (such as `<b>` or `<em>`) fail explicitly instead of being flattened. Table image rows and positioned or fixed-height boxes must fit one page. Widow/orphan and avoid-break controls are unsupported. Use a trusted renderer for browser table layout and pagination. Heading and paragraph links follow their measured text on each line. Links to input documents and their `id` or named anchors become internal PDF destinations; missing fragments are omitted. `--disable-internal-links` and `--disable-external-links` control each category separately. Relative external links resolve against the input VFS path or HTML `<base href>` unless `--keep-relative-links` is set; linked resources are never loaded. Flowing paragraphs paginate with supported font sizes, text colors, and links; images in body content and tables require valid base64 `data:image/png` sources. Local/remote image references, JPEG/GIF sources, and invalid PNGs fail with `UNSUPPORTED_CAPABILITY` without replacing existing output. Inline SVG supports plain `rect` and `text` elements with numeric geometry; other primitives, nested markup, paint attributes, transforms, and `viewBox` fail explicitly. Use a trusted renderer for broader image and SVG support. Ordered lists preserve `start`, `reversed`, and item `value` attributes, including nested lists. Integer attributes follow HTML decimal-prefix parsing and fallback rules; counters outside the safe integer range fail before replacing an existing output. Built-in fonts cover selectable WinAnsi text. `--encoding` selects a runtime-supported TextDecoder encoding for each input (UTF-8 by default). `--no-images` skips embedded images, including table images, without decoding their bytes; `--images` re-enables them. `--image-dpi N` caps embedded PNG resolution at N dots per inch (600 by default), preserving displayed size and transparency without upscaling smaller images. `--image-quality 0..100` encodes embedded PNGs as JPEG at the requested quality, retaining transparency as a PDF soft mask. Without this switch, PNG pixels remain lossless.

`--minimum-font-size N` clamps nonzero HTML text to at least `N` CSS pixels (16 pixels = 12 points), independent of output DPI. It applies before text measurement, wrapping, and pagination, preserves larger fonts and zero-sized text, and is scoped to each input. SVG text and point-sized headers/footers retain their own sizes.

`--zoom` scales body text, images, spacing, and link destinations for each input. Content wraps and paginates within the unchanged page size and margins; text headers and footers keep their requested size.

Text headers and footers use their requested point size (12 by default), measured left/center/right alignment within the horizontal margins, and spacing in millimetres outward from the body margins. Their rules share that spacing; furniture does not reduce the body area. Leave enough top/bottom margin for the chosen size and spacing. Font names select Helvetica, Times-Roman, Courier and their PDF bold/italic variants; Arial, Times New Roman and Courier New are aliases. Other font names fail explicitly. A supplied `--font-file` takes precedence for both drawing and measurement.

Furniture tokens are case-insensitive. `[page]`, `[frompage]`, `[topage]`, `[sitepage]` and `[sitepages]` describe document/object page numbers; `[title]` is the input HTML title and `[doctitle]` is the document title. `[section]`, `[subsection]` and `[subsubsection]` follow the first H1/H2/H3 on each page, retaining the previous value on pages without that heading level and starting empty. `[webpage]` retains the input operand. `[isodate]` uses the local calendar date, while `[date]` and `[time]` use the runtime's locale and time zone, captured once per conversion. Custom `--replace` tokens are supported; built-in token values take precedence. This static profile does not reproduce a particular Qt installation's fonts or locale formatting.

TOC conversion, HTML headers/footers (`--header-html`, `--footer-html`), custom TOC stylesheets (`--xsl-style-sheet`), and outline file output (`--dump-outline`) are unsupported, including with a trusted renderer. They fail with `UNSUPPORTED_CAPABILITY` before renderer invocation and preserve existing output files. Heading outlines and `--dump-default-toc-xsl` do not provide TOC conversion. See the [flag reference](FLAGS.md) for admission limits.

Inline styles and `<style>` rules support type, class, ID, universal, descendant, child, adjacent sibling, and `:first-child` selectors, with specificity, source order, and `!important`. Supported declarations cover font size, text color, static/relative/absolute block positioning, top/left offsets, margins, padding, width, height, and explicit page breaks. Lengths use `pt`, `px`, `in`, `cm`, `mm`, `pc`, or unitless zero. `--viewport-size WIDTHxHEIGHT` sets the HTML viewport in CSS pixels (positive integers up to 2147483647). Its width controls normal-flow wrapping; `vw`, `vh`, `vmin`, and `vmax` lengths use the supplied dimensions. Paper size, margins, and page breaks still follow the print settings; viewport height does not shorten PDF pages. Wide content is not automatically scaled to fit. Without this option, flow width follows the paper content area and viewport-relative units remain unsupported. Font size and text color inherit through inline content and table sections, rows, and cells. Individual table cells can override their text size and color.

Selector-free `@page` rules support `size` and page margins. Sizes accept A3, A4, A5, B4, B5, Letter, Legal, one or two absolute lengths, `auto`, and portrait/landscape orientation (alone or with a named size). Margins accept nonnegative absolute lengths in one-to-four-value shorthand or individual sides. Page declarations follow source order and `!important`, override CLI page settings for that HTML input, and apply to every page and copy; omitted settings and `size:auto` use CLI defaults. Margins must leave a positive content area. Named/pseudo pages, margin boxes, percentage/auto margins, and page rules nested inside other page rules remain unsupported.

`--print-media-type` selects print CSS for each input; the default selects screen CSS. `<style media="…">` and nested `@media` rules support media types (including `screen`, `print`, and `all`), comma-separated alternatives, `only`, and `not`. Matching rules retain source order, specificity, and `!important`, including supported `@page` declarations. Inactive rules are skipped. Media feature conditions such as `(min-width:600px)` remain unsupported.

CSS font-family/weight/style, text alignment, backgrounds, borders, `display:none`, relative units such as `%` and `em`, attribute/pseudo/sibling selectors, other at-rules (including `@font-face`), and external stylesheets are outside this profile. Unsupported matched declarations, selectors, and stylesheet sources fail with `UNSUPPORTED_CAPABILITY` before replacing the output; they do not silently degrade. Use a trusted renderer binding when a document needs these features or browser print layout.

`--disable-smart-shrinking` preserves the static renderer's CSS dimensions, including content wider than the print area; overflow beyond the physical page is clipped. The built-in renderer rejects explicit `--enable-smart-shrinking` and `--no-print-media-type` requests with `UNSUPPORTED_CAPABILITY`, preserving existing output. `--no-pdf-compression` emits uncompressed PDF streams. These other switches remain available as parsed settings for trusted injected renderers. `--enable-forms` creates editable PDF text/password fields, checkboxes, and multiline textarea fields, preserving names, values, readonly flags, and text length limits. Controls follow inline wrapping, page breaks, CSS sizing/positioning, and zoom. Form controls in tables, lists, preformatted blocks, and blockquotes require a trusted renderer. `--disable-forms` (the default) retains static output without interactive fields.


The adapter extension `--font-file path.ttf` embeds a caller-supplied TrueType font from the shell filesystem. It supports searchable Simplified Chinese such as `中文` alongside ASCII when the font covers every character. The single supplied face is used for text, headings, tables, and page furniture, including text measurements. It supports simple left-to-right Latin, Greek, Cyrillic, Armenian, Georgian, Ethiopic, Chinese, Japanese, Bopomofo and precomposed Korean text, plus common symbols when covered by the font. It does not provide CSS font selection, style variants, script shaping, or universal fallback. Other scripts (including Arabic, Hebrew and Indic scripts), combining marks, joining controls, variation sequences and decomposed Korean require a trusted renderer with shaping and bidi support and fail with `UNSUPPORTED_CAPABILITY`, even when the supplied font covers them. HTML `dir="rtl"`, `dir="auto"`, `<bdi>` and `<bdo>` also fail explicitly. Missing glyphs fail before publication. Failed rendering preserves existing output files and emits no partial PDF to stdout.

Font bytes share the input/resource limits (`limits.resources`), and parsed font memory also obeys `maxRetainedBytes` and the shared memory allowance. The SDK uses the same argument: `runWkhtmltopdf({ ...context, args: ["--font-file", "fonts/report.ttf", "report.html", "report.pdf"] })`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.

The CLI and `runWkhtmltopdf(context)` share `context.memoryBudget` with sibling and nested work. Input and font buffers, font parsing, HTML/CSS trees and layout, embedded-image work, PDF construction, and output staging reserve that caller-supplied allowance before allocation. Parsed HTML/layout and image scratch use conservative size estimates. Reservations retire on completion, failure, or cancellation; local resource, work, page, and output limits still apply. A trusted injected renderer receives the same allowance through `request.memoryBudget` and must reserve its own allocations. This accounts for explicit reservations, not filesystem backing, runtime overhead, native allocator internals, or process RSS.
