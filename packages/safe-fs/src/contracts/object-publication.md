# Immutable object publication

`createObjectPublicationFuseFileSystem(store, options)` is exported by
`@poe-platform/safe-fs` and its portable `/core` entry. The store is one native
`ObjectPublicationStore`: it owns the FUSE namespace, retained inode lifetime and
immutable object generations. Construction transfers ownership of that backend;
callers must use the completed provider and must not expose the backing store.

## Host primitives

- `acquireVersion(ino, fh, { signal })` atomically pins an immutable generation
  using the store's own acquired inode and file handle. Its `stat` and required
  `stat.revision` describe those bytes. `read(offset, count, { signal })` uses a
  bigint offset and returns an owned byte range; `close()` retires the lease.
- `publishVersion(ino, fh, expected, source, { previousToken, size, mode, signal })`
  consumes the complete source and atomically compares and replaces that inode's
  generation. A stale revision rejects with `EAGAIN`. Acknowledgement returns a
  new immutable lease with a new revision and the same inode identity. A failed
  publication leaves the prior generation unchanged. An admitted commit must be
  acknowledged even if cancellation arrives afterward.
- Optional `createStaging(ino, fh, { chunkBytes, maxFileBytes, signal })` allocates
  a fresh private page store for one handle. It enables bounded spill writes
  without granting separate namespace authority.

Namespace lookup, getattr and version leases expose the same revision receipt
for a retained generation. Content mutations advance that receipt; rename, link
and unlink preserve it. Leases and handles retain the inode after unlink,
replacement and final forget. Former pathnames never select a different object.
A content hash without an ABA-safe generation is insufficient for comparison.
These operations require atomic backend support; GET/check/PUT is insufficient.

An optional `publicationToken` is a nonempty string of at most 4096 characters.
Publication forwards the prior lease's token as `previousToken`. The backend
validates it within its own authority; it is neither an inode nor permission.

Apply mount, scoped, readonly and quota policies outside the completed provider.
The provider accepts only its own handles, and regular-file private writes do not
require in-place backend write or append methods. The quota view reserves private
growth and retained generations across writers and namespace mutations until
publication or retirement, including unlinked files and pinned old readers.

## Private spill storage

`ObjectPublicationStaging` exposes these asynchronous backend operations:

| Method | Required semantics |
| --- | --- |
| `readPage(index, { signal })` | Return `undefined` for an absent page, otherwise an exclusively owned `Uint8Array` of exactly `chunkBytes`. Caller mutation must not alter stored pages or another read result. |
| `writePage(index, bytes, { signal })` | Atomically replace one complete page; rejection leaves it unchanged. Consume/copy the borrowed bytes before resolving; do not mutate them or retain a mutable alias. |
| `truncate(size, { signal })` | Atomically delete pages whose start is at or beyond `size` and zero the removed tail of a retained partial page. Rejection leaves staging unchanged; committed work must be acknowledged after cancellation. Growth must not restore removed bytes. |
| `close()` | Idempotently discard all private pages and release resources, awaiting admitted work and cleanup even after cancellation. |

Page indexes and logical sizes are bigint. Indexes are zero-based, not byte offsets. The final page may be padded past
`maxFileBytes`; only the descriptor's logical size is published. All operations
must enforce the same tenant/authorization scope as acquisition. Separate calls
to `createStaging`, even for the same inode, must never share mutable pages. Its
creation signal applies to acquisition only; successful handles use each later
operation's signal. Pre-aborted operations must reject before mutation. Backend
errors and cancellation identities propagate unchanged.

Use externally backed pages with bounded transfers, not a full-file buffer or a
Worker-resident map. The backend owns page metadata, storage quotas, provider
request limits, operation deadlines and crash/orphan reclamation. The adapter keeps no in-memory index of
spilled pages and requires neither host disk nor workspace copies. An R2/object
store or another explicitly provided backend can implement this primitive;
neither a Cloudflare binding nor provider credentials are discovered implicitly.
This is an integration contract, not a bundled R2/S3 staging implementation.

With staging supplied, each write is processed one page at a time, even if the
call exceeds the memory budget. Active page buffers share `maxStagedBytes` and
`maxStagedPages` across descriptors; pressure waits with cancellation rather than
retaining all dirty pages. At least one page must fit. Reads of spilled pages
participate in the same admission. Caller-owned buffers, bounded publication and
immutable-range buffers, and backend transport/cache allocations remain separate
and require their own limits.

