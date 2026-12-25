# Image AST

Prepare images where your application already processes files: create thumbnails, crop previews, inspect dimensions, or convert a supported format. Image AST exposes a JavaScript image pipeline across Node, browsers, and Workers, with storage supplied by the host.

Use it when a document or agent workflow needs transformed image bytes rather than another image-processing service. Metadata inspection and file operations share the supplied filesystem, while the codec and resource limits below define what the pipeline can handle.

```mermaid
flowchart LR
    Need["Image uploaded or found in a workspace"] --> Work["Inspect, resize, crop, or convert"]
    Work --> Result["Thumbnail, preview, or image<br/>ready for export"]
```

## Get started

```ts
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";

const filesystem = createMemoryFuseFileSystem();
try {
  await sharp({ create: { width: 32, height: 32, channels: 3, background: "red" }, filesystem })
    .png()
    .toFile("/input.png");
  await sharp("/input.png", { filesystem }).resize(16, 16).toFile("/output.png");
} finally {
  await filesystem.destroy();
}
```

## What you can do

| Task                           | API                                                    |
| ------------------------------ | ------------------------------------------------------ |
| Inspect dimensions and format  | `.metadata()`                                          |
| Resize or crop                 | `.resize()`, `.extract()`                              |
| Rotate, pad, or combine images | `.rotate()`, `.extend()`, `.composite()`               |
| Adjust pixels                  | `.modulate()`, `.grayscale()`, `.blur()`, `.sharpen()` |
| Encode an image                | Output-format methods such as `.png()`                 |

PNG output removes EXIF, XMP, ICC and text metadata by default. Call `.keepExif()`, `.keepXmp()` or `.keepIccProfile()` to retain those independently, `.keepMetadata()` to retain all metadata, or `.withMetadata({ orientation, density })` to retain metadata with updated values. Use `.withIccProfile("p3")` or `.withIccProfile("srgb")` to convert pixels to a built-in RGB profile and attach it. Set `{ attach: false }` to convert without embedding the profile. Default decoding converts supported embedded RGB and grayscale ICC profiles to sRGB. Set `ignoreIcc: true` in the input options to keep stored samples, or use `.keepIccProfile()` to keep the input color space and profile. Untagged input is treated as sRGB; malformed or unsupported input profiles leave pixels unchanged. Other output profiles are rejected. Use `.withExif({ IFD0: { ImageDescription: "New description" } })` to replace input EXIF fields, or `.withExifMerge({ IFD0: { Artist: "New artist" } })` to update fields while retaining the others.
Use `.withXmp(packet)` to replace or add an XMP packet while keeping the other metadata retention settings.

Use `.timeout({ seconds: 1 })` to limit each output operation's processing time.
The deadline starts after streamed input is ready and is checked between pixel-work
chunks and retained I/O operations. A timeout rejects the output and releases its
temporary resources. Clones keep the setting; `seconds: 0` disables it.

Lossy WebP accepts `segments` (1–4, default 4) to adapt quantization to local image detail; 1 uses a single quantizer.
Lossy WebP accepts `partitionLimit` (0–100, default 0) to reduce 4×4 prediction headers; 100 uses only 16×16 prediction.

WPG level-1 inputs support 1-, 2-, 4-, and 8-bit indexed bitmaps and 24-bit RGB, including repeated rows and page selection with `{ page }`. Metadata reads skip palettes and pixels. Encrypted, level-2, and rotated bitmaps are unsupported.
PCX inputs support 1-bit monochrome, four 1-bit indexed planes with a 16-color header palette, and 8-bit RGB or RGBA planes. PCX output preserves page offsets without resizing the raster, clamps negative offsets to zero, and rejects bounds beyond the format's 16-bit coordinates. DCX inputs support multiple PCX pages; select a page with `{ page }`. Metadata inspection reads only the directory and selected page header.
Sun raster output preserves alpha as 32-bit ARGB, including RGB under transparent pixels; images without alpha use packed monochrome, 8-bit indexed color for palette images, or 24-bit RGB with aligned rows.
JBIG1 input supports one bi-level plane at a single resolution, two-line or three-line templates, typical prediction, and horizontal template moves at stripe starts. Use `{ format: "jbig" }` for ambiguous input. Progressive layers, multiple planes, variable heights, and vertical template moves are rejected. Retained decoding reads and writes bounded chunks with cancellation and pixel-limit checks.

RLA inputs support 8-bit RGB with an optional 8-bit matte channel, including partial and zero alpha. Scanline offsets and bottom-up rows are respected; cropped active windows, auxiliary channels, float samples, higher depths, and multiple images are rejected.

