# Python package environments

Consumers select libraries through the optional `pythonCommands` plugin.
Registering it loads no interpreter and downloads no packages. Imports do not
install missing libraries. Use `packages` for explicit requirements,
`requirements` for files in the caller filesystem, or the optional
`packageProfile: 'documents'` for the pinned set below.

The installer targets **Pyodide 314.0.6**, **CPython 3.14.2**, wasm32 ABI
**2026_0**. Pure-Python wheels use micropip and their declared dependencies.
Compiled libraries require matching Wasm wheels; desktop extension wheels do
not run in this interpreter. Source builds are available through the explicitly
configured source environment described below.

## SDK and CLI

Configure a `Shell` directly. Supply the native `FuseFileSystem` and runtime
executor owned by your application:

```ts
import { Shell } from '@poe-platform/safe-bash/shell';
import { pythonCommands } from '@poe-platform/safe-bash/commands/python';
import { createFetchTransport, createOriginAuthorizer } from '@poe-platform/safe-bash/commands/network';

const shell = new Shell({ fs, cwd: '/work' }).use(pythonCommands({
  createExecutor,
  packages: ['pypdf==6.18.1', 'openpyxl==3.1.5'],
  provisioning: {
    cacheDirectory: '/python-cache',
    authorize: createOriginAuthorizer([
      'https://cdn.jsdelivr.net', 'https://pypi.org',
      'https://files.pythonhosted.org',
    ]),
    transport: createFetchTransport(),
  },
}));
try {
  const result = await shell.exec('python report.py');
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

`/work`, the script and any output directories belong to the supplied filesystem.
The `runBash` helper and `poe-code bash` CLI currently have no Python runtime or
package configuration; older `--python-*` examples do not describe their current API.

For Node workers, use `createWorker` instead of `createExecutor`, calling
`createNodePythonWorker({ trustedPython: true, runtimeModuleURL, indexURL? })`
from `/commands/python/node`. Provisioning on Node 22.23.2 requires
`--experimental-wasm-stack-switching`; without it, installer callbacks using
`pyodide.ffi.run_sync` fail. Runtime assets are explicit host inputs, separate
from installer authorization. Offline use requires the module, Wasm and stdlib
assets as well as packages.

For a same-isolate JSPI host, follow the [static runtime recipe](../src/contracts/python-jspi.md).
Compiled dependencies need their Wasm modules supplied to `createPythonJspiAssets`
in advance. Each entry accepts `{ module, bytes }` or `{ module, sha256 }`, where
`sha256` is the lowercase digest of the original Wasm file. A package bundle can
publish the compiled-module import and digest without another copy of its bytes.
The worker still needs the wheel or installed library files for Python imports.
A compatible wheel alone does not establish that a library's native
loading, FFI or filesystem operations work on every executor.

Node hosts can also run `createPythonJspiExecutor` in a worker thread. Node
24.14.0 with `--experimental-wasm-jspi` has been checked with bundled document
libraries and ordinary `asyncio.run`, `gather` and `sleep`. Supply the same runtime
binding hooks; the synchronous `createNodePythonWorker` executor does not gain
this behavior from the flag alone.

For a worker with a bundled interpreter, import `pythonExecutorCommands` from
`/commands/python/executor` to omit the default command runtime and its document
engines. Its options are the same explicit executor options shown above.
The consumer can publish its selected dependencies in a separate npm package.
Resolve and lock the full dependency graph at build time, including wheel hashes
and the interpreter's Python/Wasm ABI. Use a standard wheel installer to lay out
`site-packages`, package data and generated console scripts; preserve file modes
in the resulting tar archives. Include each native library's compiled Wasm module
and digest as described above.

In the host's `loadRuntime`, extract those installed archives with
`runtime.unpackArchive(bytes, 'gztar', { extractDir: '/' })`, then return the
runtime. Safe Bash initializes site directories and processes `.pth` files once
after relocating the runtime, unless Python starts with `-S`. Libraries use ordinary imports;
no `packages`, `provisioning` or shared package environment is needed for this
static installation. To expose console commands, place the installer's generated
scripts in the caller filesystem on `PATH`, preserving their executable modes.

Pyodide's `loadPackage` can also preload bundled wheels, but does not provide
all standard wheel installation behavior: generated console scripts and
`.data/purelib`/`.data/platlib` layouts need the build-time installer. Qualify the
packed npm artifact with the actual worker, including metadata, package resources
and native operations. Measure the full worker size and both JavaScript and Wasm
memory; the npm archive size or Wasm heap alone does not establish deployment fit.

`provisioning` accepts these controls. The full types are exported from
`/commands/python`.

| Option | Meaning |
| --- | --- |
| `requirements`, `requirementFiles` | Additional requirements and caller filesystem files. |
| `profile` | Optional `'documents'`; command `packageProfile` takes precedence. |
| `constraints`, `constraintFiles` | Restrict dependency versions without installing unused packages. |
| `indexUrl`, `extraIndexUrls`, `noIndex` | Select or disable index lookup. Direct wheels remain usable with `noIndex`. |
| `noDeps`, `pre`, `upgrade`, `forceReinstall` | Control dependency resolution, prereleases and replacement. |
| `offline` | Refuse missing remote artifacts. Defaults to false. |
| `noCache` | Bypass download-cache reads/writes; retain installed environment state. |
| `transport`, `authorize` | Explicit download transport and authorization, including redirects. |
| `cache` | Host-owned async `get(key)` / `set(key, bytes)` artifact store. |
| `cacheDirectory` | Caller filesystem cache directory; mutually exclusive with `cache`. |
| `manifestStore`, `scope` | Conditional environment store and its identity; supply both together. |
| `maxDownloadBytes` | Per-artifact byte ceiling. |
| `maxMetadataBytes`, `maxManifestBytes`, `maxRequirementBytes` | Metadata, environment and cumulative requirements-file byte ceilings. |
| `maxCacheBytes` | Select and bound the built-in memory cache. External caches own their retention. |
| `onProgress` | `download`, `cached` and `installed` events for the host. |

Byte ceilings are disabled when omitted; explicitly supplied values must be
positive safe integers. They are not total interpreter-memory quotas.

Requirements files support nested `-r`, constraints, editable entries, line
continuations, comments, environment expansion and index options. Includes
resolve relative to their containing file; local project paths use the invocation
working directory. Recursive includes and requirements from stdin are unsupported.
See the [Python package reference](../../safe-bash-command-python/README.md)
for exact source, index and requirements-file semantics.

## Scope, cache identity, conflicts and integrity

Both Python aliases share the plugin's package environment. Each invocation gets
a fresh interpreter; imports, metadata and package data are restored from the
saved installation, while module mutations and Python globals are discarded.
Without an explicit manifest store, the environment belongs to the plugin.

Default downloads use caller storage beneath
`.python-packages/cache/<runtime-key>` in the invocation directory. A configured
`cacheDirectory` selects persistent runtime-scoped storage. Extraction uses
invocation-owned caller storage and requires the native filesystem operations
described in the [package reference](../../safe-bash-command-python/README.md).
Retain the caller filesystem alongside its manifests and installed artifacts.

Explicit caches store artifacts and URL metadata, not another consumer's
package selection. Share a cache only when its responses are appropriate for all
consumers. A shared cache does not make an unselected library importable.
`packages` declares installation requirements; it is not a package-name security
allowlist. Installer authority comes from the configured transport and authorizer.

### Ephemeral-shell host

To reuse an installation across fresh shells, create a package environment once:

```ts
import {
  createPythonPackageEnvironment,
  createPythonPackageManifestStore,
} from '@poe-platform/safe-bash/commands/python';

