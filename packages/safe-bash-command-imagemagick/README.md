# ImageMagick commands

Prepare images for the document, report, or interface a workflow is building. The ImageMagick command family can resize oversized inputs, create canvases, combine images, and inspect properties directly in the virtual filesystem.

An agent can produce a thumbnail or composed graphic with shell operations, while the application keeps the same file and stream interface it uses for other artifacts.

Run `magick -help` to browse supported settings and operators, including their arguments and purpose.

```mermaid
flowchart LR
    Input["Images to include in a report or interface"] --> Action["Resize, compose, draw, or inspect"]
    Action --> Result["Prepared graphics in the virtual workspace"]
```

| Task                      | Use                                                                    |
| ------------------------- | ---------------------------------------------------------------------- |
| Resize an image           | `magick /input.png -resize 50% /half.png`                              |
| Reshape without resampling | `magick /six-pixels.png -reshape 2x3 /reshaped.png` (same pixel count) |
| Rasterize a PDF CropBox   | `magick -density 72 -define pdf:use-cropbox=true /input.pdf /crop.png` |
| Preserve PDF transparency | `magick -background none /input.pdf /transparent.png`                  |
| Apply an affine matrix    | `magick /input.png -affine 2,0,0,2,0,0 -transform /scaled.png`           |
| Export a base64 data URI  | `magick /input.png INLINE:/image.txt` (preserves the input encoding) |
| Inspect dimensions        | `magick -ping /input.png -format "%w %h" info:`                         |
| Read a PNG data URI      | `magick INLINE:/image.txt output.png` or `magick inline:data:image/png;base64,... output.png` |
| Read numbered inputs      | `convert '/frame-%02d.png[0-2]' -depth 8 RGB:/frames.raw`               |
| Build a visual directory | `magick -font /font.ttf -pointsize 8 'VID:/photos/*.png' -thumbnail 640x640 /directory.png` (up to 256 local images and a 16-megapixel directory canvas) |
| Create a canvas           | `magick -size 320x200 xc:white /canvas.png`                            |
| Pack images into a canvas | `magick /first.png /second.png 'ASHLAR:/collage.png[640x480+4+4]'` (canvas size and tile borders) |
| Write a visual directory | `magick /first.png /second.png -font /font.ttf -pointsize 8 VID:/directory.vid` (MIFF montage with image-directory metadata; 16-megapixel canvas limit) |
| Read literal text as grayscale pixels | `magick 'STRIMG:Hello' -depth 8 RGBA:/text.raw` (one pixel per UTF-8 byte) |
| Write a monochrome Sun raster | `magick /input.png -type Bilevel /output.sun` (packed 1-bit pixels) |
| Write an indexed color Sun raster | `magick /input.png -type Palette /output.sun` (8-bit indices and RGB palette) |
| Write an SF3 RGB image | `magick /input.png -alpha off -depth 16 SF3:/output.sf3` (8- or 16-bit RGB with a checksum) |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { imagemagickCommands } from "@poe-platform/safe-bash/commands/imagemagick";

shell.use(imagemagickCommands());
const result = await shell.exec("magick /input.png -resize 50% /half.png");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Read uncompressed Explicit VR Little Endian DCM images with `magick /input.dcm -depth 8 RGBA:/out.raw` or `DCM:/input.dcm`. Supported pixels are unsigned 8/16-bit MONOCHROME2 and interleaved 8-bit RGB. Compressed transfer syntaxes, signed samples, multi-frame images, and rescale transforms are unsupported.

Write standalone T.6 streams with `magick /input.pbm GROUP4:/output.raw`. The explicit prefix selects GROUP4; an unprefixed `.group4` filename keeps the input encoding.

Write one-plane JBIG1 interchange images with `magick /input.pgm JBIG:/output.jbg`.
The writer uses the existing bilevel conversion and supports buffered and retained
filesystems, streaming, and cancellation. JBIG entropy coding is based in part on
the work of the Independent JPEG Group; see [the license](LICENSE.jpeg).

