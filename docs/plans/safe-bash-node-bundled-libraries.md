# Bundled Node document libraries

## User requirement and scope

Start: 2026-12-09 22:02 UTC. Work for at least twelve hours on implementation,
tests, edge cases, and verification; earliest duration completion is
2026-12-10 10:02 UTC. Elapsed time alone does not establish completion.

Extend our own embedded Node implementation. No Edge.js dependency, Linux
runtime, kernel FUSE mount, or user package-installation step. Bundle the fixed
library baseline and expose ordinary require/import interfaces immediately.
User clarified bundling after the initial npm investigation; a general npm
installer is explicitly out of scope. Subsequent clarification: QuickJS-NG should
replace the default Node runtime, while application consumers choose the libraries.
Move the curated guest bundles into a separate companion package with selective
exports; core Node should not automatically include the baseline. Register selected
bundles at application setup, preserving require/import inside guest scripts.

Baseline: pdf-lib, PDF.js (pdfjs-dist), docx, pptxgenjs, react-icons, React,
react-dom server rendering, JSZip. Investigate Sharp's WASM distribution and
existing image operations; do not label a partial image facade as full Sharp.
Do not treat native-addon or browser-canvas stubs as successful library support.

## Change reach

- `packages/safe-bash-command-node`: QuickJS guest runtime, package catalog/build,
  public command options, library and runtime tests, README and exports.
- `packages/safe-bash`: thin command adapters, bundled/private-workspace metadata,
  default command registration as needed, execution SDK and public-consumer tests.
- `src/cli/commands/bash.ts` and SDK re-exports: matching configuration and help
  if new options are required. Visually verify CLI changes using screenshots.
- Root/package manifests and lockfile: pinned build inputs and maintained build
  routes; reuse the existing pdf-lib version and integration.
- Existing document/image/ZIP packages only where necessary to reuse supported
  operations or independently inspect generated output.
- Distribution scripts and notices: include guest library sources/assets and
  licenses in standalone packages, without resolving private workspaces at runtime.

Preserve existing injected/SafeJS profiles and unrelated working-tree changes.
Guest files remain on the live canonical filesystem. Bundled code must not gain
host process/filesystem/network objects. Preserve budgets, cancellation, cleanup,
and stdout/stderr bytes across synchronous and asynchronous operations.

## Acceptance workflows

1. pdf-lib: create/save/reopen PDF with text, images, metadata, and multiple pages.
2. docx: generate a Word document with formatted text, table, image, headers;
   independently inspect ZIP/XML and render where an existing renderer supports it.
3. pptxgenjs: generate a deck with text, shapes, table, SVG/PNG assets; independently
   inspect slides/theme/relationships and render through existing tooling.
4. react-icons + React + react-dom/server: render multiple actual catalog icons to
   SVG; feed them into the presentation workflow and inspect resulting images.
5. JSZip: read/update/write a PPTX theme and preserve unrelated archive members.
6. PDF.js: parse a generated PDF, extract text and exercise actual rendering with
   a qualified canvas/worker implementation; browser-only APIs require real QA.
7. Sharp: determine a portable supported execution path from actual package code,
   verify image conversion/resize/metadata or explicitly record remaining blockers.
8. Cross-cutting: CJS/ESM imports, Promise jobs/timers, byte Buffer operations,
   fs sync/promises, child shell calls, errors, deadlines, cancellation, namespace
   effects, repeated invocations, malformed input, and fresh packed consumers.

Unit tests use memory and never install packages or write files. Real-package
integration fixtures are pinned build inputs. Temporary investigation installs,
logs, and rendered evidence live under `out/node-npm-baseline` and are purged
when no longer needed. QA is executed from these written steps, not delegated
to a script labeled QA.

## Work log

- 22:02 UTC: created active goal, pulled main to 38f336070a. Inspected current
  QuickJS runtime: synchronous CJS subset, no package resolution, pending jobs
  rejected. Prior six maintained integration tests passed before this task.
- User clarified fixed bundled libraries and no user installs; removed general
  npm provisioning from implementation scope. Fetched current package metadata
  and started an isolated tooling install under out for source characterization.

- 22:21 UTC: Promise-job execution committed as `3a5759920f`, verified on
  remote main. Its Package CI run was later canceled; no CI success claimed.
- Bundled pdf-lib now creates/saves/reopens a PDF through canonical memory FS,
  with timer-driven save yielding, module identity, and source-budget checks.
  Build-generated guest source and full dependency license notices are retained
  by standalone packaging. No host package-install step is exposed.
- Node unit suite: 22 passed; focused package asset/profile checks: 12 passed;
  package lint/typecheck and scoped workspace build passed. The build initially
  selected Homebrew Rust without the WASM target; using the existing rustup
  toolchain via PATH resolved it without code changes or installing a runtime.
- Next: JSZip and DOCX actual workflows, broader Buffer/text/crypto support, then
  presentation/icon bundles, ESM and PDF.js. Default CLI/SDK Node integration
  still needs to move from its current SafeJS default without losing options.

- 22:34 UTC: real JSZip compressed-archive editing and DOCX formatted text/table/
  header creation pass. Added shared Buffer codecs, streaming TextDecoder and
  TextEncoder, binary filesystem encodings, and bounded encoding allocations.
  Malformed ZIPs, module isolation, invalid Unicode, byte-offset views and fatal
  decoder recovery are covered. 27 unit cases and 11 integration cases pass;
  focused packaging checks, lint/typecheck and scoped workspace build pass.
  Prior pdf-lib commit `fc0d221adf` is on remote main; its CI remains in progress.

- 22:45 UTC: DOCX/ZIP commit `57db9ab191` verified on remote main. Its CI
  was canceled by a subsequent main push; still no successful CI claim.
- Bundled PptxGenJS, React/ReactDOM server and all react-icons catalog subpaths.
  Real deck generation reads a virtual PNG and writes PPTX with text, shapes,
  table and two slides. React context identity is shared across catalog bundles.
  Four largest catalogs render under the unchanged 32 MiB heap; source budget
  is now 16 MiB because the former 1 MiB cap rejected even Font Awesome.
- The complete React SVG → shell rsvg-convert → PNG → PPTX workflow exposed
  compact SVG-number and currentColor defects. Fixed with failing-first tests
  and delivered separately as `818e6b79fe`; verified remote main. SVG package
  tests, lint and maintained workspace build passed; rendered icon inspected.
- Node checks now pass 28 unit cases and 18 integrations, including fs promises,
  HTTPS denial and actual icon-to-slide media preservation. Streaming ReactDOM,
  ESM/PDF.js and default public Node integration remain unfinished.

- 22:47 UTC: independently opened guest-generated PPTX and DOCX in LibreOffice,
  converted to PDF and inspected page images. Text, table and rendered React icon
  were intact in both. The Node workspace build and focused package assembly
  checks passed. Temporary render evidence stays under out until final cleanup.

- 23:00 UTC: asynchronous callback errors now fail the command and retire timers
  before late writes (`d9bc762b6c`, verified remote main). General unreturned
  Promise rejection tracking remains a documented gap in the pinned engine API.
- Native QuickJS ES module loading now uses virtual files and the same bundled
  CJS cache. Named exports are derived from exact production build dependencies;
  tests verify export sets and identities for React, ReactDOM, icons, DOCX, ZIP
  and PptxGenJS. Actual ESM PDF generation and SVG rendering pass. Dynamic imports,
  top-level await, rejected/pending module completion and source bounds are tested.
  A caught oversized virtual module revealed an EFBIG budget bypass; bounded reads
  now retain the fatal budget condition. Node: 35 unit cases and 19 integrations,
  package lint/typecheck and build-script lint pass.

## Delivery

- 23:33 UTC: switched to QuickJS-NG v0.12.1 via the pinned 0.32.0 asyncify
  package. Actual ArrayBuffer transfer/structured cloning and byte-backed PDF.js
  parsing/text extraction work. Added Blob, AbortController and Web Streams.
  Node unit suite: 42 passing and 21 integrations; lint/typecheck and scoped build
  passed. Package inventory regression fixed. Full packaging validation remains
  incomplete: after building missing FFmpeg artifacts, its broad consumer setup
  selects stale generated source JS and fails browser networking/compression and
  spreadsheet imports. Existing generated files belong to other work and remain
  untouched; a fresh assembled-consumer check is still required.
  Canvas rendering and external PDF.js assets remain unavailable.
- Filesystem/shell audit confirmed shared virtual files and command dispatch;
  priority gaps include binary stdio, child input/options, cwd/env propagation,
  broader fs operations, and default command replacement. No host shell fallback.
- 23:54 UTC: NG/PDF.js increment `e70909e5067` verified on remote main.
  Libraries are now selected by consumers using an independent companion package.
  Ordinary guest import/require names are unchanged. Tests cover registration,
  CJS/ESM identity, shared dependencies, conflicts and source budgets; bundler tests
  confirm selected PDF/icon bundles omit unrelated payloads. Core runtime has no
  production dependency on the companion package. 46 Node unit cases and 3
  companion-package tests pass; Node lint/typecheck and workspace build pass.
  Latest-main filesystem factory changes required migrating our test fixtures.
  Removed two stale filesystem type re-exports after compiler reproductions.
- User additionally requested complex-library gap discovery. Probe real ExcelJS,
  PDFKit, Ajv, TypeScript and mathjs workflows from isolated investigation inputs;
  report exact missing APIs, assets, native/wasm constraints and budget failures.
  Do not add these libraries to the supported baseline merely because they import.