const manifestStore = createPythonPackageManifestStore();
const environment = createPythonPackageEnvironment({
  manifestStore, scope: 'consumer-a', cache, transport, authorize,
});
// Each shell borrows the same environment:
shell.use(pythonCommands({ createExecutor, environment, packages: ['pypdf==6.18.1'] }));
// After all borrowing shells have finished:
await shell.dispose();
await environment.dispose();
manifestStore.dispose();
```

Do not combine `environment` with `provisioning`. Shell disposal retires its own
sessions; the host disposes a borrowed environment. Borrowed caches and manifest
stores also remain host-owned. Different scopes keep separate installed-package
selections even when they share an artifact cache.

For offline restoration, retain artifacts and the scoped manifest, then create
an environment with the same store/scope and `offline: true`. A manifest alone
contains no wheel bytes. Evicted or missing artifacts cause an explicit failure.
Local wheels are copied into durable caller storage, so the original input wheel
can be removed after installation. Durable installed bytes survive `noCache`.

### Conditional manifest contract

`PythonPackageManifestStore.get(key, { signal })` returns either `undefined` or
`{ revision, bytes }`. `compareAndSet(key, expectedRevision, bytes, { signal })`
must atomically replace that revision (or atomically create when it is absent)
and return a boolean. It must never simulate this with a separate read and
unconditional write. Revisions are opaque nonempty strings, must change for each
successful publication, and must not be reused after delete/recreate. The provider
receives a runtime/ABI-prefixed key derived from the configured scope, not a
filesystem path. Implement it with the store's actual version/ETag precondition.
This describes the store interface; package extraction still requires caller filesystem storage.

The manifest stores a versioned JSON snapshot of exact requirements, native
package metadata and original direct-link provenance. Legacy arrays and version
1/2 snapshots remain readable; absent historical provenance is preserved.
Host storage quotas belong to their owner. The built-in manifest store has
optional `maxBytes` (total payload bytes), `maxEntries`, and `maxScopeLength`
(UTF-16 code units) budgets. Each defaults to `Infinity` and accepts a positive
safe integer or `Infinity`. It rejects overflowing commits without evicting
another environment and copies supplied/returned bytes. Revisions are opaque
strings with no fixed numeric ceiling. `dispose()` closes it permanently.

A stale commit raises `PythonPackageConflictError` with
`code: 'EPACKAGECONFLICT'` and `retryable: true`. Retry the complete invocation
from a fresh manifest snapshot. Python commands expose the private typed cause
through `onDiagnostic` while keeping guest-facing errors sanitized. Conditional
publication does not roll back a commit that already completed before cancellation.
Providers must honor the supplied signal before publication and cooperate with
cleanup; environment disposal awaits admitted work rather than claiming to
preempt arbitrary host callbacks.

Scopes must correspond to trusted host tenant/environment identity. Share only
artifact caches whose contents and URL metadata are trusted across all consumers;
use separate caches for private or credential-dependent transport responses.
Canonical `file:`/`emfs:` wheels are always read from the current invocation's
filesystem, never satisfied from another filesystem's URL metadata.

Downloads and cached artifacts are checked against supplied digests before use.
Runtime-index artifacts use the pinned lockfile hashes. Direct sources without
an expected digest remain trusted inputs on first use. Direct URLs retain
pip-compatible provenance; index installations do not acquire direct-link metadata.
Cache metadata is host-trusted, so hashes do not authenticate maliciously replaced
metadata. Partial downloads are not published as completed artifacts.

Failed resolution preserves the previous installed environment. Explicit pins,
`--upgrade`, `--force-reinstall` and uninstall can change it. Micropip resolution
is not pip's backtracking resolver; compatible pins may be needed. Consumer
`packages` are requested on every invocation, so a configured requirement can be
reinstalled after a guest uninstalls it.

## Managed Cloudflare Python

This protocol applies to the explicitly supplied Pyodide worker and JSPI
executors. Cloudflare-managed Python has its own
[package deployment flow](https://developers.cloudflare.com/workers/languages/python/packages/).
A package name or a successful custom-workerd probe does not qualify managed
Python deployment.

## Shell installer compatibility

`python -m pip` is a facade over the package environment, not desktop pip.
It supports `install` and `uninstall`; `list`, `show`, `freeze` and `check` are
not implemented. Ordinary Python `importlib.metadata` can inspect installed
versions and package metadata.

Install options include `-r`, `-c`, `-e`, `--pre`, `--no-deps`, `--upgrade`,
`--force-reinstall`, `--no-cache-dir`, `--index-url`, `--extra-index-url`,
`--no-index`, help and `--`. Uninstall accepts `-y`/`--yes`. Unsupported flags
fail explicitly. `noIndex` disables index lookup; `offline` additionally refuses
uncached remote artifacts, including direct URLs.

Local PEP 517 projects, legacy `setup.py` projects and source archives require
an asynchronous executor and an explicit source environment:

```ts
import { createPythonSourcePackageEnvironment } from '@poe-platform/safe-bash/commands/python';
import { extractPythonSourceArchive } from '@poe-platform/safe-bash/commands/python/source-archive';