`convert` and `identify` expand bounded decimal input patterns such as
`'/frame-%02d.png[0-2]'` in the virtual filesystem, preserving input order and
scene numbers. Quote the pattern to keep the shell from interpreting brackets.
Each pattern admits at most 65,536 filenames and 16 MiB of filename work before
reading images; `-limit list-length` can lower the count. Padding is limited to
4,096 characters. Patterns without a scene selector remain literal input names.

Grayscale PAM output preserves the full alpha sample at depths 9–15. For example,
`magick /gray-alpha.pam -depth 12 pam:/out.pam` retains alpha `0x0157`, where
ImageMagick 7.1.2-35 Q16-HDRI writes `0x0057` after truncating to eight bits.
This is an intentional compatibility exception to preserve transparency precision;
it applies to buffered, synchronous, and retained CLI calls, including
`-compress None`. The general PAM encoder keeps full precision too. The 8- and
16-bit grayscale controls and RGBA output are unaffected.

OTB decoding follows native ImageMagick's file-size check: a width or height
greater than the total input bytes fails with `insufficient image data in file`,
even when the packed bitmap is complete. Existing output is preserved on failure;
`-ping` still reads the image's metadata.

Packed one-bit `graya:` output matches ImageMagick's trailing-byte behavior:
when a row ends with three pixels in its final byte, only the first two gray/alpha
pairs are written and the remaining bits are zero. Use `-interlace Line`,
`-interlace Plane`, or `-depth 8` to retain every pixel's gray and alpha samples.

`-process analyze` records mean HSL saturation in `%[filter:saturation.mean]` and
mean HSL lightness in `%[filter:brightness.mean]`, on the Q16 scale from 0 to
65535, including fully transparent pixels. Analysis leaves pixels unchanged,
uses bounded pixel chunks and supports cancellation. External process modules
are not supported.

`-sparse-color` accepts named colors or normalized numeric components in selected RGBA channel order. For example, `-channel R -sparse-color Voronoi '0,0 1 2,0 0.25'` sets red control points while preserving other channels. Numeric tuples work with Voronoi, Manhattan, Shepards, Inverse, Barycentric, and Bilinear interpolation.

HEIC and HEIF output uses lossless encoding at `-quality 100`, preserving alpha samples exactly. Lower quality settings keep lossy encoding.

With `-define webp:lossless=true`, explicit `-quality` below 100 applies native near-lossless preprocessing while keeping VP8L output. Quality 100 keeps samples exact.

Lossy WebP supports `-define webp:low-memory=true` to reduce encoder scratch memory and work, at the cost of larger files. Decoded pixels are preserved; `+define webp:low-memory` restores the default strategy.

Lossy WebP supports `-define webp:segments=1..4` for spatial quantization. Use 1 for a single quantizer; `+define webp:segments` restores the default of 4.

Lossy WebP supports `-define webp:filter-type=0` for simple luma filtering and
`webp:filter-type=1` for normal luma and chroma filtering. `+define webp:filter-type`
restores the default normal filter.

Lossy WebP supports `-define webp:preprocessing=2` for deterministic color-conversion
dithering. `+define webp:preprocessing` restores the default of 0; sharp YUV
conversion takes precedence over dithering.

Lossy WebP supports `-define webp:filter-sharpness=0` through `7` to preserve
sharper edges during deblocking. `+define webp:filter-sharpness` restores 0.

JPEG output automatically optimizes Huffman tables when the image fits the available
memory budget. `-define jpeg:optimize-coding=false` selects standard tables;
`true` requests optimization, and `+define jpeg:optimize-coding` restores automatic
selection. Optimization preserves decoded pixels and does not apply to arithmetic coding.

`montage -synchronize` requests the filesystem backend's synchronization guarantee
for file output; `+synchronize` clears it. Unsupported requests fail before
replacing the destination, and synchronization failures produce a nonzero exit
status. Memory filesystems synchronize their in-memory state.

