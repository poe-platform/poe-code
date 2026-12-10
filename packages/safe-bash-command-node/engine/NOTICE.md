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

To reproduce the frozen artifacts, obtain the unpatched NG 0.18.0 release
amalgam and the recorded quickjs-emscripten revision, then run:

```sh
node scripts/engine/build.mjs /path/to/ng-amalgam /path/to/quickjs-emscripten /path/to/emcc
```

Use Emscripten 5.0.1. The recipe verifies consumed source files, applies the
recorded module-detection, NG 0.18 C API, Promise rejection and Emscripten memory-accounting patches, builds inside the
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

An engine update requires new source hashes and artifact qualification, including
the Node unit suite, document integrations, ExcelJS regression and portable
export-boundary checks. This is a partial Node compatibility layer; the engine
version does not imply full Node or npm compatibility.
