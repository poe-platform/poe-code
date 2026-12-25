# MuPDF Wasm

Read, render and edit documents with upstream MuPDF's `mutool` command over your Safe Bash virtual filesystem. The engine runs in a cancellable WebAssembly worker without a host MuPDF installation.

| Command | Use |
| --- | --- |
| `mutool draw` | Render PDF, XPS, EPUB and image pages, or extract text |
| `mutool convert` | Convert documents to supported output formats |
| `mutool clean` | Rewrite, repair and optimize PDFs |
| `mutool merge` | Combine selected PDF pages |
| `mutool info`, `mutool show`, `mutool pages` | Inspect document objects and page details |
| `mutool create` | Create a PDF from page content instructions |
| `mutool extract` | Extract embedded fonts and images |

```ts
import { mupdfCommands } from '@poe-platform/safe-bash-command-mupdf-wasm';

shell.use(mupdfCommands());
await shell.exec('mutool draw -o /page-%d.png -r 144 /report.pdf');
await shell.exec('mutool draw -F txt -o /report.txt /report.pdf');
await shell.exec('mutool clean -gg /report.pdf /clean.pdf');
```

This is a standalone plugin. Register it explicitly; it is not part of Safe Bash's default commands. `replace: true` replaces an existing `mutool` registration. `createMupdfCommand()` creates a single command definition, and `createMupdfCommands()` returns the command list.

The Rust shell also provides a native `mutool draw -N -q -F png -o rendered.png input.pdf` profile. It renders one PDF page at 72 DPI through the supplied SafeFS using the Rust PDF renderer, with ICC disabled. Append a positive page number to select a page from a multi-page PDF. This profile requires `-N`, `-F png`, and a literal output filename; other formats, subcommands, output templates, and page ranges require the upstream plugin. Native input, output, memory, parser work, filesystem quotas, and cancellation limits apply before atomic output publication.

The packaged engine is built from MuPDF 1.28.6 with its bundled document codecs, fonts and color profiles. Renderer checkpoints stop active work on cancellation or deadline expiry, including on Bun. The command waits for worker retirement before releasing its memory reservation. JavaScript execution (`mutool run` and PDF scripts), host networking, GUI and native crypto integrations are disabled. PDF processing and rendering stay inside the supplied filesystem.

Node.js, Bun and browser Web Workers use the shared Safe Bash WASM worker runtime. Browsers require cross-origin isolation for `SharedArrayBuffer`. `preloadMupdfWasm()` loads the trusted packaged assets before the host restricts filesystem access.

Set `limits` for WASM memory, input and output bytes, file writes, open files, filesystem operations and elapsed time. Memory defaults to 256 MiB and can be set from 32 to 512 MiB in 64 KiB increments. Cancellation retires the worker. These limits do not include the host's compiled-module and worker overhead. File writes follow upstream command behavior and may be partial if a command fails.

MuPDF is licensed under AGPL-3.0-or-later; the package includes its license and third-party notices.
