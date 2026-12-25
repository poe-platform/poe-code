# Terminal PNG Rust

Produce a readable terminal image from a saved transcript through a native renderer. This private Rust implementation interprets ANSI styling, lays out terminal cells with bundled fonts, and returns PNG bytes or writes the requested file.

Use it to attach a command example to documentation or review its appearance after the command has finished. The source text remains the input, so a live terminal window is not required for the capture.

```mermaid
flowchart LR
    Need["Saved command output with ANSI styles"] --> Work["Lay out terminal cells and<br/>rasterize natively"]
    Work --> Result["Attach the PNG to a document<br/>or visual review"]
```

## What you can do

| Capability                                             | API                     |
| ------------------------------------------------------ | ----------------------- |
| Interpret ANSI styles and terminal cursor controls     | `parseAnsi`             |
| Lay out colors, tabs and Unicode cell widths           | `renderSvg`             |
| Rasterize terminal SVG at four times zoom              | `renderPng`             |
| Render output and optionally publish a file atomically | `renderTerminalPng`     |
| Embed regular, bold and italic JetBrains Mono faces    | Font exports            |
| Render a saved ANSI transcript                         | `terminal-png-rust` CLI |

## Get started

```typescript
import { renderTerminalPng } from "terminal-png-rust";

const png = await renderTerminalPng("\x1b[32mPassed\x1b[0m\nAll checks complete", {
  padding: 16,
  window: true
});
```

```sh
terminal-png-rust transcript.ansi --output screenshot.png --padding 16
terminal-png-rust transcript.ansi --output screenshot.png --no-window
```

## Usage notes

Rust interprets UTF-16 terminal cells, SGR colors/styles, erase/cursor/save/restore
controls, and portable Unicode 17 grapheme boundaries. It owns SVG layout and
embedded fonts, TrueType character maps/outlines/composite glyphs and optional underline/strikeout metrics, antialiased
rasterization, PNG/Deflate encoding, render validation, output cleanup and CLI
values. Node supplies filesystem and executable transport. One napi-rs addon is
bundled; cores use std and own JSON code, with no runtime SDK or resvg fallback.
`font::subset_glyphs_async` produces bounded PDF font programs containing only
selected TrueType outlines and their composite dependencies, preserving original
glyph IDs, metrics and hinting. Use `Font::from_glyphs` to read these CID subsets.
Font and Unicode data licenses are included. Python bindings are not yet added.

The terminal SVG dialect supports rectangles, circles, ellipses, polygons,
transforms, groups, text/spans, colors, styles and bundled font outlines. Nested
SVG viewports apply placement and transformed clipping, including percentage
dimensions and `overflow: visible`. View boxes support centered `meet` and `none`;
other aspect-ratio alignments fail explicitly. Element opacity composites once,
separately from inherited fill opacity. General
SVG paths, clipping, gradients, masks, filters, strokes, rounded rectangles and
complex text shaping remain incomplete. Drawing budgets bound XML, dimensions,
glyphs, outlines and cumulative opacity-layer pixels (64 million). This private additive package keeps existing imports intact.

`png::decode_async`, `jpeg::decode_async` and `png::deflate_async` expose the same
codecs as cooperative futures. Their synchronous counterparts drive those same
implementations. CRC, inflation, filtering, pixel reconstruction and compression
yield in bounded batches, allowing a browser host to cancel between polls.

`photo_metadata::read` retains bounded standard EXIF camera, date, author, GPS,
Windows photo titles/comments/authors/keywords/subjects, XMP packets, IPTC records and
print-resolution fields from JPEG, PNG, TIFF and WebP. `photo_metadata::write`
attaches them to freshly encoded upright sRGB PNG/JPEG/TIFF pixels, correcting
orientation and dimensions and optionally swapping the resolution axes after a
quarter turn. GPS retention is explicit. Rebuilt directories omit embedded
thumbnails, maker notes, private TIFF payloads and source color profiles. XMP uses
namespace-aware geometry/color updates and GPS exclusion while retaining custom
properties and Unicode text. IPTC captions, authors and keywords survive export;
stale raster descriptors and previews are removed. JPEG, PNG and TIFF use their
standard XMP/IPTC framing, and WebP XMP is supported on import. JPEG Extended XMP
is reassembled with offset and MD5 checks; extension properties replace duplicates
in the standard packet. Large JPEG XMP exports use multiple segments. Combined
metadata is capped at 1 MiB; JPEG’s individual EXIF/IPTC segment limits still apply.

`gif::decode_async`, `bmp::decode_async` and `tiff::decode_async` share the shell's
first-party Rust raster decoders with the PDF writer. GIF exports the first
frame on its logical canvas, with unpainted pixels transparent as in browsers;
its animation callback preserves subsequent frame disposal. BMP supports CORE
and Windows RGB/bitfield headers, indexed pixels and bounded RLE8. Legacy 32-bit
RGB files with all-zero reserved bytes stay opaque; nonzero alpha planes retain
their transparency. TIFF exports
the first page and supports chunky bilevel/gray/RGB samples, 8/16-bit channels,
straight/associated alpha, strips/tiles, horizontal prediction, raw, PackBits,
LZW, Deflate, JPEG and CCITT compression. Unsupported BMP color profiles/RLE4
and TIFF palette/CMYK/separate-plane/color-profile encodings fail explicitly.
For a color-managed display, `tiff::Tiff::parse_for_png(bytes, limit)?.to_png()`
bakes in orientation and preserves a bounded RGB ICC profile in the PNG. The
display must apply that profile before editing pixels; ordinary TIFF pixel
decoding continues to reject profiles it cannot apply.
Truncated pixel data is never replaced with blank pixels. Office embedding
characterizes headers and retains original bytes, including profiles that the
PDF raster decoder does not support; it does not validate compressed payloads.

Independent Pillow/libtiff fixtures test decoded pixels, dimensions, alpha,
compression, memory boundaries and cooperative cancellation. Pandoc is a
comparison, with explicit exceptions where its TeX route crops GIF canvases,
misplaces BMP RLE8 deltas or mishandles associated-alpha/JPEG TIFFs.