- Companion separation is delivered as `d798363d54f` on remote main. Base64 web
  APIs are delivered as `6657162ca94`; 47 Node unit tests, 21 integrations and
  lint/typecheck pass. Selected package inventory checks: 27 passing; cache tests:
  30 passing. CI remains pending/canceled across frequent unrelated main pushes.
- Broader probes: Ajv 8.20.0 schema compilation/validation/errors, mathjs 15.3.0
  matrix/symbolic/unit operations, and TypeScript 5.9.3 transpilation pass.
  TypeScript 7.0.2 is a native compiler; its sync API spawns a process and uses
  descriptor pipes/SharedArrayBuffer. It cannot run unchanged in this runtime.
- PDFKit 0.21.0 browser build creates a two-page PDF using named imports after
  preparing import.meta.url and registering its bundled Helvetica data. Missing
  atob/btoa was fixed. Browser package initialization and ESM default export
  mapping need deliberate packaging; it is not added to the supported baseline.
- ExcelJS 4.4.0 initially passed an XLSX styles/formula/merge/roundtrip workflow,
  but repeat runs abort in NG/WASM with memory-out-of-bounds or shape-refcount
  assertions, even during import and with a larger heap. Status: unstable.
  Same esbuild source succeeds when evaluated inline or with a direct Function
  wrapper, but fails through the registered-library path. A synthetic 4 MB module
  passes, so source size alone is not the reproducer. Moving source delivery to a
  synchronous callback and precomputing wrapper dirname did not fix it; both
  experimental changes were removed. Investigation scripts/evidence are under
  out/node-npm-baseline. Runtime default replacement and filesystem/stdio gaps
  remain the next implementation priorities; the full twelve-hour goal is active.
- Packed the companion into a real npm tarball and loaded its extracted sources
  from an isolated consumer directory. Ordinary guest `import { PDFDocument }
  from 'pdf-lib'` created a PDF on the shared virtual filesystem; host pdf-lib
  independently reopened it and verified its page count. Companion publication
  is not requested or claimed. Full package is 12.5 MB compressed/45.2 MB unpacked;
  application bundling can omit unselected libraries, as covered separately.

- Consumer packaging decision: an independently released `safe-bash-node-packages`
  package owns the selected dependencies and publishes prepared guest bundles.
  The worker pins that package, imports its bundle and registers it with Node;
  guest programs keep ordinary npm import names. Package installation occurs only
  during development/build/deployment, never inside a guest invocation. Follow
  the consumer's standalone package/release pattern and publish the package before
  bumping its worker dependency. The earlier local companion is a working
  prototype of this boundary; final package placement and release wiring remain.
- Default NG implementation now passes 55 Node unit tests, 53 public adapter
  tests, and 21 library/shell integrations. Shared CLI parsing preserves preloads,
  environment files and syntax checking. Basic crypto/os/util/url/assert helpers
  cover the existing default command examples; full Node parity is not claimed.
  Source maps still require the explicit SafeJS adapter. Help output was visually
  inspected. Node lint/typecheck and scoped build pass.
- A portable-bundle test reproduced an NG WASM lookup failure after bundling.
  The build now supplies the engine artifact explicitly, including a static
  workerd WASM import and upstream notices. The no-Node-globals execution and
  four platform declaration checks pass. Broader root import checks are still
  being completed while retired dependency artifacts are rebuilt.
- ExcelJS import still reproduces memory corruption with 128 MiB heap, a small
  host bridge, synchronous host callbacks, and multiple stack limits. No ExcelJS
  compatibility claim. Temporary reducers remain under out/node-npm-baseline.
- Default NG checkpoint `1f08be7223` is verified on remote main. Rebuilding the
  assembled dependency closure exposed and fixed retired memory factory imports
  in compression and soffice. The full Node export-boundary suite now passes all
  14 cases, including root registration and portable execution. Soffice's focused
  conversion suite passes all 8 cases; its broader test declarations still need
  the ongoing repository filesystem migration. CI is pending; no release claimed.

Use failing behavior tests first. Commit each verified atomic improvement,
push to main, and monitor CI. Record local commits, remote verification, and
release status separately. No release requested. Do not claim all-library
support from import-only smoke tests or substitute APIs.

### Further verification, December 10

- Private standalone package is ready for review in poe-internal/poe PR #365;
  its CI passes. The packed artifact passed 14 document/library cases and the
  React icon → SVG → shell PNG renderer → PPTX workflow with runtime main.
  Runtime 0.1.911 does not expose library registration, so publication and worker
  activation require a runtime release first. Neither is claimed complete.
- Binary stdin/stdout checkpoint c276b77bcf is on remote main, with 59 unit
  tests and 22 integrations passing locally. Main CI was canceled by subsequent
  main activity; the newer run is pending.
- ECharts 6.1.0 SVG SSR chart creation/disposal and virtual-file output pass after
  adding the standard guest `global` alias. ProtobufJS 8.8.1 schema/codegen,
  signed varints, Unicode and binary roundtrips pass. xmldom 0.9.12 namespace,
  CDATA, DOM mutation and serialization roundtrips pass.
- SheetJS @e965/xlsx 0.20.3 currently stops at a missing `stream` builtin in
  its CommonJS entry. Alternate browser entry and stream requirements need
  investigation before any compatibility claim.
- ExcelJS correction: direct Function-constructor evaluation now also fails;
  inline evaluation still passes. Removing all source bridge callbacks and
  using debug asyncify still reproduces memory faults. Synchronous-engine
  comparison remains useful to isolate the engine/runtime boundary.
- Remote main now includes e3ebbf5cd4 (guest global alias), c59cd460bc
  (child input/context/error output), and 958b06837d (guest process.chdir).
  Child commands receive binary input, replacement environments, relative cwd,
  cancellation and aggregate output limits. Working-directory tests cover
  symlinks, failed changes, module roots and parent-shell isolation. Latest
  verification: 67 unit tests, 9 shell integrations, lint/typecheck; the preceding
  child checkpoint also passed all 23 library/shell integrations and scoped
  build. Remote delivery is verified; main CI remains pending.
- SheetJS @e965/xlsx 0.20.3 passes when bundled from its ESM entry: Unicode,
  formulas, merged cells, XLSX write/read and independent ZIP/XML inspection.
  Its CommonJS entry still requires a stream builtin. This demonstrates a
  package-entry choice, not general Node stream support.
- ExcelJS refinement: both sync and asyncify NG fail with the full bootstrap,
  but minimal contexts (including the web-platform bundle alone) import the
  same source. Function compilation alone passes. Removing all Node builtin
  helpers allows import with the rest of the bootstrap; removing crypto, os,
  util, URL or assert individually does not. Removing global APIs individually,
  replacing require, and a 1 MiB stack do not resolve it. Simple allocation/GC
  pressure passes. The interaction is still unresolved and ExcelJS is unsupported.
- New engine investigation: upstream QuickJS-NG is now 0.18.0; the npm 0.32.0
  wrapper still vendors NG 0.12.1. A local 0.18.0 Asyncify build passes the
  previously crashing ExcelJS workflow, including XLSX styles/formula/merge,
  virtual fs writing and workbook reload, in repeated runs. All 67 Node unit
  tests and 23 integrations pass with that engine injected. This is experimental,
  not yet the shipped engine. The wrapper needed three C API adjustments:
  context-based interrupts and the two external ArrayBuffer realloc callbacks.
  Next: qualify browser/workerd packaging, preserve reproducible source/build
  provenance using the repository's existing frozen-engine pattern, then replace
  the old engine with a regression case. Local toolchain and probes are under
  out/node-npm-baseline; normal runtime builds must not require Emscripten.
- Qualified NG 0.18.0 frozen engine: reproducible WASM and browser loader,
  pinned upstream inputs, toolchain and three patches. The Emscripten allocator
  needs `malloc_usable_size` enabled; without it, retained typed arrays bypass
  the guest heap budget. The regression now rejects caught heap exhaustion and
  verifies the following invocation remains healthy. Correct accounting makes
  the largest icon catalogs exceed 32 MiB, so the default heap is 64 MiB;
  explicit lower limits remain enforced.
- Local qualification: 70 Node unit tests, 24 library/shell integrations,
  14 public export-boundary tests, 21 actual standalone tarball integrations,
  scoped lint/typecheck/build and the package-assembly regression pass. Both
  engine artifacts reproduce byte for byte. Root verification is still running.
- Actual local workerd execution passes PDF creation/text extraction, DOCX,
  PPTX, React icon SVG and JSZip using the extracted standalone npm artifact and
  virtual filesystem. The selected document libraries plus FontAwesome require
  5,867,228 JavaScript bytes and 2,269,028 compressed bytes including three WASM
  modules. Registering all icon catalogs reaches 45,427,787 JavaScript bytes and
  13,221,410 compressed bytes. Both execute locally; this does not verify a
  deployed service's bundle, startup or memory limits. The package README now
  recommends individual catalogs. PDF.js cleanup uses its loading task's
  `destroy()` method; the document proxy in this version has no such method.
- NG 0.18.0 delivery is verified on remote main as `aa017ffd76`; the associated
  DOCX fixture corrections are `094ceba2ce`. Repository ESLint passed in a
  tracked-only checkout (35,144 subjects) without raising its input limits.
  The full unit route stopped during the older task-list-rust build because its
  filesystem types had been removed; main already contained that migration,
  and the working checkout is now rebased onto it. Broad verification remains
  incomplete. Main CI runs continue to be queued or superseded.
