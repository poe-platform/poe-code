# libvips Wasm for Safe Bash

Resize, thumbnail, convert and inspect images with upstream libvips command-line
tools running in WebAssembly. Images and temporary files stay in the shell's
SafeFS filesystem.

| Command | Use |
| --- | --- |
| `vips` | Run libvips image operations and their upstream options |
| `vipsheader` | Inspect dimensions and metadata |
| `vipsthumbnail` | Create thumbnails while preserving aspect ratio |
| `vipsedit` | Edit native VIPS image headers |

```ts
import { vipsCommands, preloadVipsWasm } from '@poe-platform/safe-bash-command-libvips-wasm';

await preloadVipsWasm();
shell.use(vipsCommands());
await shell.exec('vips resize /photo.jpg /small.png 0.5');
await shell.exec('vipsthumbnail /photo.jpg --size=160x160 --output=/thumbnail.jpg');
const dimensions = await shell.exec('vipsheader /thumbnail.jpg');
```

This standalone plugin registers with an existing Safe Bash shell. Pass
`{ replace: true }` to replace commands already registered under these names.
`createVipsCommand()`, `createVipsCommands()`, `VipsCommandsOptions` and
`VipsLimits` are also exported.

The native Rust shell also supports `vips invert input.png output.png` for 8-bit
RGB PNG files without transparency. This profile uses caller SafeFS and bounded
Rust codecs with atomic output publication. Other operations, formats and options
return explicit errors in native mode.

The runtime compiles the actual libvips 8.19.0 CLI entrypoints using the
[wasm-vips maintainer's libvips port](https://github.com/kleisauke/libvips/tree/017bc182b725b39ea082c7a5a425ead708f21f47)
and [GLib port](https://github.com/kleisauke/glib/tree/698eaba460e280b36282fdbe2903f83166ca7550).
Source revisions and archive checksums are pinned. The upstream operation and
option parsers run directly in WebAssembly.

PNG, JPEG, TIFF, WebP, EXIF metadata and Little CMS color management are enabled,
alongside libvips' built-in image formats and operations. JPEG EXIF orientation
is applied automatically by `vipsthumbnail` and explicitly by `vips autorot`;
pass `--no-rotate` to `vipsthumbnail` to preserve the encoded orientation.
Optional external codecs and delegates such as HEIF/AVIF, JPEG XL, SVG, PDF,
ImageMagick and font rendering are not included. Use `vips --list` to inspect
the available operations.

Each invocation uses a disposable worker with a bounded pool of eight pthread
workers. `limits` accepts `memoryBytes`, `maxInputBytes`, `maxOutputBytes`,
`maxFileBytes`, `maxOpenFiles`, `maxOperations` and `timeoutMs`. Defaults are a
256 MiB Wasm memory ceiling, 512 MiB input/output/file-write budgets, 64 open
files, one million filesystem operations and a five-minute deadline. Shell
memory and I/O accounting also applies. Cancellation retires the workers;
writes completed before failure or cancellation remain in SafeFS. Compiled
code and worker JavaScript heaps require a host memory limit.

Preload trusted assets before sealing host filesystem access. Browser hosts
must serve the runtime assets, enable cross-origin isolation and allow `blob:`
workers. The package uses the shared Safe Bash WASM runtime.

The adapter is MIT licensed. Bundled libraries retain their original licenses,
including libvips, libexif and GLib's LGPL terms. Full notices are included in
`dist/runtime/THIRD_PARTY_LICENSES.txt`; the pinned sources and build recipe are
available in this package's repository directory.