VIPS inputs support uncoded unsigned 8-bit and 16-bit grayscale, grayscale/alpha, sRGB, and RGBA samples in either byte order. Retained decoding reads bounded chunks and reserves decoded storage before reading pixels.
XCF input reads GIMP v0 files with one visible, full-opacity RGB or RGBA layer covering the canvas, using planar RLE tiles. Partial alpha and colors under transparent pixels are preserved. Masks, multiple layers, indexed colors, newer precision variants, and other compression modes are unsupported.

SFW94A input reads Seattle Film Works images with embedded JPEG tables, including the format’s vertical flip, detected by signature or selected with `{ format: "sfw" }`. PWP albums and other SFW versions are unsupported.

DJVU input reads a single page with an INFO header and a full-size JPEG background (BGjp), detected by signature or selected with `{ format: "djvu" }`. Wavelet backgrounds, foreground layers, rotated pages, external references, and multipage documents are unsupported.

Scitex CT inputs accept `{ format: "sct" }` for 8-bit RGB or grayscale, with row-planar channels and even-byte padding. Retained decoding reads bounded chunks; CMYK and other Scitex record types are unsupported.
SGI inputs support uncompressed 8-bit and 16-bit channel planes and 8-bit RLE. Grayscale, grayscale/alpha, RGB, and RGBA retain sample precision and bottom-up row order; retained decoding bounds transfers and reserves decoded storage before reading pixels.
XWD inputs support packed 1-bit StaticGray ZPixmap images without a palette, 8-bit StaticColor and PseudoColor indexes with 16-bit palette colors, and 24-bit and 32-bit TrueColor pixels. Monochrome decoding honors bit order, bitmap-unit byte order, row padding, and channel masks; zero masks produce black, matching ImageMagick. Palette lookup uses pixel IDs and preserves channel precision through buffered and retained decoding.
Sun raster inputs support uncompressed 8-bit indexed color with a component palette, 24-bit BGR or RGB, and 32-bit ARGB. Indexed inputs retain palette metadata; retained decoding reads bounded chunks and skips word-alignment padding.

DPX inputs support one uncompressed unsigned grayscale, RGB, RGBA, or ABGR element in either byte order: 8-bit and 16-bit samples, plus 10-bit and 12-bit filled samples. Metadata reads only the fixed header; retained decoding bounds chunk size and reserves decoded storage before reading pixels.

PIX input uses `{ format: "pix", page: 0 }` to read the first 24-bit Alias PIX RLE frame as opaque RGB, including runs spanning rows. MTV input uses `{ format: "mtv" }` to read plain width/height headers followed by RGB bytes, including concatenated frames. RGF input uses `{ format: "rgf" }` to read monochrome LEGO Mindstorms bitmaps with one-byte dimensions and padded rows. MAT input reads the first uncompressed MATLAB 5.0 uint8 grayscale or RGB array in either byte order, by signature or `{ format: "mat" }`. TIM input uses `{ format: "tim" }` to read direct-color RGB555 and 24-bit PlayStation rasters. Indexed palettes and semi-transparency are not supported. DCM input detects the DICM marker and reads Explicit VR Little Endian unsigned MONOCHROME2 (8/16-bit) and interleaved RGB (8-bit) images, preserving 16-bit grayscale precision. Supported codecs include PNG, JPEG, WebP, GIF, Netpbm, BMP, TIFF, FITS, and DDS. Explicit `{ format: "group4" }` output writes headerless T.6 streams with ImageMagick GROUP4 polarity. CUT input uses `{ format: "cut" }` to read Dr. Halo grayscale rasters with per-row literal and repeat packets; external palettes are not loaded. HRZ input uses `{ format: "hrz" }` to read fixed 256×240 RGB rasters with six-bit channels. AAI input uses `{ format: "aai" }` because the format has no signature; its little-endian dimensions and BGRA storage are read as RGB, matching ImageMagick. AVS input uses `{ format: "avs" }` and reads big-endian dimensions and alpha-first pixels, including concatenated frames. SF3 inputs support single-layer unsigned 8-bit and 16-bit RGB images, with automatic signature detection and opaque alpha. FL32 inputs support little-endian float grayscale, grayscale/alpha, RGB, and RGBA samples.
Lossy WebP accepts `lowMemory: true` to retain only two reconstruction rows and skip probability fitting. This reduces scratch memory and encoding work while preserving decoded pixels, at the cost of larger files. The default is `false`; lossless encoding is unchanged.
Lossy WebP accepts `preprocessing: 2` for deterministic color-conversion dithering (default 0); bit 4 selects sharp YUV conversion, which takes precedence over dithering.
Lossy WebP accepts `filterStrength` (0–100, default 60); use 0 to disable deblocking.
Lossy WebP accepts `filterType`: 0 selects simple luma filtering; 1 (the default) selects normal luma and chroma filtering.
Lossy WebP accepts `filterSharpness` (0–7, default 0) to preserve sharper edges during deblocking.
Lossless WebP compresses repeated pixels and uses `effort` (0–6) to control prediction and match searching, including when writing through caller storage. `encodeImage` also accepts `webpNearLossless` (0–100, default 100) for native WebP pixel preprocessing; use `webpExact: false` to allow predictive quantization. Ordinary lossless encoding stays pixel-exact regardless of `quality`. Animated lossless WebP crops transparent margins from each frame while preserving displayed pixels, frame delays, and loop counts, including through caller storage.
Palm inputs support uncompressed 1-, 2-, 4-, and 8-bit indexed bitmaps, with grayscale, explicit color tables, and the standard Palm palette, plus 16-bit RGB565 direct-color bitmaps.
DDS inputs support DXT1, DXT5 (BC3 alpha), and uncompressed 32-bit RGB/RGBA, including padded rows.
FITS primary images support 8/16/32/64-bit integers, 32/64-bit floats,
`BSCALE`/`BZERO`, and one to four axes. Select a grayscale plane with `{ page }`;
floating samples without a declared range use the plane’s finite extrema. HEIC,
HEIF, and AVIF support compressed pixel decoding and encoding, including alpha
and ICC profiles. Encoding retains `heic:cicp` color properties and `heic:clli` content-light levels from image metadata. Content-light fields must be unsigned 16-bit decimal values. AVIF output preserves 8-, 10-, and 12-bit sample depth; 9-bit requests use 10 bits and requests above 10 use 12 bits. The bundled HEVC encoder supports 8-bit output and rejects higher-depth HEIC/HEIF requests. Set `chromaSubsampling: "4:4:4"` in HEIC/HEIF/AVIF output options
to retain full color resolution, or `"4:2:0"` to subsample color. Set `chromaDownsampling: "nearest-neighbor"` or `"average"` to select how subsampled color is computed. AV1 output accepts `heifSpeed` from 0 (slowest) to 9 (fastest), with 8 as the default. The portable codec accepts up to 16 megapixels and 64 MiB of
compressed input, with a 256 MiB native memory ceiling; retained I/O uses 4 KiB chunks. PDF rasterization uses the PDF engine. SVG paint references, symbols, CSS and namespace-prefixed artwork use the shared sandboxed SVG renderer; simple SVG surfaces retain caller-backed streaming.
On Bun, the HEIF runtime loads on the first HEIC, HEIF, or AVIF pixel operation,
so PNG and audio workflows do not load it. Browser, Worker, and compiled Bun
bundles include the runtime without requiring external codec files.

