# Embedded QuickJS-NG engine

This runtime uses QuickJS-NG **0.18.0** with the Asyncify bridge from
quickjs-emscripten. The older published wrapper's NG 0.12.1 engine crashes while
executing the ExcelJS browser bundle after our Node bootstrap; the maintained
ExcelJS integration reproduces that failure and passes with this engine.

`quickjs.wasm` and `loader.mjs` are pinned runtime inputs. Normal package builds
verify their sizes and SHA-256 digests in `scripts/engine/sources.json`, then copy
them into the distributable. They require no compiler, downloads, Linux guest,
Node host process or host filesystem. The browser loader receives an explicit
WebAssembly module; workerd receives the statically imported WASM artifact.

The engine, wrapper and Emscripten license texts are alongside these files and
included in the package's combined notices. Source revisions, consumed-file
digests and compiler version are recorded in `scripts/engine/sources.json`.
The wrapper remains on its pinned 0.32.0 TypeScript FFI ABI. Only its `/ffi`
export is used; its old engine and loader are not included by our runtime.
Two additional entrypoints enable NG's Promise rejection hook and retrieve the
oldest unhandled reason. Rejection records use the QuickJS allocator, retain the
promise and reason until handled, and release both when their context closes.
The command checks them after microtasks drain, before timers or successful
return. Handled rejections remain successful; allocation failure while tracking
rejections fails the invocation.

The interrupt bridge also supports Asyncify suspension. The command yields a
host event-loop turn at interrupt checkpoints about every 20 ms so caller abort
timers can run during pure guest CPU loops. The guest stack resumes in place;
guest microtasks and timers retain their normal ordering. Suspended host time is
excluded from the command's active CPU allowance. Reentrant bridge calls while
an outer host operation is suspended retain synchronous budget checks, since
Asyncify cannot unwind a second stack concurrently.

To reproduce the frozen artifacts, obtain the unpatched NG 0.18.0 release
amalgam and the recorded quickjs-emscripten revision, then run:

```sh
node scripts/engine/build.mjs /path/to/ng-amalgam /path/to/quickjs-emscripten /path/to/emcc
```

Use Emscripten 5.0.1. The recipe verifies consumed source files, applies the
recorded module-detection, import metadata, NG 0.18 C API, Promise rejection, interrupt suspension
and Emscripten memory-accounting patches, builds inside the
repository's `out` directory, and compares both artifacts byte for byte by hash.
The C API patch changes the interrupt callback to receive a context and updates
external ArrayBuffer callbacks to the realloc contract, preserving their original
C or QuickJS allocator. Engine tests cover transfer, growth, shrinkage, detachment
and binary JSON buffers; public tests cover interrupts and cancellation.

The memory-accounting patch enables Emscripten's `malloc_usable_size` for NG's
allocator. Without it, allocations contribute no usable size to the heap ledger,
allowing a 16 MiB guest limit to admit 100 MiB of retained typed arrays. A regression
test now requires caught heap exhaustion to fail the invocation and checks that
the next invocation still runs normally.

The import metadata patch initializes `import.meta.url` from each module's
canonical virtual path when its metadata object is first requested. File URLs
encode UTF-8 and reserved path characters, including literal percent and
backslash. Metadata is available during cyclic imports before module evaluation;
allocations use the guest heap budget. No host filesystem lookup is involved.

An engine update requires new source hashes and artifact qualification, including
the Node unit suite, document integrations, ExcelJS regression and portable
export-boundary checks. This is a partial Node compatibility layer; the engine
version does not imply full Node or npm compatibility.

The recipe disables LLVM and Binaryen inlining. Expanding interpreter and parser
helpers makes Bun's optimizing WebAssembly compiler consume excessive host memory,
independently of the guest heap limit. Keeping those helpers separate preserves
fresh Asyncify instances and guest contexts for every invocation. On Linux x64
Bun 1.4.2, twelve `node -e 0` calls with a 128 MiB guest limit peaked around
1,100 MiB RSS before this change and 535–558 MiB afterwards; the version-only
control used about 56 MiB. Fresh single invocations fell from about 514 MiB to
358–381 MiB. Peaks depend on host compiler scheduling; these are measurements,
not a process-memory guarantee.

The standalone memory regression requires twelve no-ops to stay below 640 MiB,
leaving at least 128 MiB below the reported 768 MiB shell limit. After building
this package, run it from the repository root with the compiled Bun host:

```sh
mkdir -p out/node-memory
bun build --compile --bytecode --bytecode-depth=1 --compile-exec-argv=--smol \
  packages/safe-bash-command-node/src/host-memory.integration.ts \
  --outfile out/node-memory/regression
out/node-memory/regression
```

Run it with the default Bun environment, without disabling WASM optimization or
forcing host garbage collection. Remove the temporary executable after checking.
