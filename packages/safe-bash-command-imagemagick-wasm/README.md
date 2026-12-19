# ImageMagick Wasm commands

Transform images with upstream ImageMagick 7.1.2-38 Q16 HDRI in Safe Bash on Node,
Bun, browsers and Web Workers. Read and write virtual files or pipe binary pixels between commands.

| Commands | Uses |
| --- | --- |
| `magick`, `convert` | Resize, filter, draw, convert |
| `identify` | Dimensions, image metadata |
| `mogrify` | Modify images in place |
| `montage`, `composite`, `compare` | Layout, combine, compare images |

```ts
import { imagemagickCommands, preloadImageMagickWasm } from "safe-bash-command-imagemagick-wasm";

await preloadImageMagickWasm();
shell.use(imagemagickCommands({ limits: { memoryBytes: 256 * 1024 * 1024 } }));
```

Includes PNG, JPEG, WebP, TIFF, HEIF/AVIF, GIF, BMP, SVG, OpenEXR, portable pixel formats,
color management, FreeType, and a fallback font. HEIC encoding uses 8-bit output.
Ghostscript 10.08.1 renders PDF pages inside the same Wasm module, including page
selection and density settings. Host executables are never launched.

The default Wasm memory ceiling is 256 MiB. For larger HDRI images, set
`memoryBytes` to `512 * 1024 * 1024` to keep more pixel caches in memory.
Cancellation retires the worker;
file, stream, operation, and timeout limits bound each invocation. Host worker
overhead requires a separate process memory limit.

For a bundled host, copy `dist/runtime/` beside the bundle and pass its directory
URL to `preloadImageMagickWasm` before sealing host filesystem access. Assets are
loaded once per process; the engine compiles only on its first command. Requires Node or Bun worker threads.

The JavaScript integration is MIT licensed. The native runtime includes AGPLv3
Ghostscript. Dependency and font licenses are included in
`dist/runtime/THIRD_PARTY_LICENSES.txt`.

Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.
