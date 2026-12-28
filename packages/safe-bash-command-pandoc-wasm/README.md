# Pandoc WASM for Safe Bash

Convert documents with the official Pandoc 3.15 engine, using your shell's virtual files and streams.

| Command | Use |
| --- | --- |
| `pandoc` | Markdown, HTML, DOCX, ODT, EPUB, LaTeX, JSON and other Pandoc formats |

```ts
import { pandocCommands } from '@poe-platform/safe-bash-command-pandoc-wasm';

shell.use(pandocCommands());
await shell.exec('pandoc /report.md -o /report.docx');
const result = await shell.exec('pandoc /report.docx -t markdown');
console.log(result.stdout);
```

Register this standalone plugin with an existing Safe Bash shell. It adds
`pandoc`; use `pandocCommands({ replace: true })` when replacing an existing
registration. `createPandocCommand` and
`createPandocCommands` expose the same options for direct registration.

Arguments use upstream Pandoc's CLI. Defaults files, templates,
reference documents, Lua filters, relative paths and binary output use the
supplied SafeFS filesystem. `--list-input-formats`, `--list-output-formats` and
`--help` describe the embedded engine. External filters, external PDF engines,
host executables and network access are unavailable.

Export a multi-page HTML site with explicit writer and output options:

```sh
pandoc chapters.md -t chunkedhtml --split-level=1 -o site
```

An extensionless destination creates a new directory containing `sitemap.json`,
`index.html` and the linked chapter pages. Existing directories are rejected.
The adapter uses Pandoc's ZIP writer and extracts into SafeFS because the
embedded POSIX extractor requires unsupported `umask` operations. Extraction
uses the command's file, directory-entry and caller memory/output budgets;
files use SafeFS's default permissions. A destination ending in `.zip` uses
the upstream ZIP output directly.

For directory export, pass the writer and output options directly after any
`--defaults` options. The internal ZIP is generated on stdout, so Lua filters
see `PANDOC_STATE.output_file` as `-`; the `outputfile` template variable retains
the requested directory name.

Each invocation gets a fresh Wasm instance, memory, Lua state and file handles.
Node.js and Bun retain at most one idle worker for one second to reuse loaded
code; browsers use a new worker per call. Failed or cancelled workers are retired.
Cancellation interrupts running Wasm, including Lua loops. `limits` accepts:

| Limit | Default |
| --- | --- |
| `memoryBytes` | 256 MiB of Wasm linear memory, in 64 KiB pages |
| `sourceBytes` | 32 MiB of arguments and environment |
| `outputBytes` | 1 MiB of combined stdout and stderr |
| `fileBytes` | 64 MiB of stdin, cumulative file transfers and individual file size |
| `operations` | 1,000,000 WASI calls |
| `openFiles` | 128 descriptors, including streams and preopened directories |
| `directoryEntries` | 10,000 entries per directory |
| `timeoutMs` | 30,000 milliseconds |

Shell memory, input, execution and file-output budgets remain active. The
linear-memory limit does not include the host's compiled code or JavaScript heap.

Browser bundlers select the browser platform automatically. Serve the packaged
`dist/runtime/pandoc.wasm` at `runtime/pandoc.wasm` beside the emitted module,
enable cross-origin isolation with `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp`, and allow `blob:` workers in
your content security policy. This requires `SharedArrayBuffer` and supports
browser Web Workers; Cloudflare workerd is unsupported.

The runtime comes from the official Pandoc 3.15 release, verified by SHA-256.
It includes Pandoc's data files and Lua engine. Its Wasm adds cancellation
checkpoints and a per-invocation memory ceiling. Pandoc is GPL-2.0-or-later;
the package includes its license and upstream dependency notices.
