# Bundled Node document libraries

## User requirement and scope

Start: 2026-12-09 22:02 UTC. Work for at least twelve hours on implementation,
tests, edge cases, and verification; earliest duration completion is
2026-12-10 10:02 UTC. Elapsed time alone does not establish completion.

Extend our own embedded Node implementation. No Edge.js dependency, Linux
runtime, kernel FUSE mount, or user package-installation step. Bundle the fixed
library baseline and expose ordinary require/import interfaces immediately.
User clarified bundling after the initial npm investigation; a general npm
installer is explicitly out of scope.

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

## Delivery

Use failing behavior tests first. Commit each verified atomic improvement,
push to main, and monitor CI. Record local commits, remote verification, and
release status separately. No release requested. Do not claim all-library
support from import-only smoke tests or substitute APIs.