Set `pdfBackground: "none"` to preserve PDF transparency, or a color such as
`pdfBackground: "blue"` to render against that background. The default is white;
this input option leaves other image formats unchanged.

PDF inputs accept `density` and optional `densityY` in pixels per inch. Both axes
are preserved in `resolution` after rotation. Metadata inspection reads PDF
indexes without rasterizing pages. Set `useCropBox: true` to rasterize the visible
CropBox instead of the default MediaBox; metadata uses the same selected bounds.

## Storage and resource ownership

The runtime uses Web Streams and `Uint8Array` across Node, browsers, and Workers.
Pass a filesystem for file input and output. The application owns that filesystem
and should destroy it after its image operations finish.

Stream cancellation and writable abort await cleanup. Call `await image.dispose()`
to release an image pipeline's stream resources explicitly; cleanup failures are
reported. Storage-backed operations require a capable injected filesystem.

PDF metadata caches inherit SafeFS's `defaultStorageCacheBytes` per cache;
this is not an aggregate operation limit. Supplied storage stays caller-owned.
Use `inspectMetadata(callback)` to consume lazy metadata while its resources are
open; adapter-owned caches close on success, failure, and cancellation.

For repeated TIFF page inspection, `createTiffMetadataReader(source, storage, signal)`
returns a reader accepting `{ page }`. It validates the complete directory chain
and retains offsets in supplied scratch storage; keep both source and storage
open until all reads finish. For Netpbm sequences,
`createNetpbmMetadataReader(source, storage, signal)` returns `{ format, read }`:
`format` identifies the first frame, and `read({ page })` inspects a selected frame
without rescanning preceding headers. Its offset index uses the same caller-owned
scratch storage and preserves the existing ASCII and binary frame boundaries.
For PSD and PSB, `createPsdReader(source, storage, signal)` returns a reader accepting
`{ page, limitInputPixels }` and returning the selected header, including `metadata`.
It validates every layer and channel extent once, retains the table in supplied
scratch storage, and applies pixel limits only to the selected frame. It returns
`undefined` for other formats; keep the source and storage open while using it.

This private workspace engine is bundled through Safe Bash and SafeJS consumers.
A sharp-compatible API does not imply compatibility with every sharp operation
or every image format.
