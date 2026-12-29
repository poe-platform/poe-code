# Poppler Wasm for Safe Bash

Extract PDF text and images, render pages, and inspect or reorganize documents using upstream Poppler utilities.

| Command | Use |
| --- | --- |
| `pdftotext` | Text extraction and layout |
| `pdftoppm` | Page rendering to PPM, PGM, PBM, PNG, or JPEG |
| `pdftocairo` | Page rendering to PNG, JPEG, TIFF, PDF, PS, EPS, or SVG |
| `pdfinfo / pdffonts` | Document, structure (including ClassMap attributes), and font information |
| `pdfimages` | Embedded image extraction |
| `pdfunite / pdfseparate` | Join and split pages |
| `pdftohtml / pdftops` | HTML and PostScript conversion |
| `pdfattach / pdfdetach` | Embedded file attachments |

```ts
import { popplerCommands, preloadPopplerWasm } from "@poe-platform/safe-bash-command-poppler-wasm";

await preloadPopplerWasm();
shell.use(popplerCommands({ replace: true }));
const result = await shell.exec('pdftotext /report.pdf -');
console.log(result.stdout);
await shell.exec('pdftoppm -png -singlefile -scale-to 800 /report.pdf /cover');
```

Register with an existing Safe Bash shell. `replace: true` replaces commands with
matching names; omit it when those names are not registered. Use `createPopplerCommand("pdftotext", options)` for one command, or
`createPopplerCommands(options)` for the complete command list.

The runtime is built from the official Poppler 26.12.0 source release with pinned
checksums. It runs on Node.js, Bun, browsers and browser Web Workers through the Safe Bash Wasm worker runtime.
Cairo PostScript output uses temporary files in the virtual `TMPDIR` (the working directory by default).
Default `pdfinfo` dates use the command's `TZ`, including daylight saving and
fractional-hour offsets, with portable `UTC±HHMM` zone labels. `-isodates` and
`-rawdates` retain the dates recorded in the PDF. An unset `TZ` uses the host zone;
setting it affects only that invocation.
All utilities share one compiled module and one copy of the bundled font and character-map data.
No host executable or third-party Wasm distribution is required. Upstream and
library licenses are included in `dist/runtime/THIRD_PARTY_LICENSES.txt`.

Includes official FreeType, URW Base35 fonts, Poppler character maps, Cairo, pixman, libtiff, zlib, libpng, Independent JPEG Group, OpenJPEG, and Little CMS sources. Embedded PDF fonts and the bundled base fonts work without host font discovery. This build excludes signature verification, network loading, and desktop toolkit bindings.

Each invocation uses a disposable worker and the supplied SafeFS filesystem.
Binary stdin/stdout, exit statuses, and cancellation are preserved. `limits`
accepts `memoryBytes`, `maxInputBytes`, `maxOutputBytes`, `maxFileBytes`,
`maxOpenFiles`, `maxOperations`, and `timeoutMs`. Defaults include a 256 MiB Wasm
memory ceiling, 512 MiB I/O and file-write budgets, 64 open files, one million
filesystem operations, and a five-minute deadline. Wasm memory reservations
participate in the shell budget; worker JavaScript heap and compiled code need a
host process memory limit.

Preload trusted assets before sealing host filesystem access. Uses the same upstream build in Node, Bun, browsers and browser Web Workers.
Custom byte readers return the compressed `poppler.wasm.br` asset; preloading restores the original module before compilation.
Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.