- Callback filesystem support is verified on remote main as `0d1c01c48a`:
  `fs.readFile` and `fs.writeFile`, error-first callbacks after current microtasks,
  binary data, encodings, errors and fatal budget enforcement. All 77 Node unit
  tests and 25 library/shell integrations pass, including DOCX callback generation.
  Workerd executes the document bundle, callback-based shell pipeline, redirects
  and literal child arguments; its selected bundle is 2,844,850 compressed bytes
  including five WASM modules. This is local worker execution, not deployment.
- Rejection-hook qualification: the NG bridge retains unhandled Promise reasons
  in guest-accounted memory, removes handled records, and frees records when a
  context closes. Unreturned document-generation failures now fail before a
  later timer or successful exit. Tests cover same-turn handlers, combinators,
  first-error ordering, primitive reasons, cross-context cleanup and failure to
  allocate tracking records. BigInt reasons no longer break host error reporting.
  Both artifacts reproduce; 85 unit tests, 26 library/shell integrations, 14 public
  boundary cases, lint/typecheck and scoped build pass. Actual workerd execution
  also rejects an unhandled Promise and runs the next invocation successfully.
- Additional prepared browser-bundle workflows pass: Mammoth DOCX-to-HTML and
  raw text, Cheerio parsing/selectors/editing, Handlebars templates/helpers,
  Babel TypeScript transformation/source maps, and PDFMake with embedded fonts.
  PDFMake output was independently reopened with pdf-lib. Node-entry probes
  remain separate: Mammoth binds the missing fs.createWriteStream during import;
  Cheerio initially failed on node:stream.
- Node stream implementation uses guest-only readable-stream 4.8.0, events and
  string_decoder, bundled with the existing platform primitives and license
  notices. Failing-first tests cover binary chunks, backpressure, async transforms,
  split Unicode, Buffer identity, errors, early iterator return and cancellation.
  DOCX Packer.toStream output passes independent ZIP/XML inspection. SheetJS's
  CommonJS entry now passes the same XLSX roundtrip as its ESM entry. Cheerio's
  Node entry advances to a missing node:net dependency; it remains unsupported.
  File streams and process.nextTick semantics remain explicit gaps.
- Stream checkpoint verification: 92 Node unit cases, 27 library/shell
  integrations, 57 SafeJS adapter/Buffer cases and 14 public boundary cases pass.
  Scoped lint/typecheck/build, package assembly and actual local workerd execution
  pass. Root ESLint completed all 35,160 configured subjects with zero errors
  and seven ImageMagick warnings in a tracked-only checkout. Selected workerd
  bundle: 2,873,906 compressed bytes including five WASM modules. The shared
  Buffer regression fixture now uses the current memory filesystem factory.
- Sharp 0.35.6's WASM loader explicitly constructs shared WebAssembly memory
  and contains pthread and N-API initialization; its Node path imports
  node:worker_threads. These capabilities are absent in the guest. Bundling the
  package alone cannot support it. Existing shell image commands remain the
  usable path; exact Sharp support still requires a separately qualified bridge
  or a compatible non-threaded engine build, not a renamed partial facade.
- The combined post-rebase rerun exposed a cancellation-test startup race:
  its 250 ms command deadline could win before the host's cancellation timer.
  The test now schedules cancellation after guest Promise-loop readiness and
  checks exact caller-reason identity. The resulting 92-case unit run and scoped
  lint/typecheck pass; the post-rebase 27 integrations and packaging test pass.
- Stream support and cancellation-readiness fixes are verified on remote main
  as `57b5a29b3e` and `d6205d82e8`. Their Package CI run was still pending at
  the start of the next increment; no release or CI success claimed.
- Added virtual file streams using retained handles and bounded 64 KiB transfers.
  Tests cover ranges/Unicode, short writes, append/exclusive creation, pathname
  replacement, early close, blocked-read cancellation, fatal byte limits, flush
  and release failure ordering, creation modes, and the deadline during cleanup.
  A real DOCX workflow streams generation to a file, streams it back into
  patchDocument, and saves the edited archive; independent ZIP/XML checks pass.
  Mammoth's Node entry now converts a virtual DOCX path to HTML and raw text.
  No host filesystem/process fallback is used. Guest AbortSignal delivery remains
  between filesystem calls; parent cancellation can interrupt in-flight calls.
- File-stream verification: 110 Node unit tests, 28 library/shell integrations,
  14 public boundary tests, scoped lint/typecheck/build and actual local workerd
  execution pass. The selected worker bundle is 2,875,927 compressed bytes with
  five WASM modules. The prior stream-support CI run was canceled by later main
  activity. No publication is claimed.
- File streams are verified on remote main as `e32f8922c8`. Its Package CI run
  was canceled as newer main activity arrived; no CI success or release claimed.
- Standard input/output now use guest Node streams, sharing the existing shell
  endpoints and input cursor with descriptor reads. Transfers are bounded to
  64 KiB; tests cover binary data, split Unicode, callback/drain ordering, corked
  console output, producer errors/cleanup, early destruction, cancellation and
  fatal byte limits. A real shell pipeline reads JSON, generates a DOCX stream,
  and redirects it to a ZIP/XML-verified document. Stream scheduling still uses
  guest timers and each host I/O call suspends the guest context.
- Stdio verification: 125 Node unit tests, 29 library/shell integrations,
  14 public boundary tests, scoped lint/typecheck/build and local workerd pass.
  The combined worker document workflow exceeded its default five-second wall
  deadline while other qualification suites ran; isolated execution passed at
  the same limit. Selected worker bundle: 2,876,345 compressed bytes and five
  WASM modules. The standalone package PR checks pass; published safe-bash is
  still 0.1.911, so runtime release remains necessary before worker adoption.
- Stdio is verified on remote main as `b3a5b76297`; Package CI was pending.
- Qualified ReactDOM edge Web Streams: escaped Unicode output, streaming a
  Suspense fallback before its content resolves, render failures and recovery,
  and aborting suspended content with the original reason. A bare root Suspense
  fallback did not flush in either host Node or the guest; the regression uses
  a surrounding shell element, matching upstream behavior. The selected edge
  entry still does not export the Node-only renderToPipeableStream API.
- Qualified JSZip Node streams with a 150,000-byte streamed member, DEFLATE,
  Unicode filenames, empty files, independent archive parsing and exact byte
  comparison, plus propagation of a source-stream failure. These workflows use
  the existing selected bundles and require no additional dependency.
- Post-rebase verification rebuilt current filesystem/I/O dependencies, then
  passed all 125 Node unit tests and 35 integrations. The six new stream cases
  also pass against the actual extracted standalone package artifact. Scoped
  lint/typecheck passed. The initial integration attempt detected the old I/O
  build missing prepareCopyBackup; rebuilding resolved that artifact mismatch.
- ReactDOM and JSZip streaming also execute in local workerd against the
  standalone artifact. The expanded selected worker bundle is 2,879,040
  compressed bytes with five WASM modules. Stream qualification was pushed
  as `c77187350d`; no package publication claimed.
- Added an invocation-owned process.nextTick queue and connected readable-stream
  scheduling to it. Native Node comparisons define CommonJS versus ESM order,
  nested ticks, ticks created by Promise jobs, preloads and timer callbacks.
  Preload microtasks run before ESM entry, but their queued ticks wait until its
  microtask phase ends; entry code may still handle a preload rejection. Tests
  also cover callback arguments, top-level await, error retirement, parent
  cancellation, fatal operation limits and retained-argument heap accounting.
- nextTick qualification passes 141 Node unit tests, 35 library/shell
  integrations, 14 public boundary cases, scoped lint/typecheck/build and local
  workerd, including an explicit ESM tick-order assertion. The previous library
  stream CI run was canceled by newer main activity.
- nextTick is verified on remote main as `2ced252599`; Package CI was pending.
  Selected worker bundle with explicit tick-order verification: 2,879,426
  compressed bytes, five WASM modules.
- Further Node-entry probes: ProtobufJS passes a Unicode/binary roundtrip;
  ExcelJS stops at missing constants, PDFKit at missing module, and TypeScript
  5.9.3 at missing fs.realpathSync. Browser-entry successes remain distinct.
- Added virtual realpathSync and its native method. Native Node comparisons
  verified their different symlink/dotdot order and empty-path handling. Tests
  cover relative paths/cwd, Unicode and Buffer encodings, missing and broken
  links, cycles, invalid arguments and parent cancellation. TypeScript's Node
  entry now reads a virtual source via a symlink, transpiles it, emits a source
  map, and executes the generated ES module. Its sys.writeFile still requires
  openSync/writeSync/closeSync; full compiler/watch workflows are not claimed.
- Realpath verification passes 145 Node unit tests, 36 integrations, scoped
  lint/typecheck/build, and local workerd running both the document bundle and
  a separate TypeScript transpilation invocation. Adding the optional prepared
  TypeScript bundle brings this worker to 3,905,055 compressed bytes with five
  WASM modules. The prior nextTick CI run was superseded/canceled.
- Realpath support was pushed as `250dd5d119`. Preparing synchronous descriptor
  support exposed a data-path bug: lexical normalization before fs traversal
  could read or overwrite the wrong file through symlink/.. and incorrectly
  accept missing/../file or trailing slashes. Failing-first regressions cover
  reads, writes, streams, stat, exists, mkdir and child cwd dispatch. Filesystem
  calls now preserve segments for safe-fs traversal; entry and module filenames
  retain Node's lexical resolution. Child cwd is canonicalized before dispatch.
