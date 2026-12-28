# Bundled CPython runtime

`python.wasm` contains CPython 3.12.0 and its standard library from VMware's
`python/3.12.0+20231211-040d5a6` static library release. `threads.c` replaces its
pthread stubs with 16 bounded child fibers sharing one interpreter heap.
Each slot has a 512 KiB C stack and a 512 KiB Asyncify stack, allocated within
the 256 MiB guest memory limit and reused after exit. Stack-pointer checks trap
before a child can grow its C stack into adjacent guest allocations. The main fiber also has
bounded saved-stack storage. Thread creation fails when all child slots are busy.

```mermaid
flowchart LR
    Host["Host: cancellation, budgets, virtual files"] --> Scheduler["Bounded fiber scheduler"]
    Scheduler --> Main["Main thread"]
    Scheduler --> Children["Up to 16 child threads"]
    Main --> Heap["One CPython heap and GIL"]
    Children --> Heap
```

Locks, conditions, TLS, sleeps, and stack suspension execute in the guest.
The hosts switch saved stacks at guest yield points. CPU checkpoints request
a normal CPython GIL handoff, so computation-only threads cannot starve peers.
WASI operations keep using each host's existing virtual filesystem and shared
I/O accounting. The scheduler imports no host process, filesystem, or network
capability. Finishing or cancelling the invocation retires every fiber.

Run `bash packages/safe-bash-command-python/scripts/build-runtime.sh` from the
repository to rebuild on Linux x86_64. It authenticates the pinned CPython
archive, WASI SDK 20, wasi-vfs 0.6.3, and Binaryen 134.a downloads, links the
replacement stubs, embeds the standard library, and applies Asyncify only to
`python_threads.yield`. Build tools and intermediate files are removed afterward.
The standard-library ZIP stores unchanged module bytes without per-file compression,
so the published runtime's outer Brotli stream compresses repeated bytecode together.
Normal package builds compress the checked-in binary and copy its license files.

`process-clocks.c` replaces SDK 20's `times()` at link time. The SDK returned
nanoseconds where POSIX callers expect `_SC_CLK_TCK` ticks (100 per second),
inflating CPython's `time.process_time()` and `time.process_time_ns()` by
10,000,000. The replacement converts both the `tms` fields and the elapsed
return value to those ticks, preserving the SDK's emulated clock and startup
origin. `clock()`, `perf_counter()`, and `monotonic()` keep their existing units.
The SDK's process clock uses elapsed monotonic time, including waits; it does
**not** measure actual CPU consumption. Both the command worker and native Rust
host load this same binary.

```mermaid
flowchart LR
    Clock["WASI monotonic nanoseconds"] --> Times["times(): 100 ticks per second"]
    Times --> Python["CPython: seconds or nanoseconds"]
```

The recipe also authenticates `posix.c` from SDK 20's wasi-libc revision
`1dfe5c302d1c5ab621f7abf04620fae92700fd22` and applies
`wasi-libc-linkat.patch`. Its `__wasilibc_link` used the same scratch buffer
for both operands, so translating the destination overwrote the source when
`os.link` received two absolute paths and explicit directory descriptors.
The patch uses the existing alternate buffer for the source, as `link` and
`rename` already do. Linking the patched object before libc replaces that
SDK object while retaining its path lookup, flags, and host confinement.

```mermaid
flowchart LR
    Source["Absolute source"] --> Alternate["Alternate path buffer"]
    Destination["Absolute destination"] --> Primary["Primary path buffer"]
    Alternate --> Link["WASI path_link consumes both paths"]
    Primary --> Link
```

The upstream interpreter sources are at
<https://github.com/python/cpython/tree/v3.12.0>, and its static-library recipe is
at <https://github.com/vmware-archive/webassembly-language-runtimes/tree/040d5a6/python/v3.12.0>.
The Python and wasi-vfs licenses are adjacent to the binary.
