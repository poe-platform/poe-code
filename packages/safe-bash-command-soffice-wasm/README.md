# LibreOffice WebAssembly for Safe Bash

Convert office documents with the actual LibreOffice Writer, Calc and Impress engine. Documents and scratch files stay in your supplied SafeFS; conversion runs in a cancellable worker.

| Commands | Examples |
| --- | --- |
| `soffice`, `libreoffice` | DOCX/RTF/ODT to PDF, CSV/XLSX/ODS/Excel 2003 XML to spreadsheets, PPTX/ODP to PDF |

```ts
import { sofficeCommands } from '@poe-platform/safe-bash-command-soffice-wasm';

shell.use(sofficeCommands());
const result = await shell.exec('soffice --headless --convert-to pdf --outdir /work /work/report.docx');
console.log(result.stdout);
```

Supported invocations are `--help`, `--version`, and `--convert-to FORMAT[:FILTER[:OPTIONS]] FILE...`, with optional `--outdir DIR`, `--infilter=FILTER[:OPTIONS]`, `--headless`, `--nologo`, `--nodefault`, `--norestore`, `--nolockcheck` and `--nofirststartwizard`. Filters and their options are passed to LibreOffice unchanged. For Excel 2003 SpreadsheetML, use `soffice --headless '--infilter=MS Excel 2003 XML' --convert-to 'xlsx:Calc MS Excel 2007 XML' sheet.xml`. To export CSV or ODS as SpreadsheetML, use `soffice --headless --convert-to 'xml:MS Excel 2003 XML' book.ods`. Multiple inputs, including native overwrites of the same target, are supported; failed inputs produce a nonzero result after the remaining inputs finish. Interactive opening, printing, server mode and other CLI modes are rejected.

`createSofficeCommand`, `createSofficeCommands` and `sofficeCommands` accept `SofficeCommandsOptions` with execution, input, output, file, operation and open-file limits. `replace: true` permits explicitly replacing an existing command registration.

The engine requires WebAssembly JSPI and shared memory: use Node 26, or a compatible browser with cross-origin isolation. Browser deployments must permit worker creation and dynamic JavaScript compilation. The pinned engine uses a fixed 1 GiB WASM memory plus runtime assets; caller memory budgets reserve the engine and asset copies before loading or execution (1.5 GiB plus the transport window). Native pthreads use 1 MiB stacks within that fixed memory so XLSX to SpreadsheetML export can finish without overflowing the upstream 64 KiB stacks. Cancellation and the execution deadline also interrupt asset waits; cancelled loads are not cached. Each invocation has a fresh engine and a private scratch directory under the supplied working directory, removed on completion or cancellation.

`preloadSofficeWasm()` loads trusted runtime assets before host filesystem access is sealed. Browser deployments can supply the runtime directory URL and an optional byte loader. This package is a standalone opt-in plugin; it does not register itself with Safe Bash.

The engine is pinned to `eze-paz/libreoffice-wasm` v0.2.0, LibreOffice source revision `7528c0d406012e10c6ce34c3f24bf277302ec695`, built with Emscripten 4.0.10. The build verifies all downloaded assets against SHA-256 digests recorded in `dist/runtime/SOURCE.json`. It adds the SpreadsheetML import and export stylesheets and their dependencies from that same LibreOffice revision to the runtime data image; these resources retain their original license notices and require no runtime downloads. The [source repository](https://github.com/poe-platform/poe-code/tree/main/packages/safe-bash-command-soffice-wasm/scripts) contains the pinned upstream build options, source patch and post-link transformations. [LibreOffice source](https://github.com/LibreOffice/core/tree/7528c0d406012e10c6ce34c3f24bf277302ec695) and the [upstream port](https://github.com/eze-paz/libreoffice-wasm/tree/f01a1827a39d4d9edede31a3512b9c9151ca31b9) are available at their exact revisions. The local adaptation replaces iframe pthread realms with isolated function scopes; all document conversion remains native LibreOffice WASM. Native exit is enabled for disposable workers, and host networking is disabled. The headless build excludes Java, Basic macros and Base; its read-only runtime resources occupy `/instdir`. See `licenses/` for LibreOffice and third-party notices.

LibreOffice is a trademark of The Document Foundation. This package is not affiliated with or endorsed by The Document Foundation.