- Path traversal verification passes 148 unit tests, 36 integrations, scoped
  lint/typecheck/build, and local workerd checks that read through symlink/..
  and dispatch a child command from its physical cwd. Existing document and
  TypeScript worker workflows continue to pass.
- Added synchronous virtual descriptors: open/read/write/close, explicit and
  implicit positions, byte views, string writes, shared stdio and descriptor
  readFile/writeFile. Short writes remain observable and whole-file writes
  retry. Append cursor updates use atomic receipts; unavailable positions fail
  implicit reads with ESPIPE. Explicitly positioned file streams keep their
  offsets separate from the descriptor cursor. Numeric flags and options-object
  read/write overloads are not implemented.
- Descriptor qualification passes 162 unit tests, 36 integrations, 14 public
  boundary checks, scoped lint/typecheck and the maintained workspace build.
  Tests include invalid ranges, zero-length transfers, access modes, binary
  stdio, cancellation cleanup, and cumulative descriptor budgets. TypeScript's
  actual sys.writeFile emits code with a 70,000-character literal and its source
  map; the emitted module executes successfully. Local workerd also executes
  sys.writeFile alongside the standalone document bundles and shared shell/FS
  checks: 3,906,127 compressed bytes with five WASM modules. Full TypeScript
  compiler/watch APIs remain unqualified. Prior path-traversal Package CI was
  still pending; no release or npm publication claimed.
- Descriptors are verified on remote main as b706862126; its Package CI build
  is in progress. Added module.createRequire with virtual absolute/file-URL
  anchors, shared cache, selected packages and source budgets. Tests reject
  invalid anchors and attempts to register a replacement module builtin.
  Verification passes 167 unit tests, 36 integrations, scoped lint/typecheck,
  maintained workspace build and local workerd (3,906,260 compressed bytes).
  PDFKit's Node entry now reaches missing zlib; its packaged font assets still
  need qualification. ExcelJS still reaches missing constants; TypeScript and
  ProtobufJS Node-entry probes pass. No release or publication claimed.
- createRequire is verified on remote main as 28715a0242; Package CI was pending.
  Added synchronous zlib codecs by reusing the existing bounded WASM compression
  engine. Native Node cross-decoding verifies raw DEFLATE/zlib/gzip, concatenated
  gzip members, Unicode/binary views, corrupt/truncated data and bounded expansion.
  The png-js 3.0.0 Node entry decodes an actual PNG with exact pixel verification.
  PDFKit 0.21.0 now passes the missing zlib import but encounters a URL/asset
  loading failure in its bundled dependency graph; unchanged Node-entry PDFKit
  support is still not claimed. Streaming/callback compression remains absent.
- Synchronous codec verification passes 173 unit tests, 36 integrations,
  14 public boundary cases, scoped lint/typecheck and the maintained workspace
  build. Local workerd runs the standalone libraries, TypeScript and compression
  with 3,908,116 compressed bytes and the same five WASM modules. No release or
  package publication claimed.
- Synchronous zlib is verified on remote main as 813a270a8d after rebasing over
  an unrelated mcpfs fix. Added callback codecs using the invocation scheduler,
  with synchronous argument checks, deferred codec errors, callback exception/
  rejection propagation and fatal byte budgets. png-js 3.0.0's asynchronous
  decodePixels workflow returns the same independently checked pixel bytes.
  Verification passes 177 unit tests, 36 integrations, scoped lint/typecheck,
  maintained build and local workerd callback compression (3,908,170 compressed
  bytes, five WASM modules). Package CI for the prior increment was pending.
- Callback compression is verified on remote main as 18d1b31cf9. Added virtual
  filesystem constants, numeric equivalents of the supported string open flags
  for descriptors/streams, and stat mode bits derived from provider permissions
  and type. Unknown permissions stay absent; unsupported numeric combinations
  fail before file effects. Verification passes 183 unit tests, 36 integrations,
  scoped lint/typecheck/build and local workerd (3,908,809 compressed bytes).
- ExcelJS now reaches missing util.inherits in lazystream. Unminified probes
  located PDFKit's remaining URL failure in unicode-properties/binaryTrie.node.js:
  esbuild's CJS conversion replaces import.meta with an empty object before
  its data.trie URL is constructed. This is a bundle/asset-preparation gap;
  the prepared browser workflow remains separately qualified. Latest Package CI
  was in progress on a newer main commit; no release/publication claimed.
- Filesystem constants are verified on remote main as fb31e4276f. Added
  util.inherits with prototype preservation and the standard super_ property;
  tests exercise an actual function-style Transform subclass. Verification
  passes 186 unit tests, 36 integrations, scoped lint/typecheck/build and local
  workerd (3,908,951 compressed bytes). ExcelJS reaches missing zlib.DeflateRaw
  in crc32-stream after this fix; streaming compression is the next gap.
  The standalone package PR remains open/ready with passing checks, not merged
  or published. Six new streaming-codec regressions fail before implementation.
- util.inherits was pushed as 5946902f46. Added bounded streaming compression
  constructors/factories backed by retained WASM codecs. Pulling output pauses
  at readable backpressure; destruction, errors and invocation completion close
  codecs. Input/output totals independently share the per-codec fileBytes cap.
  Tests cover subclasses, split concatenated gzip members, invalid/truncated
  streams, empty streams, trailing raw-deflate data, aborts, paused destruction,
  pending callbacks, and fatal cumulative input/expansion limits.
- Streaming verification passes 197 unit tests, 37 integrations, scoped
  lint/typecheck and maintained build. An actual shell stdin/gzip/stdout redirect
  roundtrip is independently decoded with native Node; workerd runs streaming
  codecs with the standalone document bundles (3,909,973 compressed bytes, five
  WASM modules). ExcelJS advances to missing Buffer.writeUInt32LE in unzipper.
  Explicit codec flush/reset controls, dictionaries and custom window sizes
  remain unsupported. Prior CI was superseded by newer main activity.
- Streaming compression is verified on remote main as 111aa20b5a. Added guest
  Buffer signed/unsigned 8/16/32-bit integer methods and Uint aliases; 460 native
  Node value/offset comparisons cover overflow, coercion, errors and shared-view
  boundaries. The explicit SafeJS Buffer source remains unchanged. Verification
  passes 200 unit tests, 37 integrations, scoped lint/typecheck/build and local
  workerd (3,910,548 compressed bytes, five WASM modules).
- ExcelJS's complete Node entry now reaches process.umask in fstream; its
  standalone streaming-writer subpath reaches Buffer.write during XML assembly.
  These are distinct remaining gaps; neither workflow is counted as supported.
  The streaming-writer probe includes independent ZIP/shared-string/cell-value
  checks for when execution succeeds. Latest Package CI remains pending.

- Buffer integer methods are verified on remote main as c58a37482f. Added
  Buffer.write overloads with bounded prefix encoding and complete UTF-8
  characters. Native Node comparisons cover truncation, invalid arguments,
  Unicode hex/base64 decoding and shared views; fatal encoding limits cannot
  be swallowed. A 256 KiB hex/base64 probe completes with exact byte checks.
  Verification passes 204 unit tests, 37 integrations, scoped lint/typecheck,
  maintained build and local workerd (3,911,088 compressed bytes, five WASM
  modules). The standalone package PR remains open/ready with passing checks.
- ExcelJS streaming writer now completes with a 10,000-operation allowance,
  but independent ZIP inspection found empty shared strings and other XML parts.
  Traced this to archiver-utils calling new Buffer(string), which currently
  creates an empty byte array. Worksheet streaming survives. This workflow
  remains unsupported pending a constructor fix and independent artifact checks.
  Full ExcelJS Node entry still fails at process.umask. Package CI is pending;
  no release or npm publication claimed.

- Buffer.write is verified on remote main as 2b0d641a0d. Fixed legacy
  new Buffer(string, encoding) through the shared bounded encoder. Failing-first
  tests reproduced empty XML and numeric-string misallocation; regressions also
  preserve array copies, shared ArrayBuffer views and zero-filled allocation.
  The explicit SafeJS adapter is covered because it shares the Buffer source.
- ExcelJS's actual Node streaming-writer subpath now passes independent ZIP
  checks and native ExcelJS reload of all 100 Unicode rows, numeric values and
  header formatting, with an explicit 10,000-operation allowance. Full ExcelJS
  Node-entry loading still needs process.umask; no blanket ExcelJS claim.
  Verification passes 208 unit tests, 38 integrations, scoped lint/typecheck,
  maintained build and four existing SafeJS Buffer cases. Local workerd passes
  the standalone libraries and optional ExcelJS writer/TypeScript bundles
  (4,113,551 compressed bytes, five WASM modules). Package CI for the prior
  increment is pending; no release or publication claimed.

- Legacy Buffer construction is verified on remote main as bec2e20ced. Added
  read-only process.umask(): zero means no additional Node mask; provider defaults
  and explicit modes still apply. Setter calls fail with ERR_METHOD_NOT_IMPLEMENTED
  and never read or mutate the host mask. Two failing-first regressions cover
  this contract and actual creation modes through descriptors/streams/files.
  Verification passes 210 unit tests, 38 integrations, scoped lint/typecheck
  and local workerd including the standalone package and optional ExcelJS writer
  (4,113,645 compressed bytes, five WASM modules).