const environment = createPythonSourcePackageEnvironment(
  { cache, transport, authorize },
  {
    directory: '/package-builds',
    extractArchive: extractPythonSourceArchive,
    python: { createExecutor },
  },
);
shell.use(pythonCommands({ createExecutor, environment }));
// Inside the configured shell: python -m pip install /sources/library.tar.gz
```

The build directory must already exist in caller-owned storage. Build dependencies
use an isolated environment; successful wheels are retained before staging is
removed. This supports pure-Python source builds, not arbitrary desktop C/C++
compilation. The source environment also supports editable local projects.

## Document profile

This profile is opt-in and pins every verified dependency. It does not install
the legacy `fpdf` distribution, PyMuPDF, ReportLab, optional cryptography extras,
or a font file.

| Distribution | Version | Build |
| --- | --- | --- |
| python-docx | 1.2.0 | Pure Python |
| lxml | 6.0.2 | Matching Pyodide native wheel |
| openpyxl | 3.1.5 | Pure Python |
| XlsxWriter | 3.2.9 | Pure Python |
| pypdf | 6.18.1 | Pure Python |
| fpdf2 | 2.8.8 | Pure Python |
| Pillow | 12.2.0 | Matching Pyodide native wheel |
| fonttools | 4.65.0 | Pure Python |
| defusedxml | 0.7.1 | Pure Python |
| et-xmlfile | 2.0.0 | Pure Python |
| typing-extensions | 4.16.0 | Pure Python |

The [verified matrix](pyodide.md#pinned-installation-inputs) records original
package/runtime qualification. Document library support does not imply Word
layout, XLSX formula recalculation or arbitrary document conversion.

## Installation authority and runtime isolation

Package transport authorization does not constrain all Python JavaScript interop.
A stock Node Pyodide worker requires trusted code, including installed packages.
No host Python or OS process fallback is enabled by selecting a library.

With an explicitly configured shell capability on an asynchronous executor,
`subprocess.run` and `subprocess.check_output` dispatch registered safe-bash
commands. `subprocess.Popen` is unsupported. Libraries that use `Popen`, such as
pdf2image and pytesseract, therefore need more than an installed host binary.
See [host services](python-host-services.md) for this separate opt-in.

User scripts, local modules, requirements, package extraction and documents use
the caller filesystem. Runtime bootstrap assets remain separately owned.
ZIP-based readers such as `python-docx`, `python-pptx` and `openpyxl` need seekable
files when given a path. Raw S3 object reads are forward-only; stage existing
objects in memory or a real filesystem before opening them. The separate
`createS3NamespaceFileSystem` provider supports seekable files in its own stored
manifest.

For Node workloads using `tempfile.TemporaryDirectory`, mount temporary storage
in memory and point `TMPDIR` at it. Recursive cleanup works on memory FUSE;
`shutil.rmtree` currently cannot clean a real-filesystem tree through the Python
adapter.

Qualify actual library operations, resources, temporary-file cleanup and offline
reuse on the chosen executor; an import-only pass is insufficient.
