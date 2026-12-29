# ImageMagick Wasm commands

Transform images with upstream ImageMagick 7.1.2-38 Q16 HDRI in Safe Bash on Node,
Bun, browsers and Web Workers. Read and write virtual files or pipe binary pixels between commands.

| Commands | Uses |
| --- | --- |
| `magick`, `convert` | Resize, filter, draw, convert |
| `magick -script /render.txt` | Run local image scripts with quoted operands and comments |
| `identify` | Dimensions, image metadata |
| `mogrify` | Modify images in place |
| `montage`, `composite`, `compare` | Layout, combine, compare images |

```ts
import { imagemagickCommands, preloadImageMagickWasm } from "safe-bash-command-imagemagick-wasm";

await preloadImageMagickWasm();
shell.use(imagemagickCommands());
```

Includes PNG, JPEG, WebP, TIFF, HEIF/AVIF, GIF, BMP, SVG, OpenEXR, portable pixel formats,
color management, FreeType, FFTW 3.3.10, and a fallback font. Fourier transforms
(`-fft`, `+fft`, `-ift`, `+ift`) run inside the module without host libraries.
Write a single APNG animation with an `.apng` output filename or `APNG:output.png`,
including intermediate `-write` operations and `APNG:-` stdout. Output uses
8-bit RGBA frames, the first frame's delay for every frame, and the requested
`-loop` count, matching the native video delegate's timing convention.
Read APNG animations with `magick APNG:input.png -coalesce frame-%d.png` or
`identify APNG:input.png`. Frames retain their timing, blending and disposal;
an optional static default image is omitted. Ordinary `input.png` reads the
static PNG fallback. Frame selectors such as `APNG:input.png[1-2]` and stdin
(`APNG:-`) are supported.
DJVU reads local single-page INFO/BGjp files with a full-size JPEG background.
Wavelet backgrounds, foreground layers, rotated pages, external references, and multipage DJVU documents are unsupported.
HEIC encoding uses 8-bit output.
Use `-define heic:chroma=444` for full HEIC/AVIF color resolution, or
`-define heic:chroma=420` for subsampled color.
Ghostscript 10.08.1 renders PDF pages inside the same Wasm module, including page
selection and density settings. Host executables are never launched.

`montage -synchronize` requests the filesystem backend's synchronization guarantee
for file output; `+synchronize` clears it. Unsupported requests fail before
replacing the destination, and synchronization failures produce a nonzero exit
status. Memory filesystems synchronize their in-memory state.

The compiled Wasm engine starts with 32 MiB and can grow to 512 MiB.
Callers can opt into a smaller `memoryBytes` ceiling.
Cancellation and deadlines interrupt active Wasm computation, including long image filters.
Memory reservations are released after the worker retires; file, stream, operation,
and timeout limits apply only when supplied by the caller. Host worker
overhead requires a separate process memory limit. `magick` conversions, `convert`, and
`magick -script` stage filesystem writes and publish them only after successful
execution, preserving existing images on failed operators, resource limits, or
cancellation. Scratch files are never published.
Other ImageMagick subcommands retain their own write behavior. Staging has no
default quota; its owned file buffers reserve actual allocations against any
supplied shell memory budget, independently of the Wasm heap capacity.
Caller-supplied `maxFileBytes` still bounds file writes. Script bytes and image reads share
`maxInputBytes`. Upstream rejects nested scripts, preventing recursion and cycles.
Use explicit `-read` and `-write` operations, for example:

```text
# /render.txt in the virtual filesystem
-size 1x1
-read "xc:red"
-depth 8
-write rgba:/pixel.raw
```

For a bundled host, copy `dist/runtime/` beside the bundle and pass its directory
URL to `preloadImageMagickWasm` before sealing host filesystem access.
Custom byte readers return the compressed `magick.wasm.br` asset; preloading restores the original module before compilation. Assets are
loaded once per process; the engine compiles only on its first command. Requires Node or Bun worker threads.

The JavaScript integration is MIT licensed. The native runtime includes AGPLv3
Ghostscript and GPLv2-or-later FFTW. Dependency and font licenses are included in
`dist/runtime/THIRD_PARTY_LICENSES.txt`.

Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.

JPEG 2000 output (`jp2`, `j2k`, `j2c`, `jpc`, `jpm`, `jpt`) is unavailable. Filename suffixes and explicit format prefixes fail with a missing-encoder diagnostic before changing the destination.