`montage` writes 16-bit MIFF samples as half-floats by default, matching
ImageMagick Q16-HDRI. Use `-define quantum:format=unsigned` for integer samples;
`+define quantum:format` restores the default.


`magick -debug Coder -log '%d: %e' /input.png /output.png` writes local image
read/write events to stderr, preserving binary stdout. `-debug None` and `+debug`
disable later events. Debug selection and formatting follow argument order;
`-log` alone does not enable events, and `+log` restores `%d: %e`. The bounded
local profile supports `Coder` and `None`, with `%d` (domain), `%e` (event) and
`%%` (literal percent); other domains and escapes are rejected. Formats are
limited to 1,024 UTF-16 code units, filenames to 256, and event lines to 4,096.
Each conversion retains at most 64 KiB or 512 events, then emits a truncation
notice and skips further formatting. This uses no host log files or services.

`-guided-filter radius[xepsilon][+subsampling]` smooths noise while retaining edges with a per-channel self-guide, clipped windows, and premultiplied alpha. Epsilon must be positive (default `0.01`); subsampling defaults to `1` and also accepts `radiusxepsilonxsubsampling`. Working planes are limited to 128 MiB.

HEIC and AVIF output honor `-define heic:chroma=444` for full color resolution and `-define heic:chroma=420` for subsampled color. `-define heic:chroma-downsampling=nearest-neighbor` and `-define heic:chroma-downsampling=average` select the color conversion algorithm. AVIF output accepts `-define heic:speed=0` through `heic:speed=9` (slowest to fastest), defaulting to 8. HEIC, HEIF and AVIF output also accept `-define heic:clli=1000,400` and `-define heic:cicp=9/16/6/0`. Input content-light and color properties are preserved by default; `heic:preserve-clli=false` and `heic:preserve-cicp=false` disable inheritance. Explicit values override these flags. Content-light values must be in the range 0–65535.

