# Native asynchronous Python syscall adapter

`createPythonNativeSyscalls` is a lower-level host building block exported from
`@poe-code/safe-fs/core` (the standalone distribution uses
`@poe-platform/safe-fs/core`). It is **not a qualified Cloudflare executor**.
Its runtime argument is the pinned Pyodide 314.0.6 Emscripten module ABI.

`invoke(name, args)` implements asynchronous musl/WASI syscall dispatch. It must
be installed at a Wasm import suspension boundary, not returned as a Promise from
a synchronous Emscripten FS callback. Native open/read/write use the canonical
`dispatch` endpoint; no workspace data is copied into MEMFS. Bootstrap runtime
paths use the explicitly supplied original syscall implementation and are
read-only through this adapter. Unknown canonical descriptors never fall back
to bootstrap files. The original runtime and dispatch provider remain borrowed.

The adapter covers retained file open/read/write/close, positioned I/O, seek,
dup, sync, truncate, metadata, basic pathname creation/removal/rename/symlink,
access, cwd, binary stdin/stdout/stderr and nonblocking fcntl byte-range locks. It does
not implement every POSIX syscall. Unsupported native directory descriptors,
blocking locks, ownership changes and other unimplemented calls
fail with ENOTSUP or ENOSYS. This component alone does not disable unrelated
runtime host/network APIs or provide confinement.

The pinned `F_GETLK64`/`F_SETLK64` ABI uses commands 12/13 and signed 64-bit
ranges, including relative offsets, negative lengths, and zero length through
future EOF. Offsets outside the host transport's safe integer range refuse.
`F_SETLKW64` remains unsupported. Each interpreter must dispatch through its own
`PythonFileSystem`; sharing one service between interpreters would share their
POSIX lock owner. Closing any descriptor (including a duplicate) releases that
owner's locks on the inode. A provider conflict becomes guest EAGAIN, which
SQLite reports as SQLITE_BUSY. Missing provider locking stays ENOTSUP.

Ordinary rollback-journal SQLite create/read/write/commit/reopen works on
MemoryFS, including through scoped, mounted and device views. WAL/shared-memory
locking is not provided. This does not make remote or host-backed providers safe
for SQLite: they must supply the locking contract in their own concurrency domain.

The on-demand real JSPI acceptance test runs with Node from `.nvmrc`:
`SAFE_BASH_PYTHON_RUNTIME_ROOT=/path/to/pyodide@314.0.6 node --import tsx --test packages/safe-fs/tests/integration/python-sqlite-jspi.test.mjs`.
It covers independent executors, a conflicting writer, committed data and hot
rollback-journal recovery after cancellation, using the actual JSPI executor.

Transfers respect `maxTransferBytes`, await backpressure and copy outgoing
fragments before awaiting the host. Seekable reads fill guest buffers through
bounded host fragments without resuming the interpreter between fragments.
Actual short reads still return immediately, as do stdin and non-seekable reads.
Descriptors retain canonical identity across pathname changes; seek does not
reopen the path. Each invocation has independent stdio-close state and native
descriptor bookkeeping. Native errno uses the pinned guest ABI, not host errno
numbers; unknown host exceptions become EIO. A canceled invocation returns
terminal ECANCELED at the syscall boundary without undoing earlier effects.
EINTR is reserved for retryable interruptions; using it for persistent
cancellation makes libc/CPython retry an operation that can never succeed.

`metadata(pathOrFd, follow)` projects canonical metadata for Python consumers
that can represent absent optional fields. Native fixed-layout stat instead
uses the signed sentinel `-1` for unknown optional block counts and I/O block
sizes. It preserves reported zero and rejects invalid present values. Python
metadata projection still leaves these observations absent. Native stat returns
EOVERFLOW when required identity, ownership, size or time fields cannot be
faithfully encoded; it does not invent those fields.

Only one native request or metadata projection may be admitted at a time.
`close()` closes admission, waits for admitted work, and serially closes owned
descriptors. It attempts remaining closes after a failure and preserves cleanup
failure across repeated calls. It never disposes the borrowed filesystem or a
sibling adapter. The caller must coordinate cancellation and retirement of its
dispatch service; this object cannot force an opaque host Promise to settle.