- Full ExcelJS Node entry advances to tmp's os.constants.errno lookup. Source
  inspection also identifies eager fs.rmdirSync binding and process.addListener
  for exit cleanup. The qualified writer-subpath bundle avoids this reader-only
  dependency chain; complete Node-entry support remains unclaimed. Minified
  TypeScript 5.9.3 and ProtobufJS probes continue to pass. Unminified TypeScript
  exceeds the default 64 MiB heap; minification remains part of preparation.
  Package CI remains pending; no publication or deployed-worker claim.

- Read-only umask is verified on remote main as 0af549a3cf. Qualified a prepared
  PDFKit 0.21.0 Node entry by selecting browser-compatible asset dependencies
  and registering Helvetica at bundle time. Two maintained integrations stream
  two-page PDFs through virtual fs, then independently verify page metadata,
  image dimensions/pixel bytes, embedded Type0 font/ToUnicode data and exact
  text extraction using PDF.js. The embedded DejaVuSans workflow exceeds
  1,000 and 10,000 operations but passes with an explicit 100,000-operation cap.
  PDF/A ICC assets and unchanged Node asset loading remain unqualified.
- PDFKit is pinned as a development-only integration dependency, with matching
  private-workspace metadata; it is not auto-registered or added to the baseline.
  Verification passes 210 unit tests, 40 integrations, scoped lint/typecheck
  and matching workspace metadata. Workerd passes the standalone baseline,
  optional ExcelJS writer/TypeScript, and the PDFKit PNG/custom-font workflow
  (4,758,550 compressed bytes including the test font, five WASM modules).
  Package CI remains pending; no release/publication or deployed-worker claim.

- Prepared PDFKit qualification is verified on remote main as 4aaa1eb137.
  A real TypeScript project probe reproduced silent empty discovery because
  fs.readdirSync with Dirents was absent. Added bounded directory enumeration,
  preserving provider filename bytes, symlink types and physical path traversal.
  Guest Dirents expose the standard type predicates and parent path. Encodings,
  raw Buffer names, unsupported options, provider pagination, fatal byte limits
  and caller cancellation/handle cleanup have maintained regressions.
- TypeScript 5.9.3 now discovers and type-checks a two-file ES2022 project,
  emits JavaScript/declarations/source maps, and executes the result. A separate
  semantic-error case proves noEmitOnError leaves output absent. Tests supply
  the package's standard-library declarations in virtual files, allow 10,000
  operations and use a 15-second deadline. Watch mode remains unqualified.
- Verification passes 217 unit tests, 42 integrations, 14 public boundary cases,
  scoped lint/typecheck and the maintained workspace build. The first workerd
  compiler probe mixed 5.9.3 code with the separate native 7.x package's asset
  directory; corrected the probe to use one package root and require lib.es5.d.ts.
  The corrected worker passes the actual compiler project plus prior standalone
  libraries, ExcelJS writer and PDFKit workflows (5,195,147 compressed bytes
  including test fonts/declarations, five WASM modules). Package CI remains
  pending; no release/publication or deployed-worker claim.

- Directory/TypeScript project support is verified on remote main as 2791ef478e.
  Adding a virtual-file PNG to the real ExcelJS streaming writer reproduced
  missing callback lstat and graceful-fs's use of ReadStream.apply. Added virtual
  stat/lstat sync, callback and promise forms, preserving provider timestamps,
  symlink semantics and permission errors. Stream constructors now support both
  function-style and class-style inheritance without replacing the receiver.
- Metadata regressions cover missing fields, fractional/negative timestamps,
  invalid options, callback failures and mutation after scheduling. The XLSX
  integration independently verifies the exact archived PNG bytes, all ZIP parts
  and native ExcelJS reopening. Verification passes 226 units, 42 integrations,
  14 public boundary cases, scoped lint/typecheck and maintained workspace build.
  Workerd passes the standalone baseline, file-backed ExcelJS image, PDFKit and
  TypeScript project workflows (5,195,689 compressed bytes, five WASM modules).
  Standalone PR 365 remains open/mergeable with passing checks; poe-code Package
  CI remains pending. Neither package publication nor deployment is claimed.