Sequential page-aligned output spills each page once and reads it once for one
streaming publication at close; it never repeatedly uploads the growing file.
Partial-page writes use bounded read/modify/write of that page, so small writes
can amplify I/O by the fixed page size, not by the growing file size. Explicit
`flush`, `fsync` or synchronized-open modes still publish complete generations and can be
expensive when requested after every small write. There is no automatic sync to
evade the staging limit.

## Observable semantics

`fileInfo(ino, fh).publication === "conditional"` identifies this immutable
publication profile. The acquired handle also reports seekability, whole-file
collection and private append-position support. Access checks, serialization and
per-operation cancellation apply. An acquisition signal stops governing the
handle after open succeeds.

Readers pin immutable bytes. Writes remain private until `flush` or normal
`release`; existing readers retain their versions after publication. Creation
acquires an empty canonical inode; truncating opens publish an empty generation
before returning. Append uses the handle's private end. Truncation followed by
growth zero-fills removed data. The FUSE API uses explicit offsets; callers own
cursor state. Flush adopts the new lease and retires dirty pages and staging.
Later writes allocate fresh staging. Rename, unlink and replacement preserve
both retained readers and writers; publication targets their retained inode.

Publication errors poison the writer and are preserved by later operations and
normal release without retry. A postcommit lease-retirement error cannot undo the
publication: the new lease is retained and the cleanup error remains primary.
Release drains leases and budgets even on failure. `fsync` additionally requires
and invokes backend durability support; it rejects `ENOTSUP` when unavailable.

`release(ino, fh, { discard: true })` discards only unpublished changes. Provider
destruction discards outstanding private writes and retires the owned backend.
A failed whole-file write or cancelled output uses discarded release. Normal
explicit release publishes accepted writes. Spill operations acknowledge any
completed prefix before cancellation; unsuccessful page mutations leave their
prior pages unchanged. Nonmutating admission failures preserve earlier writes.

Python `file.flush()` drains its userspace buffer into the native handle.
`os.fsync()` publishes and requests backend synchronization. With `createStaging`,
large binary writes need no manual flush to free working pages. Repeated complete
object publication is not a substitute for a spill backend.

Handle metadata reports private logical size and mtime while preserving current
namespace permissions and link count. It does not invent allocation metadata or
a published revision for dirty private content. Namespace stats describe the
published generation.

## Configuration

All supplied limits are positive safe integers; omitted quotas are unlimited, shared by handles from one adapter:

| Option | Default | Meaning |
| --- | --- | --- |
| `chunkBytes` | 65,536 | Range/publication chunk and dirty-page size |
| `maxStagedBytes` | Unlimited | Aggregate dirty-page payload without spill; active page workspace with spill |
| `maxStagedPages` | Unlimited | Aggregate dirty-page metadata without spill; active page count with spill |
| `maxFileBytes` | Unlimited | Maximum logical acquired/generated file size |
| `maxOpenFiles` | Unlimited | Handles, including acquisitions/retirements in progress |

No environment variables are read. Without `createStaging`, exhaustion still
rejects `ENOSPC`; adding descriptors alone does not make large writes fit an
in-memory staging budget. Configure an actual spill backend rather than raising
that budget to the full file limit. With spill, a budget smaller than one page
rejects `ENOSPC`, and backend storage errors still propagate. File-size exhaustion
rejects `EFBIG`; descriptor admission rejects `EMFILE`. Host caches and upload
transports need their own bounds.

## Python and unsupported operations

Supply the resulting filesystem to `PythonFileSystem` or a Shell using the Python
command plugin. Native descriptor I/O, pathlib, local scripts and imports work
without replacing Python builtins or creating a workspace mirror.
Without `publishVersion`, creation and writable opens reject `ENOTSUP`; existing
read opens still work. Readonly policy rejects `EROFS`
before acquisition. Invalid receipts/short immutable reads reject `EIO`.

Directory operations remain those of the canonical namespace. Python unlink
requires a final-entry removal primitive that atomically refuses directories;
generic `rm` is not presumed to have that guarantee. Supply `unlink` when the
backend can enforce it, rather than using a race-prone stat/remove approximation.
Atomic temporary-directory cleanup additionally requires native `removeTree`
and truthful `treeRemoval` metadata. Method presence alone does not grant that
authority.

## Shared qualification