The plugin registers `magick`, `convert`, `mogrify`, `composite`, `montage`, `identify`, and `compare`. Operations include geometry changes, compositing, drawing, color/alpha operations, and comparisons; accepted formats and operations depend on the engine's implemented profiles. Use `-morphology Distance Octagonal:2,100` for octagonal distance weights, or `Manhattan:1,100` for axial distances; `-channel` selects independent color or alpha channels. Use `-define compose:sync=false` with `Multiply` or `Difference` to combine each RGBA channel independently, including alpha. Use `-define compose:clamp=false` to retain signed and above-range color samples after compositing for later operations; compositing clamps samples by default. PICT output (`.pict`, `.pct`, `pict:` or `pct:`) writes QuickDraw v2 with 8-bit RGBA components, up to 8191 pixels wide and 32767 pixels tall. Photo CD output (`.pcd`, `.pcds`, `pcd:` or `pcds:`) stores 192×128, 384×256 and 768×512 YCC levels with portrait orientation. DCX output (`.dcx` or `dcx:`) stores up to 1023 PCX pages; `+adjoin` writes separate files. `-perceptible epsilon` moves selected samples with magnitude below epsilon to the nearest signed epsilon in Q16 units; zero leaves samples unchanged. DDS/DXT5 inputs (`.dds`, `.dxt5`, `dds:`, or `dxt5:`) decode DXT1 and DXT5 blocks, including interpolated alpha. DDS output stays uncompressed by default; `-define dds:compression=dxt1` writes 8-byte color blocks, `-define dds:compression=dxt5` writes 16-byte color and alpha blocks, and `-define dds:compression=none` keeps pixels uncompressed. `-define dds:mipmaps=2` includes two reduced levels after the base image. Numeric mip counts stop at 1×1 and require power-of-two dimensions. DXT5 output selectors are unavailable. MAT inputs (`.mat` or `mat:`) read the first uncompressed MATLAB 5.0 uint8 grayscale or RGB array, with either byte order. FL32 inputs (`.fl32` or `fl32:`) read 32-bit floating-point grayscale, grayscale/alpha, RGB, and RGBA images. Raw RGB/RGBA inputs accept 32-bit integer and floating-point samples; 64-bit integer inputs follow ImageMagick Q16 truncation. YUV supports 1x1, 1x2, 2x1, and 2x2 sampling, including separate `.Y`, `.U`, and `.V` partition files. HEIC, HEIF and AVIF support compressed input and output, including alpha and ICC profiles, within a 16-megapixel codec limit. Bundled LittleCMS converts ICC profiles, including RGB under transparent pixels; `magick -list configure` reports `lcms`. `identify -features 1 -verbose image.png` and `magick image.png -features 1 -verbose info:` report channel texture statistics in four directions and their average. Use a positive integer pixel distance; `+features` clears it. JPEG 2000 output (`jp2`, `j2k`, `j2c`, `jpc`, `jpm`, `jpt`) is unavailable: filename suffixes and explicit format prefixes fail with a missing-encoder diagnostic before changing the destination. JPEG XL (`.jxl` or `jxl:`) and JNG (`.jng` or `jng:`) output are unavailable and fail with a missing-encoder diagnostic without changing the destination. Explicit CAL/CALS, JPEG 2000 (`jp2`, `j2k`, `j2c`, `jpc`, `jpm`), JXL and JNG input prefixes select an unavailable decoder: existing files report the requested coder without changing the destination; missing files report a file error. Use an absolute path or `./` to address a literal filename containing a coder prefix. `magick photo.jpg 8BIM:resources.bin` extracts the existing Photoshop resource bytes, including embedded IPTC records; `-write 8BIM:resources.bin` keeps the image and its profiles available for further operations. `magick photo.jpg IPTC:metadata.bin` extracts the embedded IPTC profile as exact binary bytes; `-write IPTC:metadata.bin` extracts it while keeping the image available for further operations. KERNEL output (`KERNEL:weights.txt` or `.kernel`) writes image dimensions and normalized intensity coefficients; `-precision` controls significant digits, and `KERNEL:-` writes to stdout. It does not launch native ImageMagick or arbitrary delegates.

`-integral` computes inclusive summed-area pixels in linear time, preserving floating-point sums above the export range. Select channels with `-channel`; RGB and grayscale alpha are unchanged. Use floating-point output or divide the sums before integer export.

`-illuminant D50` selects the reference white for later Lab/Luv and LCH conversions; D65 is the default. A, B, C, D50, D55, D65, D75, E, F2, F7, and F11 are supported. Direct sRGB/XYZ conversions do not change with this setting. `+illuminant ignored` resets to D65 (the reset consumes one operand, matching ImageMagick). Unknown illuminants are rejected before conversion.

`-render` suppresses subsequent `-draw` and `-annotate` rendering; `+render` resumes it without replaying suppressed operations. Generated `label:` and `caption:` images still render their text.

`-affine sx,rx,ry,sy,tx,ty` sets the matrix for subsequent `-draw` and `-transform` operations. `-transform` resamples onto a best-fit canvas; `+affine` resets the matrix to identity.

The separate raw-pixel `stream` and XML/MSL `conjure` entrypoints are not implemented. The X11 tools `display`, `animate`, and `import` are also not registered; the sandbox does not expose a display server or screen capture. For raw RGB output, use `magick /input.png -depth 8 rgb:/pixels.dat`.

`-ping` reads metadata for subsequent image inputs; `+ping` restores full decoding for later inputs. For example, `magick -ping input.png -format "%w %h" info:` reports dimensions without decoding pixels.

Read DPX with `magick input.dpx output.png` or `magick dpx:input.dpx output.png`; `identify` accepts both forms. Both byte orders support one uncompressed unsigned grayscale, RGB, RGBA, or ABGR element with 8-bit or 16-bit samples, or 10-bit and 12-bit filled samples.