- File-backed archive media support is verified on remote main as 2fdb87894b.
  Its CI was cancelled by a later main push. An additional actual Archiver
  workflow (resolved from ExcelJS's dependency tree) reproduced an instanceof
  failure when supplying precomputed file metadata. Metadata APIs now return
  fs.Stats instances with shared predicates and matching CJS/ESM identity.
  The prepared archive is independently decoded to verify Unicode names/bytes.
- Verification passes 227 units, 43 integrations, scoped lint/typecheck and the
  maintained workspace build. Workerd verifies Stats identity plus the baseline,
  ExcelJS, PDFKit and TypeScript workflows (5,195,688 compressed bytes, five WASM
  modules). No new default library or installation step was added. CI on newer
  main remains pending; no publication/deployment claim.

- Stats identity support is verified on remote main as cb15153f61. Actual
  recursive Archiver use reproduced missing callback readdir, then missing
  readlinkSync and path.relative for symbolic links. Added callback/promise
  directory reads over the same bounded enumerator, raw-byte link-target reads,
  and cwd-aware POSIX relative paths. Directory options are captured before
  callbacks run; unsupported recursion remains rejected.
- Archive verification preserves Unicode files, hidden binary files, empty
  directories, dangling links and parent links without following them. This
  workflow exceeds 1,000 operations and passes with an explicit 10,000 cap.
  Link reads preserve raw invalid-UTF8 bytes and physical parent traversal;
  success, provider failure, cancellation and fatal byte limits release lookup
  references. Directory callback/promise limits and cancellation release handles.
  Relative paths match native Node across roots, dotdot, Unicode, empty paths,
  NUL-containing lexical strings and working-directory changes.
- Verification passes 239 units, 44 integrations, 14 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Workerd passes the
  complete archive workflow and checks actual ZIP symlink mode bits in addition
  to the baseline, ExcelJS, PDFKit and TypeScript workflows (5,338,018 compressed
  bytes, five WASM modules). No default-library expansion or publication.

- Directory/archive support is verified on remote main as c589ad7660. Its CI
  reached the build job and remains in progress. New actual-package probes:
  Arrow 21.2.0 numeric/Unicode IPC roundtrips pass native decoding; Mammoth 1.13.1
  now reads a virtual DOCX path through its Node entry and returns expected HTML.
  Avsc 5.7.9's schema entry reproduced missing util.debuglog at import and then
  Buffer.writeFloatLE during serialization. Added guest debug logging with an
  initial NODE_DEBUG selection, literal/wildcard categories, lazy optimization
  callback and bounded stderr; disabled logging does not format arguments.
- Float/double Buffer reads and writes use guest DataView storage, preserve
  shared-view offsets and match native Node bytes, coercions and bounds errors.
  Tests cover signed zero, subnormals, finite overflow, NaN/infinities, invalid
  values/offsets and unchanged bytes after rejection. Prepared Avro schema records
  match native serialized bytes including long strings, binary fields, unions,
  nested records, invalid-record rejection and recovery. Avsc is pinned only as
  a development test input. Its full Node entry still needs util.deprecate.
- React PDF 4.9.2 initially failed on Node font asset loading. Preparing its
  browser-compatible asset dependencies and registering all standard PDFKit fonts
  gets past that boundary; rendering then reproducibly fails in Yoga because
  WebAssembly is absent from the guest. This is not counted as renderer support.
- Verification passes 245 units, 45 integrations, 14 public boundary cases,
  scoped lint/typecheck, manifest metadata consistency and maintained workspace
  build. Workerd passes optional Avro, Arrow and Mammoth workflows plus prior
  libraries; native Avro/Arrow independently decode the returned worker bytes.
  Combined test payload is 5,538,615 compressed bytes with five WASM modules.
  No new default selection, npm publication or deployed-worker claim.

- Prepared Avro schema support is verified on remote main as 8bb8eae4b4.
  Expanding to the actual Node entry/file-container APIs reproduced missing
  util.deprecate and WriteStream defaultEncoding. Deprecation wrappers preserve
  call receivers/results/errors, constructor/static inheritance and length;
  warnings are scheduled once per wrapper or code and obey suppression,
  throwDeprecation and output budgets. Warning events/trace flags remain absent.
  Write-stream default encodings and explicit encoding precedence match native
  Node WriteStream with memfs backing; invalid encodings create no file.
- Streaming container decode then reproduced a separate data-corruption defect:
  Buffer.concat stopped at an empty chunk and left later output zero-filled.
  Removed that early exit and matched native empty-list semantics. Both QuickJS
  and explicit SafeJS pass native comparisons with leading/middle/trailing empty
  chunks, truncation, padding and copy independence. Corrected a prior fixture
  that expected Buffer.concat([],1.5) to throw: native returns empty. Nonempty
  invalid-length rejection remains tested. This fix is committed separately.
- The full Avro Node entry now creates a deflate-compressed container in one
  invocation, then extracts its header and streams 32 records in another.
  Native Avro independently decodes the bytes fed in seven-byte chunks. The
  workflow uses an explicit 10,000-operation cap. Verification passes 252 units,
  46 integrations, 18 public Buffer/export cases, scoped lint/typecheck and the
  maintained workspace build. Workerd passes the cross-invocation file workflow
  plus prior libraries, with native container decoding (5,554,106 compressed
  bytes, five WASM modules). CI remains in progress; no publication/deployment.

- Full ExcelJS 4.4.0 Node entry reproduced eager tmp imports requiring errno
  constants, rmdirSync and process exit listeners, then callback fs.access while
  reading a workbook. Added only those missing surfaces: empty-directory removal,
  provider-backed access checks, ENOENT/EBADF guest errno values, and guest
  EventEmitter lifecycle. Exit listeners run after queued work or ordinary
  uncaught failures; scheduled work is abandoned. Cancellation, deadline and
  exhausted operation/output budgets skip guest exit cleanup. Host handles still
  release. Directory removal never follows the final symlink or recurses.
- ExcelJS now writes and rereads virtual XLSX paths with Unicode and formulas;
  native ExcelJS independently opens the result. Streaming readers and tmp file
  APIs remain unqualified. Verification passes 272 units, 47 integrations,
  18 public boundary cases, scoped lint/typecheck and maintained workspace build.
  Workerd passes full ExcelJS file roundtrips plus the previous baseline,
  Archiver, PDFKit, TypeScript, Avro, Arrow and Mammoth probes. Combined optional
  payload is 5,709,126 compressed bytes and five WASM modules. Standalone PR 365
  remains open with passing checks. Earlier poe-code CI was superseded by a new
  main run; no npm publication or deployed-worker acceptance is claimed.

- Full ExcelJS workbook file support is verified on remote main as 44b91f17e1.
  Its streaming reader reproduced a separate Buffer defect before reaching tmp:
  inherited typed-array indexOf searched numbers only, so ZIP descriptor byte
  signatures were missed. Added byte/string indexOf, lastIndexOf and includes,
  checked against native Node for offsets, invalid inputs, encodings, empty
  needles, shared views and UTF-16 odd-byte behavior. Both QuickJS and explicit
  SafeJS pass; the exhaustive QuickJS table covers 3,998 native comparisons.
- Actual Unzipper event-based parsing now decodes streamed ZIP descriptors over
  seven-byte virtual reads, independently compared with the native ZIP decoder.
  Its forceStream parser combined with promise pipeline and async iteration still
  reports Premature close, whereas native Node succeeds; this remains a gap.
  ExcelJS's own iterator gets past ZIP decoding and now reaches missing tmp file
  callbacks; its new streaming-reader test remains uncommitted/in progress.
- Buffer verification passes 274 units, 18 public boundary cases, scoped
  lint/typecheck and maintained workspace build. The 48 completed integrations
  pass; the unfinished ExcelJS streaming-reader case is excluded explicitly.
  Workerd passes the baseline and optional library probes, including Buffer byte
  search (5,710,126 compressed bytes, five WASM modules). No publication claim.

- Buffer byte/string search support is verified on remote main as b126812081.
  ExcelJS streaming reads then reproduced missing realpath/open/close/unlink
  callbacks and tmp's O_CREAT|O_EXCL|O_RDWR flag combination without O_TRUNC.
  Added those operations over existing bounded filesystem/descriptor ownership;
  unlink never removes directories or follows the final link. Legacy callback
  realpath captures its absolute spelling before a later process.chdir.
- Streaming ExcelJS now reads two deferred worksheets through virtual temporary
  files and removes them after normal completion, early break and an ordinary
  uncaught error. Actual tmp also tolerates caller-closed descriptors and removed
  paths during cleanup, validating ENOENT/EBADF compatibility. Cancellation,
  provider failures and callback/flush errors release handles/path references.
  Forced cancellation still skips guest cleanup and can leave temporary paths;
  applications own scratch-directory lifecycle. No ambient temporary directory
  is created, and the guest TMPDIR must already exist in its virtual filesystem.
- All 286 units and 52 integrations now pass, including the previously unfinished reader.
  Scoped lint/typecheck, maintained workspace build and 18 public boundary cases
  pass. Workerd verifies streaming read contents and an empty scratch directory
  after the command, alongside earlier library probes (5,710,595 compressed
  bytes, five WASM modules). Package CI on prior main remains pending. No npm
  publication or deployed-worker acceptance is claimed.

- ExcelJS streaming-reader support is verified on remote main as 992524e249.
  Traced Unzipper's premature-close gap to Bluebird's Node detection: without
  process's native object tag it selected browser microtasks, finishing the
  parser before asynchronous input reached EOF. Added Symbol.toStringTag with
  native Node's property descriptor. This fixes ordinary promise pipeline plus
  async iteration; no library-specific stream workaround is required.
- Native differential process identity checks, 286 units, all 53 integrations,
  scoped lint/typecheck, maintained workspace build and 18 public boundary cases
  pass. Workerd now additionally verifies Unzipper pipelines with seven-byte
  file reads, plus prior library workflows (5,825,442 compressed bytes, five WASM
  modules). Node detection makes PDF.js report its unavailable native canvas and
  builtin-loader setup; byte parsing/text extraction still pass. Rendering and
  external asset loading remain unsupported. CI remains pending; no publication.

- Added process.getBuiltinModule over the existing guest builtin map. CJS/ESM
  identity is preserved; unavailable modules return undefined and consumer loaders
  are never invoked. This removes PDF.js's missing-require warning.
- Actual PDF.js now reads prepared LiberationSans from the virtual filesystem
  and decodes Japanese CID text using two matching binary CMaps. Provider byte
  counts verify the assets were read. A restrictive file budget aborts before
  font transfer even when PDF.js catches its own read failure. Assets remain
  application-supplied; canvas rendering, URL inputs and guest WASM remain gaps.
- Verification passes 287 units, 56 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Workerd passes the
  baseline and optional library probes including prepared PDF.js fonts/CMaps
  (18,854,506 JavaScript bytes, 5,970,776 compressed bytes, five WASM modules).
  No npm publication or deployed-worker acceptance is claimed.

- PDF.js font/CMap support is verified on remote main as a07d0bee28. Its ordinary
  file reader reproduced URLs serialized as literal paths, null stream options
  rejected, and readable-stream's unimplemented Readable.toWeb adapter.
- Filesystem path APIs now decode guest file URL objects before synchronous work
  or callback/stream scheduling. Unicode, symlinks, URL mutation, invalid schemes,
  remote authorities and encoded slashes are covered; numeric stdio and virtual
  descriptor behavior remains intact. No host path or network authority is added.
- Readable.toWeb now preserves guest backpressure, cancellation and object values,
  copies byte buffers, propagates errors and closes virtual file descriptors.
  Tests cover zero-sized queues, invalid strategies, failure during size accounting,
  premature close and missing paths. Other Node/Web adapters remain unavailable.
- Actual PDF.js reads absolute/relative virtual paths and file URLs, extracts text
  through ranged reads, rejects missing/malformed documents and recovers afterward.
  Provider acquisition/release counts balance after cancelled and ranged streams.
  Verification: 296 units, 58 integrations, 18 public boundaries, scoped lint/typecheck
  and maintained workspace build pass. Workerd passes all prior library probes
  with file-backed PDF.js (18,856,545 JS bytes, 5,971,107 compressed, five WASM modules).
  Standalone PR 365 remains open with passing checks. No publication/deployment.

- Virtual PDF.js file reading is verified on remote main as d84edca16f. Additional
  probes found Yauzl 3.4.0 memory ZIP parsing works, while file parsing requires
  fstat and positional callback read. Babel 8.1.5 currently fails on node:tty;
  Tar 7.5.22 initializes path.win32 helpers, which remain unavailable. Neither
  Babel nor Tar is claimed supported. No guest installation is introduced.
- Added fs.fstatSync/callback fs.fstat over retained virtual descriptors and
  positional callback fs.read. Metadata survives unlink/replacement without
  reopening paths. Reads preserve Buffer/view identity, offsets, explicit versus
  implicit cursors and EOF. Invalid arguments fail before scheduling; filesystem
  errors are deferred. Callback throws/rejections, budgets and caller cancellation
  release handles and retain the correct failure.
- Prepared Yazl 3.3.1 and Yauzl 3.4.0 now roundtrip compressed and stored ZIP/ZIP64
  entries from virtual files, Unicode filenames, comments, binary and empty data.
  Tests cover malformed input, early close and borrowed descriptors; the separate
  ZIP64-capable office codec independently decodes generated contents. The small
  sync ZIP test reader lacks ZIP64 support, so it is not used as that oracle.
- Verification passes 302 units, 60 integrations, 18 public boundary cases plus
  six focused descriptor tests, scoped lint/typecheck and maintained workspace
  build. Workerd additionally passes virtual Yauzl ZIP64 reading with all prior
  probes (18,900,229 JS bytes, 5,984,146 compressed, five WASM modules).
  Package CI remains pending. No npm publication or deployed-worker acceptance.

- Yauzl virtual ZIP readers are verified on remote main as 01d6941993. Broadened
  baseline PptxGenJS tests now verify combo and pie charts, embedded editable XLSX
  data read independently with native ExcelJS, master-layout text, speaker notes
  and hyperlinks. React-icon SVG bytes survive direct embedding unchanged.
- Compared SVG embedding with native PptxGenJS: its Node implementation uses a
  broken-image PNG preview even while retaining the SVG. This is a library
  limitation, documented alongside the already-tested rsvg-convert PNG workflow.
  PptxGenJS emits packages; these checks do not claim slide rendering support.
- All 62 integrations and scoped lint/typecheck pass. The workerd probe also
  generates combo charts and independently reopens the embedded workbook with
  guest ExcelJS, alongside previous library cases (18,901,758 JS bytes, 5,984,566
  compressed, five WASM modules). No runtime code changed in this checkpoint.
  Package CI remains pending. No npm publication or deployed-worker acceptance.

- Editable PowerPoint chart verification is on remote main as 86813a97d0. Babel
  standalone 8.1.6 successfully compiles JavaScript within default limits, but its
  JSX output exposed missing react/jsx-runtime in the selected React package.
- Both prototype and standalone bundle builders now include React's jsx-runtime
  and jsx-dev-runtime subpaths with their shared React selection. Externalizing
  the React package root also excluded its subpaths, causing self-importing empty
  bundles; exact bare-react resolution fixes this. Build tests reject self-imports
  and verify that ReactDOM/icon selections share all dependency loader identities.
- Production JSX creates keyed elements/fragments and renders hook-using components
  with the same React state through CJS and ESM. jsxDEV stays undefined, matching
  the selected production React builds. No Babel dependency is added to the
  baseline: it remains an independently prepared optional consumer library.
- Four prototype bundle tests, five standalone package tests, all 64 runtime
  integrations, package lint and Node lint/typecheck pass. A real packed standalone
  artifact runs in workerd with all prior probes plus Babel TSX compilation,
  virtual compiled-module loading, ReactDOM rendering, source maps and recovery
  after syntax errors. Combined optional payload: 21,158,502 JS bytes, 6,548,462
  compressed bytes, five WASM modules. Standalone branch was rebased on latest main.
  No npm publication or deployed-worker acceptance is claimed.

- React JSX bundle support is verified on remote main as 89fef8dbc6. Added guest
  Web Crypto random fills/UUIDs using the existing host cryptographic RNG bridge,
  shared by global crypto and node:crypto.webcrypto. Integer-view identity/offsets,
  quota/receiver errors and fatal invocation budgets are tested; SubtleCrypto
  remains unavailable. No network or host-module access is added.
- PDFKit generates RC4, AES-128 and AES-256 encrypted virtual files that PDF.js
  decrypts with user/owner passwords, asynchronous retries and cancelled prompts.
  Native PDF.js confirms cancellation rejects PasswordException (NEED_PASSWORD).
  AES-256 Unicode passwords work within PDFKit's SASLprep restrictions; emoji
  rejected as Unicode 3.2 unassigned characters also fail in native PDFKit.
- Verification passes 305 units, 67 integrations, 18 public boundary cases,
  scoped lint/typecheck and the maintained workspace build. The extracted
  standalone artifact passes actual workerd including AES-256 file decryption
  and all prior optional probes: 21,160,374 JS bytes, 6,548,743 compressed bytes,
  five WASM modules. Package CI is pending; standalone PR 365 checks passed.
  No npm publication or deployed-worker acceptance is claimed.

- Encrypted PDF workflows are verified on remote main as 5eb715d4d3. The next
  concrete library failure was fast-glob 3.3.3 calling missing path.isAbsolute.
  Added the POSIX API with Node input validation and named-import identity tests.
  It does not grant Windows filesystem access or install any package at runtime.
- Real fast-glob sync, promise and stream outputs match native fast-glob over
  equivalent in-memory fixtures: exclusions, braces/extglobs, absolute paths,
  hidden files, Unicode, literal metacharacters, symlinks and metadata. Provider
  errors propagate or suppress as requested and directory handles close. Cyclic
  traversal still terminates at fatal invocation limits despite suppressErrors.
- Verification passes 306 units, 74 integrations, 18 public boundary cases,
  scoped lint/typecheck and the maintained workspace build. Workerd passes all
  previous probes plus fast-glob: 21,245,585 JS bytes, 6,575,105 compressed bytes,
  five WASM modules. Standalone PR 365 remains open, mergeable, with passing checks.
  Main Package CI was superseded/cancelled; newer main CI is pending. No release.
- Removed a stale README statement that contradicted the verified full ExcelJS
  Node support. Additional exploratory Node bundles pass PostCSS 8.5.23 CSS
  transforms with chained source maps loaded from virtual files, and jpeg-js
  0.4.4 JPEG encoding/decoding. These are probes, not baseline package additions.

- Fast-glob support is verified on remote main as d7749f8678. Added a DOCX template
  workflow covering placeholders split across text runs, detection, streamed
  input/output, and SVG image replacement with PNG fallbacks in body/header/footer.
  Independent ZIP/XML checks verify Unicode escaping, dimensions, relationships,
  hyperlink retention and exact image bytes. Malformed input rejects and a later
  valid template read still succeeds. Tiny 31-byte reads require 10,000 operations.
- All 75 integrations and scoped lint/typecheck pass. Workerd runs the extracted
  standalone artifact through the same template workflow alongside previous probes:
  21,247,639 JS bytes, 6,575,954 compressed bytes, five WASM modules. Raw SVG strings
  are not docx's image input format; byte buffers are used, matching its API.
  No runtime changes in this checkpoint. No npm publication or deployed acceptance.

- DOCX template image verification is on remote main as 50f6af5c2f. Fast CSV
  exposed missing util.promisify. Added error-first callback conversion with exact
  receiver preservation (including null/primitive receivers), original descriptors,
  the shared custom hook and idempotence. Falsy errors, multiple callbacks, throws
  after callback, invalid hooks, and hook-property mutation are covered. Native
  named-result metadata and promise-return deprecation warnings remain unavailable.
- Maintained Fast CSV 4.3 format/parse tests cover virtual Unicode/quoted/multiline
  files, BOMs, tiny reads, asynchronous transforms, malformed input and recovery.
  Native Fast CSV independently parses generated bytes. Its parseFile helper
  does not forward source errors even natively; stream pipeline catches them.
  Separate Fast CSV 5.0.8 probes and the actual worker roundtrip also pass.
- Verification passes 309 units, 77 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Workerd additionally
  passes Sass 1.109.0 async virtual-file compilation, Less 4.9.1 imports/maps,
  PostCSS transforms/maps and jpeg-js image roundtrips, with all prior probes:
  24,966,685 JS bytes, 7,400,049 compressed bytes, five WASM modules. Less's dynamic
  source-map dependency must be explicitly prepared/selected (0.6.1 tested).
- PNGJS 7.0.0 remains unsupported: it requests zlib strategy 3, and its synchronous
  reader accesses private native zlib handles. These are not silently shimmed.
  No new baseline libraries, npm publication or deployed-worker claim.

- Callback promisification and Fast CSV support are verified on remote main as
  1cb05bca46. Found a consumer-bundle lifecycle defect: an unresolved host loader
  blocked both CJS require and ESM import beyond cancellation and the deadline.
- Pending loaders now use the existing abort subscription and release the wait on
  caller cancellation, shell cleanup or deadline. Listeners retire on settlement;
  late results never evaluate in the cancelled guest. Tests cover all three paths
  for CJS/ESM, retained-file cleanup, late rejection and a fresh next invocation.
- Verification passes 316 units, 77 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Actual workerd includes
  both cancelled-loader entry modes alongside all prior document/compiler/CSS/CSV
  probes: 25,063,568 JS bytes, 7,426,042 compressed bytes, five WASM modules.
  Main CI is still running or pending; no release/publication is claimed.

- Prepared-package edge tests exposed two module bridge defects: registered
  .json subpaths were parsed as raw JSON despite the CommonJS loader contract,
  and non-identifier named exports produced invalid ESM. Registered package
  source now always evaluates as CommonJS; virtual .json files still parse as
  JSON. ESM export names are quoted, preserving Unicode, punctuation, empty keys,
  newlines and NULs while maintaining require/import identity.
- Verification passes 318 units, 77 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Workerd verifies package
  JSON subpaths/string export names with all prior probes: 25,064,797 JS bytes,
  7,426,372 compressed bytes, five WASM modules. The previous loader-cancellation
  push raced another main update and was rejected; it remains local pending rebase.
- Real Pyodide 314.0.6, explicitly configured with its trusted Node worker endpoint,
  reads a guest-generated DOCX, writes Unicode JSON consumed by Node/PptxGenJS,
  then independently reads the generated PPTX. A Node/Python/Node pipeline preserves
  Unicode. Node execFileSync('python3') also preserves binary stdin, explicit env,
  cwd and Python writes in the same memory filesystem. This does not qualify a
  Cloudflare Pyodide deployment or the separate historical default Python shim.
- Additional BSON, CBOR 11.0.1 and MessagePack probes pass. CBOR-X 1.6.9 exposes
  constructability of Buffer.allocUnsafeSlow; the native library uses it with new.
  A focused native-comparison regression reproduces this in QuickJS and SafeJS.
  Published safe-bash remains 0.1.911, before the bundle API; no release claimed.

- Loader cancellation and prepared-package export fixes are now verified on remote
  main as e8e71bf967 and bb447dc875 after rebasing/pushing both atomic checkpoints.
- Moved the existing Buffer allocation implementation from a class static method
  to an ordinary function, preserving behavior while accepting constructor calls.
  alloc/allocUnsafe/allocUnsafeSlow now match native constructor behavior in both
  QuickJS and the explicit SafeJS adapter; bounds, fills and zero-size cases pass.
  Unsafe allocations remain zero-filled. Real CBOR-X cyclic records/BigInt now work.
- Verification passes 320 units, 77 integrations, 18 public boundary cases, scoped
  lint/typecheck and maintained workspace build. Workerd runs BSON 7.3.4, CBOR
  11.0.1, CBOR-X 1.6.9 and MessagePack/msgpackr 2.1.4, with native independent
  decoding of returned bytes. BSON 64-bit integers/Decimal128, CBOR maps/BigInt,
  and cyclic MessagePack/CBOR-X records retain their values. Native CBOR-X
  acceleration stays disabled in the guest. Combined optional payload: 25,289,017
  JS bytes, 7,497,976 compressed bytes, five WASM modules. No baseline additions.
- Larger structural probes pass at default limits for a 100-page pdf-lib document,
  PDF.js text extraction from 100 pages, a 1,000-paragraph/100-row DOCX and 10,000
  React list items. A 50-slide deck and 1,000-file ZIP hit the default operation
  ceiling; both pass with raised budgets. These checks verify structure/content,
  not visual layout or deployed-worker CPU quotas. No npm release is claimed.

- Buffer allocator constructors are verified on remote main as 4e89a7e2ce.
  The 50-slide PPTX and 1,000-file ZIP also pass with 10,000 operations,
  a 15-second deadline and the default 64 MiB guest heap (about 1.3s / 7.3s locally).
- Actual UUID 8.3.2 generation reproduced missing crypto.randomFillSync. Added
  bounded in-place filling for ArrayBuffers and views, preserving native offset/
  size element units, fractional coercion, argument error codes and zero fills.
  Tests cover byte/float/BigInt views, subviews, untouched surrounding bytes,
  70,000-byte requests and uncircumventable invocation budgets.
- Prepared Nano ID 3.3.18 secure pools, custom alphabets, maximum-size IDs and
  ordinary CJS/ESM imports pass, without Math.random fallback. UUID 8.3.2 and
  Nano ID 6.0.2 exploratory probes also pass. No libraries added to the baseline.
- Verification passes 323 units, 79 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Actual workerd passes
  secure Nano ID/UUID plus all prior document/compiler/serialization probes:
  25,297,937 JS bytes, 7,500,741 compressed bytes, five WASM modules.
  Main CI runs are being superseded by concurrent pushes. Standalone PR 365
  remains open/mergeable with green checks; no npm publication is claimed.

- Synchronous random fills are verified on remote main as 6b2d7e0c08.
  The actual nanoid/async entry then reproduced missing callback-based randomFill.
- Added randomFill using the same range validation and bounded entropy bridge.
  Nonempty calls defer callbacks; zero-length calls invoke them synchronously,
  matching Node. Tests cover overloads, invalid callbacks/ranges, promisification,
  host entropy failures/recovery, callback throws/rejections and fatal budgets.
  Filled bytes survive immediate ArrayBuffer transfer before callback delivery.
- Verification passes 329 units, 80 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Actual workerd passes
  Nano ID async concurrent IDs/custom alphabets and 70,000-byte randomness plus
  all prior probes: 25,300,844 JS bytes, 7,501,119 compressed bytes, five WASM modules.
  Main CI remains pending/superseded; no release or publication is claimed.

- Next verification: exercise repeated concurrent invocations of the selected
  standalone artifact, mixing document/ZIP/React success with guest failures,
  cancelled consumer loaders and deadlines. Check each result independently,
  count retained file handles, and sample host memory after garbage collection.
  This is an ad-hoc endurance audit, not a new maintained unit-test route or a
  deployed-worker CPU/memory guarantee.
- PNGJS 7.0.0's prepared browser build resolves its native-zlib limitation without
  changing the runtime. The consumer can register that source as normal `pngjs`.
  Verified 48 combinations of 8/16-bit depth, grayscale/RGB/alpha color modes,
  and all row filters; palette/interlaced inputs, seven-byte streaming reads and
  corrupted/truncated input rejection. Native PNGJS and Sharp independently
  decode matching pixels (each decoder compared to its native reference, since
  their 16-to-8-bit rounding differs). Actual workerd also verifies PNG streams
  and CRC failures; native Sharp checks returned pixels. Combined optional
  payload: 25,506,301 JS bytes, 7,563,489 compressed bytes, five WASM modules.
  Native PNGJS still fails on native zlib internals; Sharp is not running in guest.

- Async random fills and PNG browser workflow documentation are verified on remote
  main as dbab8c265a and 62690c011e. Endurance smoke testing found that CPU-bound
  expiry emitted only QuickJS's 'interrupted' error. Canonical invocation failure
  checks now preserve the exceeded deadline/resource reason after guest failure
  and bounded exit handlers. Three mocked-clock regressions cover entry code,
  timer callbacks and exit handlers and verify retained-file cleanup.
- Verification passes 332 units, 80 integrations, 18 public boundary cases,
  scoped lint/typecheck and maintained workspace build. Actual workerd verifies
  CPU expiry plus all previous probes: 25,506,712 JS bytes, 7,563,711 compressed
  bytes, five WASM modules. The 16,384-invocation concurrent endurance audit is
  running separately against this implementation; its final result is pending.

- CPU deadline diagnostics are verified on remote main as d96039ca0a.
- Additional prepared PDFMake 0.3.16 browser and Node entries generate table/SVG
  documents. The Node entry writes directly to virtual paths when PDFKit's
  browser-compatible font assets are prepared and Helvetica is registered.
  PDF.js reads the resulting two-page text; native pdf-lib checks pages/title.
- Jimp 2.3.0's browser build transforms images through getBuffer/fromBuffer and
  explicit virtual file reads/writes. Native Sharp verifies PNG pixels exactly
  and JPEG pixels within three channel values. The Node build still needs the
  timers module and an unsupported zlib compression strategy; these are genuine
  remaining gaps. No additional libraries enter the baseline package.
- Actual workerd passes those PDFMake/Jimp workflows plus previous probes:
  26,977,166 JS bytes, 8,056,947 compressed bytes, five WASM modules, without
  nodejs_compat. This aggregate intentionally includes many optional packages.
- Minimal command-only worker builds verify selection/tree-shaking against the
  extracted standalone artifact. Total compressed JS + WASM: core 797,469 bytes;
  pdf-lib 993,173; pdf-lib + docx 1,083,206; complete baseline with one Font Awesome
  catalog 2,302,352; baseline with every icon catalog 13,254,659. All five profiles
  execute in local workerd. Unselected payloads disappear from emitted modules;
  this is not a deployment-size or CPU-limit certification for the full app.
- Generated two-page PDF/DOCX and three-slide PPTX fixtures through the embedded
  runtime, rendered Office files using native LibreOffice, then inspected all
  page images with Poppler. Tables, headers/footers, PNG icons, editable charts
  and Unicode render correctly. LibreOffice initially lacked the system font
  configuration; explicitly supplying it restored Japanese glyphs. PptxGenJS's
  default chart labels round decimals; setting dataLabelFormatCode to 0.0 renders
  12.5 correctly. Both are renderer/caller configuration, not byte corruption.
- 256 concurrent HTTP requests to one workerd instance pass document/PDF/icon
  workflows with fresh guest/module state and independent artifact checks;
  all 1,024 retained file handles release. A persistent shell also passes 1,024
  Unicode pipelines with nested Node dispatch and ZIP verification, releasing
  all 2,048 file handles. Longer direct/shell endurance checks remain in flight.

- Both endurance audits completed without correctness failures: 16,384 direct
  invocations over 2,062 seconds (2,048 each of PDF, DOCX, PPTX, React, ZIP,
  guest failure, deadline and cancellation) and 8,192 persistent-shell pipelines
  over 908 seconds. All 28,655 direct and 16,384 shell retained handles released.
  Post-GC host memory samples fluctuate rather than growing per invocation;
  this is an observed run, not a proof of a general RSS bound.
- Resource-edge probes reject a 64 MiB JSZip expansion at the guest heap limit,
  native decompression at its output budget and malformed PDF input in both
  parsers. Each releases retained handles and a following invocation succeeds.
  CPU-bound regex/JSON/string/BigInt probes terminate at engine/deadline limits.
- PDF form verification is on remote main as f380ee5ab6: edit text, checkbox and
  dropdown values, preserve a binary attachment with a Japanese filename, then
  flatten. Native pdf-lib reads field values; guest PDF.js independently extracts
  flattened text and exact attachment bytes through its current Map/content API.
- Exposed existing bounded timer functions through timers/node:timers, including
  ESM named imports and process.getBuiltinModule. Failing-first tests verify
  shared identity, cancellation, nested asynchronous file writes and callback
  rejections. Numeric timer handles and existing scheduling behavior are unchanged.
  Full Jimp Node entry is still unqualified: PNG output requires an unsupported
  zlib strategy, and the JPEG file-read workflow reaches a missing tty import.
  Its prepared browser build remains the verified explicit-byte workflow.
- Timer verification passes 334 unit cases, 81 integrations, 14 public export
  boundary cases, scoped lint/typechecking and the maintained workspace build.
  Actual local workerd verifies timer imports alongside the selected standalone
  document bundle, virtual filesystem/shell and TypeScript compiler workflow.
  Neither an npm publication nor deployed-worker activation is claimed.

- Timer support is verified on remote main as 8693565b67; endurance results are
  recorded in e6fafee43d. The standalone package PR remains green and ready for
  review. Runtime CI is still building/queued, so no CI success is claimed.
- Rendered the editable and flattened PDF forms and inspected both images:
  text, checkbox and selected dropdown appearance agree. Poppler reports three
  cross-reference warnings for both guest and native pdf-lib output; qpdf reports
  no syntax or stream-encoding errors in either. This is not a guest-only defect.
- Optional mathjs 15.3.0 numeric probes match native linear solves/inverses for
  three deterministic matrices at each size 4, 8, 16, 32, 64 and 96, along with
  60-digit square roots and exact fractions. Three 128x128 cases hit the default
  five-second deadline, then all pass with a 15-second limit and the unchanged
  64 MiB heap (about seven seconds each). No baseline dependency changes.
