# Safe Bash media Wasm

Run compiled media tools over the shell's SafeFS filesystem in Node, Bun,
browsers and browser Web Workers, using the same commands and limits.
Commands run in a disposable worker with binary streams, retained file handles,
cancellation, and optional caller-supplied I/O limits. No host filesystem is mounted into the guest.
Input limits count each source file's initial size once per invocation, plus
stdin and device-stream bytes. Seeking and rereading regular files do not spend the allowance again; files
created by the invocation are covered by output limits instead.

The FFmpeg and ImageMagick Wasm command packages use this runtime. Command wrappers
select their compiled engine's linear-memory capacity: 512 MiB for FFmpeg and
ImageMagick, 128 MiB for Fontconfig, and the common 256 MiB profile for jq.
`mediaWasmLimits(values, memoryCapacityBytes)` keeps this engine capacity separate
from caller policy; a caller can supply a smaller `memoryBytes` ceiling.
If the shell supplies a memory budget, admission
reserves that ceiling plus 128 KiB for transfers against it. Worker JavaScript heaps, compiled
code, and process overhead require a separate host process memory limit.

```ts
import { mediaWasmLimits, runMediaWasm } from "safe-bash-media-wasm";

const limits = mediaWasmLimits({ memoryBytes: 128 * 1024 * 1024 });
await runMediaWasm(context, preloadedRuntime, limits);
```

Omitted policy limits and explicit `Infinity` impose no quotas or deadline;
caller cancellation and shell budgets still apply. For example:

```ts
const limits = mediaWasmLimits();
```

`memoryBytes: Infinity` selects the wrapper's compiled engine capacity.
It does not provide infinite memory or allocate the entire capacity immediately:
the worker starts with 32 MiB and grows within that capacity. Memory admission
still reserves the finite capacity against any supplied shell memory budget.
Finite policy limits remain available as caller opt-ins, including
`maxDirectoryEntries`. The 64 KiB transfer size is a streaming buffer size, not a
total byte quota.

Runtime assets must be trusted and preloaded before a host seals filesystem
access. A runtime may compile its module on first use; unused engines need no
compiled code. Requires workers, shared memory, and dynamic Wasm compilation.
Node and Bun reuse compiled JavaScript bootstrap data for repeated invocations;
each call still starts a new worker with fresh tool globals and Wasm memory.
Preload functions accept an optional Wasm byte loader for hosts that share
read-only mapped assets across processes without copying them into each heap.
`loadMediaAssets(directory, name, readWasm, signal)` forwards cancellation to
asset reads and waits for all initiated reads to settle. `runMediaWasm` also
accepts an async `(signal) => runtime` loader, called after memory admission;
the execution deadline and cancellation cover that loading phase. Commands
must separately admit their asset-loading working memory. Successful compilation
releases the loader's original Wasm byte reference while retaining the module.
Custom asset loaders can use `readMediaBytes(url, signal)` to read trusted bytes
through the platform's filesystem or browser fetch, preserving cancellation.
Browser applications must serve the runtime assets and enable cross-origin
isolation with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. Their content security policy must
allow the command workers created from `blob:` URLs.

`readCompressedMediaBytes(url, readWasm?, signal?)` restores packaged Brotli assets before compilation. A custom reader receives the `.wasm.br` URL and returns its compressed bytes. Node uses its native decoder; browsers use the bundled portable decoder. Decoding never fetches a codec or starts another runtime.

Compiled tools using `scripts/timezone.jslib` read the command's `TZ` without
changing the host timezone. For IANA zones, calendar fields and UTC offsets come
from the host's `Intl` timezone data. Because `Intl` does not expose DST flags,
the helper samples each UTC day of the requested year and uses its lowest offset
as standard time and its highest as daylight time. This preserves the positive-DST
Casablanca profile (+00:00 standard, +01:00 daylight), including its spring
suspension even when January and July agree. The result is cached for that year
within the command. This convention does not reproduce every historical tzdata
DST designation, political offset change, or season shorter than a day. Explicit
POSIX rules instead use their declared standard and daylight offsets, including
negative daylight adjustments.
