# Typst WASM for Safe Bash

Turn Typst source into PDFs and query document metadata using the real Typst
0.14.2 Rust engine from the maintained typst.ts 0.7.0 WebAssembly distribution.

| Command | Use |
| --- | --- |
| `typst compile INPUT [OUTPUT]` | Compile PDF with bundled text, math and monospace fonts |
| `typst query INPUT SELECTOR` | Return matching document elements as JSON |

```ts
import { typstCommands } from '@poe-platform/safe-bash-command-typst-wasm';

shell.use(typstCommands());
await shell.exec('typst compile /report.typ /report.pdf');
const result = await shell.exec('typst query /report.typ heading --field body');
console.log(result.stdout);
```

Register this standalone plugin with an existing Safe Bash shell. Use
`typstCommands({ replace: true })` to replace a registered `typst` command.
`createTypstCommand`, `createTypstCommands`, `TypstCommandsOptions` and
`TypstLimits` expose the same integration directly.

This package implements a documented CLI subset over the compiler API; it does
not embed the upstream Typst CLI. Supported options are `--root`, repeatable
`--font-path` and `--input KEY=VALUE`, `--format pdf` for compile,
`--format json`, `--field` and `--one` for query, plus `--help` and `--version`.
Other options, watch mode and PNG/SVG export fail explicitly.

Use `-` for stdin or stdout. Without an output operand, compilation replaces
the input extension with `.pdf`; stdin requires an explicit output operand.
Relative paths use the shell working directory. The project root defaults to
the input file's directory; `--root` allows imports from a larger project.
Source imports, images, data files and custom font files or directories come
from the supplied SafeFS filesystem. Remote packages and network font downloads
are unavailable. The bundled fonts are Libertinus Serif, New Computer Modern
and DejaVu Sans Mono, including their regular, bold and italic variants.

Each invocation has a disposable worker on Node.js, Bun or browsers. Native
Wasm checkpoints interrupt running compiler loops on cancellation or deadline.
`limits` accepts `memoryBytes` (256 MiB of linear memory in 64 KiB pages),
`inputBytes` (64 MiB of cumulative input and a separate aggregate argument cap),
`outputBytes` (64 MiB combined PDF/stdout/stderr), `operations` (100,000
filesystem requests), `directoryEntries` (10,000 entries during font discovery)
and `timeoutMs` (30 seconds). Shell input, output, execution and memory budgets
remain active. Memory admission includes bounded input/output copies and
128 MiB for packaged asset copies, memory-cap patching and worker transport.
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
The package includes Apache 2.0 licenses and font notices. Execution loads
packaged assets and caller-supplied files only.