Import `createObjectFilePublicationConformanceCases` from
`@poe-platform/safe-fs/testing/object-publication`. Supply `createFixture()` returning
`{ store, options?, dispose }` with an isolated native namespace and authoritative
store. The optional options configure the native provider used by each case.
Run every returned `{ name, run }`. Cases cover pinned bytes, conditional updates,
exclusive-create races, pre-cancelled publication and descriptor flush. Missing
publication fails qualification rather than counting as a skipped success.

Set `requireStaging: true` to additionally require `createStaging` and run the
private-page ownership/isolation, truncation, cancellation and over-budget
descriptor-write cases. Missing spill support then fails qualification; it is
not counted as a supported large-write path. These backend cases and the
maintained Python bridge write test are not interpreter qualification. Actual
ordinary Python execution remains a separate executor/provider acceptance gate
(including Cloudflare deployment and local Miniflare); enabling staging alone
does not establish it.

The maintained standalone Pyodide acceptance is
`packages/safe-bash/tests/integration/pyodide-runtime/public-object-publication.test.mjs`.
It exercises installed packages on immediate/delayed immutable versions using
Memory's authoritative conditional-write primitive, including a 16 MiB binary and
bounded flushed output. This qualifies that integration model, not an untested
Poe, S3, WebDAV or Cloudflare deployment.

The source-level native staging regression is
`packages/safe-fs/tests/integration/object-staging-native.test.mjs`. It bundles
the existing Node `createNodePythonWorker` executor and the candidate SafeFS
source with one canonical core identity. Install the pinned `pyodide@314.0.6`
runtime separately, then run from the repository root:

```sh
SAFE_FS_PYODIDE_ROOT=/absolute/path/to/node_modules/pyodide \
TMPDIR="$PWD/out/native-staging" \
node --test packages/safe-fs/tests/integration/object-staging-native.test.mjs
```

Create the output directory first. The checkout needs its `esbuild` and
`@noble/hashes` build dependencies; no Python executor source edits or workspace
mirror are involved. This is an opt-in integration test, not a unit-suite task.
It runs actual Python `open`/binary `write`/context-manager close, followed by
native chunked readback and SHA-256, for 9 MiB and 100 MiB on immediate and delayed
callbacks. It does not call `flush` or `fsync`, or replace Python builtins.
`maxFileBytes` equals the tested size; staging remains one 64 KiB page.
The independent Shell `maxOutputBytes` limit is explicitly set to the tested
size plus 64 KiB, and `maxWallClockMs`/`maxCpuMs` to 75 seconds for the delayed
100 MiB integration, rather than disabling these limits. Setting
`SAFE_FS_STAGING_DISABLED=1` removes the fixture's optional primitive and makes
the same success assertions fail with native `ENOSPC`.

This fixture stores private pages and streamed immutable generations on local
disk, with a process-local namespace. It checks the output hash, exactly one
spill write/read/publication pass, unpublished intermediate pages, two
publications (empty creating open and final close), and resource retirement.
It is neither an authoritative consumer adapter nor a permission/concurrency
qualification for that consumer. It measures adapter page admission and I/O
counters, not process RSS, interpreter memory, host cache bounds or a 128 MiB
Worker memory envelope. Node's trusted interpreter is not host isolation and
does not qualify the Cloudflare executor, local workerd integration or deployed
Cloudflare acceptance. Those still require the qualified executor and the
actual consumer's `createStaging` implementation plus its authoritative
publication adapter; existing stores without that primitive remain limited.

The separate native workerd staging regression is
`packages/safe-fs/tests/integration/object-staging-workerd.test.mjs`. It runs the
same 9 MiB/100 MiB immediate/delayed native workload through the static JSPI
executor in local Miniflare, with real R2 private pages and streamed R2 immutable
versions. Its namespace and compare-and-swap are process-local fixtures, not a
production authoritative store. It checks native readback hashes, linear
spill/read/publication byte counts, intermediate visibility and R2 cleanup.

This cross-layer test requires a checkout containing the qualified JSPI/native
syscall source layout, a specified immutable executor commit, the pinned Pyodide
assets, Miniflare `5.20260917.0-alpha` and workerd `1.20260917.1`. For example:

