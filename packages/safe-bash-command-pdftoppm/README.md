# `@poe-platform/safe-bash/commands/pdftoppm`

`createPdftoppmCommand(options?)` creates one command, `createPdftoppmCommands(options?)` returns the command family, and `pdftoppmCommands(options?)` registers it as a shell plugin. `PdftoppmCommandsOptions` describes configuration; all three factories accept no arguments.

Zero-dependency Poppler `pdftoppm` page renderer for `@poe-platform/safe-bash` powered by `@poe-code/pdf-ast`. Render PDF pages to PNG, JPEG, TIFF, PPM, PGM, PBM, or SVG through the supplied filesystem without native Poppler binaries.

## Features

| Option | Description |
| --- | --- |
| `-png` / `-jpeg` / `-jpegcmyk` / `-gray` / `-mono` / `-svg` | Output format selection (including four-component CMYK JPEG; `.png`, `.jpg`, `.pgm`, `.pbm`, `.svg`, or `.ppm` default) |
| `-r <dpi>` / `-rx <dpi>` / `-ry <dpi>` | Configurable horizontal and vertical resolution (default `150` DPI) |
| `-scale-to` / `-scale-to-x` / `-scale-to-y` | Scale PDF axes before page rotation (supports `-1` proportional aspect-ratio scaling); `-scale-dimension-before-rotation` targets the rotated axes instead |
| `-f <page>` / `-l <page>` / `-o` / `-e` | First/last page range and odd/even page filtering |
| `-singlefile` / `-forcenum` / `-sep <char>` | Output single page without numeric suffix, force page number suffix, or customize separator |
| `-x` / `-y` / `-W` / `-H` / `-sz` / `-cropbox` | Pixel-level sub-region cropping and `/CropBox` bounding |
| `-upw <pw>` / `-opw <pw>` | Decrypt password-protected PDFs (`R2`–`R6` AES/RC4) |

`pdftoppm -mono` preserves midtones with a 4×4 ordered dither screen in both PBM and raster image output. It matches Poppler’s dispersed screen below 300 DPI; at higher resolutions it keeps the ordered screen instead of Poppler’s randomized clustered dots.

DeviceCMYK fills and strokes use the PDF.js SWOP approximation in TypeScript and
Rust (native and Wasm). Zero ink renders white; process black (`0 0 0 1`) renders
RGB `(44,46,53)`. CMYK is device-dependent: red (`0 1 1 0`) renders `(255,46,23)`
here, while PDFium's reference renders `(238,29,35)`. No external color profile is
required. `k`/`K` select DeviceCMYK for later `sc`/`SC` operations, and `q`/`Q`
save and restore both the colors and their color spaces.

PDF blend modes (including Multiply, Screen, and Difference) apply across paths,
text, images, and shading in TypeScript and Rust. Invalid or unsupported blend
selections fail without replacing the page output.
Visible annotation appearances render after page content in both TypeScript and
Rust, including named states such as `Off`, rotated appearances and reversed
annotation rectangles. Their bounding boxes clip paint, and page graphics state
does not leak into the appearances. Hidden and NoView flags are respected;
use `-hide-annotations` to render only the page content.

## Quick Start

```ts
import { createShell } from "@poe-platform/safe-bash";
import { pdftoppmPlugin } from "@poe-platform/safe-bash/commands/pdftoppm";

const shell = createShell({
  plugins: [pdftoppmPlugin()]
});

await shell.exec("pdftoppm -png -r 150 deck.pdf slide");
```

The workspace entrypoint exports `pdftoppmCommands()` for plugin registration,
`createPdftoppmCommands()` for the command collection, and
`createPdftoppmCommand()` for a single command. Each accepts an optional
`PdftoppmCommandsOptions` object; existing factory names remain available.

Configure `limits: { maxInputBytes: 16 * 1024 * 1024 }` to bound command input. `PdftoppmLimits` is exported for typed configuration; omitted limits default to `Infinity`. Long-running command loops and PDF page rasterization and pixel encoding yield to timers and cancellation, including Workers with frozen clocks.

Raster output uses retained PDF reads, fixed-size pixel windows and caller-backed
staging in `TMPDIR` (default `/tmp`). All pages finish rendering before output
publication, and each file is published atomically. Filesystem quota exhaustion
returns exit code `1` with an `I/O Error: ENOSPC` diagnostic; `-q` suppresses it.
Caller storage limits remain in force, and failed output publication preserves
an existing destination. Use an external filesystem
backend for large documents. Decoded image pixels and resampling levels use a
single lazy page cache per rendered page, bounded by SafeFS
`defaultStorageCacheBytes`, with caller-backed spill storage. Its resident page
payload is at most `floor(defaultStorageCacheBytes / pageBytes) * pageBytes`;
page width remains 16 KiB. The cache is released before the next page. This
budget also applies to Cairo PS/EPS image storage; it is not a whole-command
memory limit. PDF source/index caches, resources and nested paint captures
retain their own memory requirements, and memory filesystem backends also
retain spilled bytes.
Cairo PDF output copies selected pages through caller-backed storage, preserves
metadata, and streams the staged result to stdout or atomic file publication.
PDF crops select a top-left rectangle in points, preserve the source paper size
unless paper dimensions are requested, and center the selection, shrinking it
when needed to fit. Page content remains vector-based. Individual source COS values remain resident. PS/EPS output
paints the full rendered page as an RGB image (150 DPI by default, configurable
with `-r`, `-rx`, and `-ry`), including graphics, clipping, images and text. It
flattens transparency onto white and rasterizes vectors and text. The command
streams bounded pixel chunks through caller-backed storage; buffered convenience
runners collect the rendered page and output in memory. Cairo
raster formats share the retained pipeline and preserve their output naming,
color-conversion and error conventions. Opaque `pdftocairo -png -gray` output
uses 8-bit grayscale PNGs; `-png -mono` uses 1-bit grayscale PNGs.

Output parent directories must already exist. Only input file operands count as file reads; existing output files and filenames matching option values are not preloaded.

Unknown options, missing option values, invalid numeric values, and extra operands return exit code `99`. Omit the input filename or use `-` to read stdin. Empty PDF input returns exit code `1`.

SVG output in both commands uses retained input and streams paths, glyphs, clips,
images and transparency groups through caller-backed storage. Soft masks and
backdrop-dependent groups use tiled rasterization; ordinary paints remain vectors.
`pdftocairo -svg` preserves page dimensions in PDF points, independent of raster
resolution. Output naming, page selection and atomic publication match the existing commands.
