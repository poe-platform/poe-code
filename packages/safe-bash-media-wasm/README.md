# Safe Bash media Wasm

Run compiled media tools over the shell's SafeFS filesystem in Node and Bun.
Commands run in a disposable worker with binary streams, retained file handles,
cancellation, and bounded I/O. No host filesystem is mounted into the guest.

The FFmpeg and ImageMagick Wasm command packages use this runtime. Each invocation
reserves its configured linear-memory ceiling (256 MiB by default), plus 128 KiB
for transfers, against the shell memory budget. Callers can select up to 512 MiB
when their compiled engine supports it. Worker JavaScript heaps, compiled
code, and process overhead require a separate host process memory limit.

```ts
import { mediaWasmLimits, runMediaWasm } from "safe-bash-media-wasm";

const limits = mediaWasmLimits({ memoryBytes: 128 * 1024 * 1024 });
await runMediaWasm(context, preloadedRuntime, limits);
```

Runtime assets must be trusted and preloaded before a host seals filesystem
access. A runtime may compile its module on first use; unused engines need no
compiled code. Requires worker threads, shared memory, and dynamic Wasm compilation;
browser and Cloudflare Worker exports are unavailable.