```sh
SAFE_FS_EXECUTOR_ROOT=/absolute/path/to/executor-checkout \
SAFE_FS_EXECUTOR_REVISION=<qualified-executor-commit> \
SAFE_FS_STAGING_REVISION=<candidate-staging-commit> \
SAFE_FS_PYODIDE_ROOT=/absolute/path/to/node_modules/pyodide \
SAFE_FS_WORKERD_ROOT=/absolute/path/to/installed-miniflare-project \
TMPDIR="$PWD/out/workerd-staging" \
node --test packages/safe-fs/tests/integration/object-staging-workerd.test.mjs
```

Create the output directory first and supply a workerd executable compatible
with the host, using `MINIFLARE_WORKERD_PATH` if necessary. The test reads
executor/SafeFS module contents from the frozen Git commit; only the
object-publication module is replaced by the selected candidate, preserving a
single canonical core identity. Package resolution metadata must match the
frozen revision. Omitting `SAFE_FS_STAGING_REVISION` uses the current checkout's
object-publication source instead. Diagnostics identify the executor commit,
candidate digest and selected staging commit. Assets are hash-checked and Wasm
modules are precompiled; no executor source is edited and no workspace data is
copied. `SAFE_FS_STAGING_DISABLED=1` provides the failing no-spill native control.
Set `SAFE_FS_EXPORT_WORKER_DIR` to a new directory under checkout `out/` to export
the exact tested modules and their hash manifest, only after all four cases pass.
The fixture requires an expiring bearer secret, empty POST requests, fixed sizes
and profiles, and rejects overlapping work in the same isolate. That guard is
not a global deployment concurrency limit. Owner-run deployment, bounded request
instructions and teardown are in
`docs/plans/issue763-cloudflare-staging-qualification.md`.

Passing this route qualifies the exercised local static-JSPI/R2 fixture only.
It is not an installed-package staging test, a managed Python Worker native
mount, a production host adapter or a deployed Cloudflare result. Initial Wasm
memory capacity in diagnostics is not peak interpreter/Worker memory. The
consumer still needs an owned `createStaging` implementation, authoritative
authorization/publication, bounded caches and provider request/memory quotas,
orphan reclamation, and deployment access. Run the public backend conformance
and shared-pressure/failure/cancellation matrix on that actual host as well as
the native workload; success on fresh fixture output does not replace those
requirements.

### Installed public-package staging mode

The same workerd test accepts `SAFE_FS_PUBLIC_CONSUMER_ROOT` plus
`SAFE_FS_PUBLIC_ADMISSION` instead of an executor checkout. The consumer must be
an independent npm installation under this checkout's `out/`, with matching
`@poe-platform/safe-bash`, `safe-fs` and `safe-js` versions. It resolves Shell
from the public package and Python/assets/generators from
`@poe-platform/safe-bash/commands/python`, with the canonical filesystem from
`@poe-platform/safe-fs/core`, using workerd/browser export conditions.

Public mode rejects all executor/staging source selection variables. It never
reads Git or overlays product source. Build-input admission rejects workspace
product files, nested/unmatched public package copies and unpinned public bytes;
only the test's own Worker/R2 fixture and pinned Pyodide assets may sit outside
the independent installation. Missing exports or metadata fail rather than
falling back to a checkout. The frozen mode and its metadata/asset checks remain
available separately.

The admission JSON has `schemaVersion: 1`, an exact `version`, `lockSha256`,
`origin` (`locally-packed-candidates` or `registry-release`), and a `packages`
object keyed by the three full public package names. Each entry supplies
`resolved` and SHA-512 SRI `integrity` matching its npm lock receipt, `tarball`
(path relative to the consumer), and `files` (every archive file's package-relative
path mapped to SHA-256, including `package.json`). Generate file hashes from
the reviewed archives, not the potentially modified installed files. Admission
checks archive bytes, installed bytes/metadata, the installation lock, exact
SafeFS dependency pairing, and absence of package/file symlinks. Preserve the
reviewed manifest: these are caller-supplied provenance pins and npm receipts,
not a claim of signed build attestation.

Candidate mode requires local archive receipts. Registry mode requires matching
HTTPS npm-registry receipts and reviewed copies of those same registry tarballs.
A locally packed candidate is never relabeled as a published release merely
because its version matches. Exported qualification manifests and diagnostics
record mode, origin, versions, integrity receipts, admission/lock hashes and
the installed module-input digest, rather than inventing a source commit.
The 9/100 MiB immediate/delayed R2 matrix and all limits remain unchanged. This
mode does not establish deployment or production-host acceptance.