Use `magick input.png PNG00:output.png` to retain the source PNG color type and storage depth, including opaque RGBA and 16-bit storage after `-depth 8` quantization. Indexed PNG00 output follows ImageMagick by omitting palette transparency; use ordinary PNG, PNG32, or PNG64 output to retain transparency.

Read VIPS with `magick input.vips output.png` or `magick vips:input.vips output.png`. Both byte orders support uncoded unsigned 8-bit and 16-bit grayscale, grayscale/alpha, sRGB, and RGBA input; `identify` reads dimensions without decoding the raster.

Read WPG level-1 bitmaps with `magick input.wpg output.png` or `magick wpg:input.wpg output.png`; `identify` accepts both forms. Indexed and RGB bitmaps and page selectors are supported. Encrypted, level-2, and rotated bitmaps are unsupported.

Read DCX with `magick input.dcx output.png` or `magick dcx:input.dcx output.png`. RGB and RGBA PCX pages are supported; `identify input.dcx` lists each page, and `input.dcx[1]` selects the second.

Use `magick a.png b.png -metric RMSE -compare -format "%[distortion]" info:` for numeric comparison. A successful pipeline comparison returns 0 even when images differ. SVG input supports gradients, symbols/use, clipping, CSS and namespace prefixes through the shared sandboxed SVG renderer. Reading an SVG leaves its source vectors unchanged. SVG output represents rendered pixels, not preserved source vector paths. `-ift` reconstructs magnitude/phase pairs and `+ift` reconstructs real/imaginary pairs with a portable inverse transform, preserving signed floating-point samples. `-fft` produces centered magnitude/phase planes; `+fft` produces real/imaginary planes. Forward transforms use portable numerical FFTs, normalize by the pixel count by default, and extend inputs to an even square using virtual pixels. No FFTW installation is needed.

Read the first 24-bit Alias PIX RLE frame with `magick PIX:input.pix[0] -depth 8 RGBA:output.raw`. Runs may span rows; decoded pixels are opaque. Indexed PIX, multiple frames, and PIX output are not supported.

MTV input (`image.mtv` or `mtv:image`) supports conversion and identification of RGB images, including concatenated frames. Metadata reads skip pixels; retained decoding bounds reads and checks storage limits and cancellation.

TIM input (`image.tim` or `TIM:image`) reads direct-color RGB555 and 24-bit PlayStation rasters for conversion and identification. Indexed palettes, semi-transparency, TIM2, and TIM output are not supported.

CUT input (`image.cut` or `CUT:image`) reads Dr. Halo grayscale rasters with literal and repeated pixels for conversion and identification. External `.PAL` files are not loaded.

HRZ input (`image.hrz` or `hrz:image`) reads fixed 256×240 RGB rasters with six-bit channels for conversion and identification.

AAI input (`image.aai` or `aai:image`) supports conversion and identification, including concatenated frames. It reads RGB pixels like ImageMagick, with bounded retained reads.

AAI output (`image.aai` or `aai:image`) stores BGRA pixels with little-endian
dimensions. Multiple images are adjoined by default; `+adjoin` writes separate
files. Fully opaque alpha is stored as 254, following the AAI format.

CIP output (`image.cip` or `cip:image`) writes Cisco IP Phone XML with packed
2-bit grayscale pixels. Use `-set label "Title"` to set the title.

Use `magick chart.png sample.vicar` or `magick chart.png vicar:output` to write
a VICAR image with an 8-bit grayscale plane; alpha is discarded.

Use `magick grayscale.pgm STRIMG:output.raw` to write one 8-bit grayscale byte
per pixel in row order, without a header, including from 16-bit grayscale sources.

FITS primary images support integer and floating samples, `BSCALE`/`BZERO`, and
multiple grayscale planes. Use `magick cube.fits[1] plane.png` to select a plane;
`identify cube.fits` lists every plane.
DPX output (`image.dpx` or `dpx:image`) stores uncompressed RGB/RGBA at 8, 10,
12, or 16 bits. It defaults to big-endian; `-endian LSB` selects little-endian.
Unsupported depths fail before replacing an existing file.

