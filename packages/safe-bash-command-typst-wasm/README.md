# Typst WASM for Safe Bash

Turn Typst source into PDFs, SVGs or PNGs and query document metadata using the real Typst
0.14.2 Rust engine from the maintained typst.ts 0.7.0 WebAssembly distribution.

| Command | Use |
| --- | --- |
| `typst compile INPUT [OUTPUT]` | Compile PDF, SVG or PNG with bundled text, math and monospace fonts |
| `typst query INPUT SELECTOR` | Return matching document elements as JSON |

```ts
import { typstCommands } from '@poe-platform/safe-bash-command-typst-wasm';

shell.use(typstCommands());
await shell.exec('typst compile /report.typ /report.pdf');
await shell.exec('typst compile /report.typ /report.svg');
const result = await shell.exec('typst query /report.typ heading --field body');
console.log(result.stdout);
```

Register this standalone plugin with an existing Safe Bash shell. Use
`typstCommands({ replace: true })` to replace a registered `typst` command.
`createTypstCommand`, `createTypstCommands`, `TypstCommandsOptions` and
`TypstLimits` expose the same integration directly.

This package implements a documented CLI subset over the compiler API; it does
not embed the upstream Typst CLI. Supported options are `--root`, repeatable
`--font-path` and `--input KEY=VALUE`, `--format pdf|svg|png` for compile,
`--format json`, `--field` and `--one` for query, plus `--help` and `--version`.
SVG and PNG export support single-page documents. PNG uses the upstream default
144 pixels per inch. Automatic page fill is white in SVG and PNG; explicit transparent
and translucent page fills retain their alpha. Other options, watch mode and
multi-page image export fail explicitly.

Use `-` for stdin or stdout. Without an output operand, compilation replaces
the input extension with the selected format (PDF by default); stdin requires an
explicit output operand. A `.svg` or `.png` output extension selects that format
unless `--format` overrides it. SVG embeds glyph outlines and preserves text,
math and table layout without requiring fonts in the viewer.
Relative paths use the shell working directory. The project root defaults to
the input file's directory; `--root` allows imports from a larger project.
Source imports, images, data files and custom font files or directories come
from the supplied SafeFS filesystem. Remote packages and network font downloads
are unavailable. The bundled fonts are Libertinus Serif, New Computer Modern
and DejaVu Sans Mono, including their regular, bold and italic variants.

Each invocation has a disposable worker on Node.js, Bun or browsers. Repeated calls
reuse the compiler’s compiled WebAssembly module with its configured memory cap;
every call creates fresh memory, compiler state and filesystem access. Native
Wasm checkpoints interrupt compiler and renderer loops on cancellation or deadline.
`limits` accepts `memoryBytes` (256 MiB of linear memory per stage in 64 KiB pages),
`inputBytes` (64 MiB of cumulative input and a separate aggregate argument cap),
`outputBytes` (64 MiB combined document/stdout/stderr), `operations` (100,000
filesystem requests), `directoryEntries` (10,000 entries during font discovery)
and `timeoutMs` (30 seconds). Shell input, output, execution and memory budgets
remain active. Memory admission includes bounded input/output copies and
128 MiB for packaged asset copies, memory-cap patching and worker transport.
SVG adds four times `memoryBytes` for renderer memory and vector/SVG copies;
PNG adds eight times `memoryBytes` for rendering, rasterization and their copies.
Image export also reserves 32 MiB for its packaged asset copies.
Asset reads are cancellable, and WASM compilation runs inside the disposable worker;
compiled code and the JavaScript heap still require a host memory limit.
Failed or cancelled conversions discard staged filesystem output. Filesystems
that write directly may retain partial output.

Browser bundlers select the browser platform. Copy the packaged `dist/runtime`
assets to `runtime/` beside the emitted module. Serve with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` to enable `SharedArrayBuffer`.
Content security policies must permit `blob:` workers, WebAssembly and the
compiler's generated JavaScript callbacks. Cloudflare workerd is unsupported.

Compiler and font archives are pinned and SHA-256 verified during packaging.
Building requires stable Rust with the `wasm32-unknown-unknown` target and
`wasm-bindgen-cli` 0.2.106. The compiler is built from the pinned typst.ts source
with native automatic page fill resolved before vector export and rasterization.
The package includes Apache 2.0 licenses and font notices. Execution loads
packaged assets and caller-supplied files only.
