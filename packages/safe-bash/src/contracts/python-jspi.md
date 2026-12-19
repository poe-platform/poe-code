# Python JSPI executor

`@poe-platform/safe-bash/commands/python` exports `createPythonJspiExecutor`,
`createPythonJspiAssets`, and three build-time Wasm generators for the pinned
Pyodide runtime. The host must provide JSPI and the runtime assets.

Create one executor per invocation through `pythonCommands({createExecutor})`
or a borrowed `createPythonExecutorPool`. Supply precompiled `trampoline`,
`nativeCall`, and `statResult` modules and an explicit `loadRuntime` host recipe.
The loader must call `bindImports` before main-Wasm instantiation, `bindInstance`
after instantiation, and `bindScheduler` before Python bootstrap. These hooks are
each single-use and the pinned runtime ABI is checked before guest admission.
No Node thread or SAB request/reply transport is used.
After a runtime is returned and its ABI validated, retirement is unconditional,
including cancellation between loader completion and guest admission. A loader
that fails before returning a runtime must release its own partial initialization.

## Native and static-asset mechanism

`jspi-trampoline.ts` builds deterministic Wasm import-adapter bytes for the pinned
Pyodide native syscall signatures. Generate and compile these modules at application
build time. Regenerate them when upgrading Safe Bash so their exports match the
executor. The adapter passes bootstrap calls through unchanged; during guest
execution it returns an asynchronous canonical request to `syscall_syncify`.
Suspension occurs in Wasm without an intervening synchronous JS filesystem frame.

During exclusive interpreter shutdown, a separate standard JSPI import calls
the asynchronous dispatcher directly. `_Py_FinalizeEx` is entered with
`WebAssembly.promising`; it does not impersonate a live Pyodide task or modify
the `syscall_syncify` thread-state guard. This boundary requires the host to
prevent concurrent Python callbacks while finalization is in progress.

Two additional small precompiled C-API modules serve metadata without a
`pyodide.ffi.run_sync` Python callback: one converts a request/result through
`PyUnicode_AsUTF8`/`PyUnicode_FromString`, and the other constructs real
`os.stat_result` objects with `PyStructSequence_New` and owned field references.
The latter avoids the Python constructor's import lookup after `sys.modules`
is cleared. Field order is discovered from the pinned type before shutdown;
missing canonical fields are not fabricated. Metadata requests are capped at
16 KiB and encoded responses at 1 MiB; this does not bound a backend's own
directory enumeration allocation.

`jspi-assets.ts` supplies lexical loader bindings, not global monkey patches.
It maps admitted helper bytes to precompiled Wasm modules, serves bundled
stdlib bytes, and recognizes only its own main-module response. Registry entries
accept `{ module, bytes }` or `{ module, sha256 }`. The latter compares the full
input's SHA-256 with a lowercase build-time digest, avoiding duplicate binary
assets in dependency bundles. The former retains exact byte comparison. Equal-length
different bytes, foreign responses, unlisted assets and streaming compilation
are rejected. This requires trusted build-time association of each module with
its authenticated bytes or digest; compiled modules are not byte-authenticated at runtime.

The pinned Pyodide runtime remains an explicit application asset. Authenticate
the loader, main Wasm, stdlib, and callback modules before supplying them to the
executor; a compiled module alone does not establish its origin.

## Lifecycle and observed qualification

On September 18, 2026 the source and packed tests passed native file I/O, canonical
source imports, `_csv` reading a canonical file, zlib, binary streams and delayed
serial backend requests. A sample run used 31457280 bytes of linear memory and
took 1290 ms including initialization and the script in the packed test. Neither number is a
production memory guarantee or benchmark. Exact asset sizes are emitted by the
test; the main Wasm is 9598218 bytes and stdlib is 2545564 bytes.

The original red test reproduced a finalization failure. Calling raw
`_Py_FinalizeEx` through `WebAssembly.promising` / Pyodide `createPromising` does
not establish the thread-state bookkeeping needed by `syscall_syncify`.
An atexit handler's native open reaches canonical storage, but suspension raises
`Cannot stack switch: no thread state to hand control back to` and the expected
file contents are not written. Python can catch that error, so an exit status of
zero does not prove successful interpreter retirement. The current test now
requires the actual finalizer bytes: delayed native atexit I/O, unclosed buffered
file flushing, destructor writes and metadata, atexit directory enumeration,
and binary stdout flushing pass through the new native shutdown boundary.
Do not bypass Pyodide's thread-state guard, replay syscalls, copy the workspace,
or replace only `builtins.open` to hide lifecycle defects.

Before finalization, the executor cancels and gathers Python background tasks,
shuts down async generators/default executors, drains admitted scheduler calls,
and releases queued one-shot callback proxies. The scheduler is invocation-owned;
queued callbacks cannot reenter the finalized interpreter. Actual delayed native
writes in task and async-generator cleanup are tested. Explicit destruction of
the retained globals proxy after finalization also passes; this is not a forced-GC
or arbitrary foreign-proxy lifetime guarantee.

## Managed runtime and deployment gates

Managed Python child imports remain instantiated before application code, with
no supported replacement hook qualified here. `python-managed.test.mjs` separately
characterizes an actual managed child: Python 3.14.2 / Pyodide 314.0.6 exposes
`syscall_syncify`, and native ephemeral binary I/O/zlib and explicit canonical
service RPC pass. Canonical native `open` still raises `FileNotFoundError`;
`wasmImports` is not exposed. RPC is not a native filesystem mount. This is not
proof that managed integration is impossible, but the managed acceptance gate
remains open rather than being replaced with the custom executor.

There is a working managed static-module boundary: `WorkerCode.modules` accepts
Wasm alongside a Python main, and `workers.import_from_javascript` imports it
inside a request. The maintained managed test executes a Wasm export and a
native CPython C-API callable. The latter awaits a deliberately delayed canonical
SafeFS source read through raw service-binding/Promise methods and a static Wasm
adapter; an independent Python timer runs while the native call is suspended.
It uses neither dynamic JavaScript compilation nor a synchronous JS filesystem
callback. This qualifies a native extension/request boundary for UTF-8 source,
not ordinary native file descriptors, binary stdio, or a full managed executor.

Two alternate hooks are tested explicitly: replacing the exposed
`___syscall_openat` export changes calls to that export but leaves native
`os.open` unchanged; passing a compiled Wasm module through the child `env`
fails deserialization in the pinned runtime. Use static module imports instead.
The dynamic linker's `mergeLibSymbols` also preserves the existing
`__syscall_openat` import: its identity before and after an attempted merge is
asserted in the managed test. Loading or calling a new native function is not
equivalent to interposing the main interpreter's existing native calls.
`mountNativeFS` is exposed, but its pinned implementation mounts MEMFS and
reconciles files through `syncfs`; that copy/synchronization model does not meet
the live canonical-filesystem contract.

The next managed-native route is a runtime-supported pre-instantiation import
adapter (or equivalent runtime-owned native backend), connected to an explicit
filesystem service capability. The working static import/request boundary can
supply its native extension transport, but cannot retroactively replace the
main interpreter's captured syscall imports. Such a runtime integration needs
its own native-open/import/binary-I/O and lifecycle qualification before being
exposed as a managed executor. This is a concrete remaining interface gap, not
a claim that managed integration is impossible.