RGF output (`image.rgf` or `rgf:image`) writes a monochrome LEGO Mindstorms
bitmap. Width and height must each be between 1 and 255 pixels; larger images
are rejected without replacing the destination.

PGX output (`image.pgx` or `pgx:image`) stores unsigned grayscale samples, with
8-, 16-, or 32-bit storage selected from the requested depth. It defaults to
big-endian samples; `-endian LSB` writes a matching little-endian header and data.

PDF inputs render on white by default. Place `-background none` or a color such as
`-background blue` before the PDF filename to select its raster background. Later
alpha removal and output formats apply to the resulting pixels.

Text inputs and montage labels and titles use FreeType with a bundled fallback font.
Supply a font file in the virtual filesystem with `-font /fonts/report.ttf` to select
its glyphs and metrics. Font files are limited to 16 MiB. An explicit font file takes
precedence over `-family`, `-weight`, and `-style`; these selectors do not discover
host fonts or synthesize variants. Supply the desired bold or italic font file.

Use `-encoding Unicode` (the usual character map) or `-encoding Symbol` for a symbol
font; legacy maps include AdobeCustom, AdobeExpert, AdobeStandard, AppleRoman, BIG5,
GB2312, Johab, Latin-1, Latin-2, None, SJIScode and Wansung. The selected font must
provide that map. `+encoding` restores automatic selection for subsequent text.
The setting selects glyphs for labels, captions, annotations and drawn text;
command arguments remain UTF-8. Built-in annotation and drawing fonts use Unicode.

`-direction left-to-right` (default) or `-direction right-to-left` sets the base
Unicode direction for annotations, drawn text, labels and captions; `+direction`
restores left-to-right. Latin runs and numbers retain their reading order inside
right-to-left text, and paired punctuation is mirrored. Caption lines wrap before
visual reordering. Text layout is limited to 65,536 UTF-16 code units per operation.
This is bidirectional glyph placement, without complex-script shaping: Arabic
joining, Indic reordering and combining-mark positioning are not implemented.
Use a supplied font with the required glyphs; the bundled fallback has limited coverage.

Read plain-text files with `-font /fonts/report.ttf -page 612x792+43+43 text:/report.txt`.
`TEXT:` paginates explicit lines and clips long lines at the page edge. Page geometry
sets its canvas (612×792 at 72 DPI by default); `-size` does not resize a text page.
Text inputs are limited to 64 KiB, 256 pages and 1,048,576 total pixels before allocation.
The text file and selected font share the cumulative input-byte budget.

For `caption:` inputs, `-word-break Normal` (the default) wraps at spaces and lets
long words overflow. Use `-word-break BreakWord` before a caption to split long words
to fit its width; `+word-break` restores Normal for subsequent captions.

Use `-limit resource value` to tighten pixel-cache admission (`memory`, `disk`, `area`), dimensions (`width`, `height`), image count (`list-length`), or elapsed seconds (`time`). Values accept decimal SI suffixes, binary suffixes such as `MiB`, and `unlimited`; host ceilings always remain in force. Cache admission reserves 32 bytes per pixel. Retained execution can use virtual disk when memory or area is exceeded; buffered Map/Sync calls fail instead because they have no scratch filesystem. Scratch allocations also count against the combined resident-cache and disk allowance. These are image-cache limits, not total-process memory limits. `map` and `file` are accepted: this implementation uses neither native memory maps nor native pixel-cache file descriptors. Rendering is serial and accepts positive `thread` caps or `-limit thread unlimited`; neither changes host ceilings or enables parallel rendering.

The plugin’s [`ImageMagickCommandOptions.limits`](src/index.ts) exposes only `maxInputBytes`, for cumulative input bytes per command invocation. For example, `imagemagickCommands({ limits: { maxInputBytes: 8 * 1024 * 1024 } })` sets an 8 MiB input allowance. It has no pixel, frame, or work-limit fields. When running through Safe Bash, configure the shell’s [`limits`](../safe-bash/src/shell/types.ts) with `maxInputBytes`, `maxOutputBytes`, `maxCpuMs`, and `maxWallClockMs` for input, output, CPU, and elapsed-time budgets. Omitted budgets are unlimited; CPU and wall-clock cancellation is cooperative. Shell `maxMemoryBytes` accounts for reservations by cooperating commands, not process RSS. Retained conversions pass `context.memoryBudget` to input and pixel storage and reserve overlapping stream, mirror, raster-cache and resize working buffers before allocation. Reservations retire on success, failure and cancellation; command execution preserves the destination and propagates the owner’s error when a reservation is refused. File-based SDK calls accept the same `memoryBudget`.

Retained conversions share one scratch page cache using SafeFS `defaultStorageCacheBytes`; with a memory owner, resident pages and integer-table caches use their smaller budgeted defaults. Input filesystem contents, supplied `stdinBytes`, and buffers retained by output sinks belong to the caller; they are not charged again as command-owned storage. Codec runtime heaps and the backing filesystem remain outside this cooperative accounting. Set `TMPDIR` to a writable virtual directory for input and pixel scratch storage; file-based SDK calls accept the same setting through `env`. Without it, scratch uses the working directory. Output stays at the requested path. Use external backing for large workloads: a memory filesystem still retains spilled pixels in RAM. Buffered operations have additional allocation ceilings, not a total-process memory guarantee. Retained file output admits encoded chunks against the invocation output allowance before transactional publication, preserving the destination on rejection or cancellation. Earlier explicit writes can survive a later failure. Bundled reference images are copyright ImageMagick Studio LLC and include the ImageMagick License.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.

Lossy WebP supports `-define webp:partition-limit=0..100` to reduce 4×4 prediction headers. Use 100 for only 16×16 prediction, or `+define webp:partition-limit` to restore the default.

XCF input accepts `.xcf` files or `XCF:path` for GIMP v0 images with one visible, full-opacity RGB or RGBA layer covering the canvas and RLE tiles. Conversion preserves partial alpha and transparent pixel colors; masks, multiple layers, indexed colors, and newer precision variants are unsupported.

DJVU input reads local single-page files with a full-size JPEG background (BGjp), by signature or the `DJVU:` prefix. Wavelet backgrounds, foreground layers, rotation, external references, and multipage documents are unsupported.

Scitex CT RGB and grayscale inputs accept `SCT:path` or `.sct` filenames, including padded odd-width rows. CMYK and other Scitex record types are unsupported.

Utah RLE input accepts `RLE:path` or files recognized by their signature. The supported
profile has three 8-bit color planes, no background or colormap, and full rows encoded
with SetColor, ByteData and SkipLines. Rows are assembled in native bottom-to-top order.
Other opcodes, alpha, colormaps and RLE output are unsupported.

AVS input and output (`image.avs` or `avs:image`) use big-endian dimensions followed by
8-bit alpha, red, green and blue samples, preserving transparent pixel colors.
Conversion and identification read concatenated frames with bounded retained reads.

BAYER output (`BAYER:image` or `.bayer`) writes one unsigned 8-bit or 16-bit sample
per pixel in repeating red/green, green/blue rows. Select the sample depth with
`-depth 8` or `-depth 16`; `-endian MSB` selects big-endian 16-bit samples.
BAYERA uses the same mosaic and omits alpha. Raw files need their original
dimensions and depth when read by ImageMagick; BAYER input decoding is not supported here.

MATLAB output (`image.mat` or `mat:image`) writes MATLAB 5.0 arrays with
8-bit column-major grayscale or RGB samples. Alpha is omitted. Retained
conversions transpose bounded tiles in virtual scratch storage.

Read SFW94A Seattle Film Works images with `magick photo.sfw output.png` or `magick SFW:photo.sfw output.png`. Embedded JPEG tables and SFW row orientation are preserved; PWP albums and other SFW versions are unsupported.
