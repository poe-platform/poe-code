# WASM declarations, admission and observed RSS

These quantities answer different questions. Declared linear memory is an address-space contract; logical reservation is what the command charges its caller; RSS is observed physical process memory. Worker adapters can cap/patch maximums before instantiation. None is interchangeable with the others.

| Package / module | WASM file | Declared minimum linear memory | Shipped declared maximum | Observed peak logical reservation | Node small-workload peak RSS |
|---|---:|---:|---:|---:|---:|
| ffmpeg | 22.7 MiB | 32.0 MiB | 512.0 MiB | 512.1 MiB | 386.6 MiB |
| ffmpeg / ffprobe (bundled, unexecuted) | 22.5 MiB | 32.0 MiB | 512.0 MiB | — | — |
| fontconfig | 0.9 MiB | 32.0 MiB | 128.0 MiB | 128.1 MiB | 93.1 MiB |
| imagemagick | 26.2 MiB | 32.0 MiB | 512.0 MiB | 512.2 MiB | 299.7 MiB |
| jq | 0.9 MiB | 32.0 MiB | 256.0 MiB | 256.1 MiB | 112.6 MiB |
| poppler | 20.1 MiB | 32.0 MiB | 256.0 MiB | 256.1 MiB | 190.4 MiB |
| qpdf | 2.5 MiB | 32.0 MiB | 256.0 MiB | 256.1 MiB | 106.3 MiB |
| sox | 1.5 MiB | 32.0 MiB | 256.0 MiB | 256.1 MiB | 97.1 MiB |
| xmllint | 0.9 MiB | 32.0 MiB | 256.0 MiB | 256.1 MiB | 100.0 MiB |
| 7zip | 2.0 MiB | 32.0 MiB | 512.0 MiB | 256.1 MiB | 135.6 MiB |
| pandoc | 79.2 MiB | 29.8 MiB | Not declared; runtime adapter caps | 256.1 MiB | 383.3 MiB |
| mupdf | 20.1 MiB | 32.0 MiB | 512.0 MiB | 256.1 MiB | 183.7 MiB |
| soffice | 154.8 MiB | 1024.0 MiB | 1024.0 MiB | 1536.1 MiB | 1377.0 MiB |
| libvips | 3.5 MiB | 32.0 MiB | 512.0 MiB | 256.1 MiB | 261.3 MiB |
| typst | 28.2 MiB | 9.9 MiB | Not declared; runtime adapter caps | 576.0 MiB | 299.0 MiB |
| duckdb | 37.9 MiB | 16.0 MiB | 4096.0 MiB | 256.1 MiB | 596.2 MiB |

Main-thread WASM observers cannot see memories owned entirely by worker threads. The memory-declaration columns are static inspection, not measurements of worker heap growth. Use raw observedMainThreadWasmBytes only where available; an empty list is not zero worker memory.

The declaration reader was checked against exact minimum/maximum/shared binary fixtures independently validated and instantiated by Node, including rejection of a wrong shared-memory contract and truncated binaries. Every installed module hash and section byte count is in wasm-declarations.json.

For LibreOffice, the frozen loader retains completed WASM/data assets in a module-level cache. The two byte buffers total approximately 246.7 MiB. After 100 validated Node conversions, the main thread reports about 248.2 MiB of ArrayBuffers and the process retains 1074.7 MiB RSS after extended idle. The asset-byte match explains part of retention; it does not attribute the remaining RSS. Dropping command/session handles does not clear that module cache. This is a reason to evaluate loading the whole optional converter in a disposable process/worker when post-job reclamation matters. No production behavior was changed.

Sources: wasm-declarations.json, wasm-admission-comparison.json, pinned package preloadSofficeWasm implementation, and runs/sustained100-node-soffice/result.json.

```mermaid
flowchart LR
    A[Cached engine bytes in parent] --> P[Whole-process physical RSS]
    B[Worker linear memory] --> P
    C[Compiled code and runtime allocations] --> P
    D[Input and output buffers] --> P
    E[Logical reservation] -. controls admission .-> B
```

Adding the boxes' nominal sizes does not calculate RSS: pages can be shared, reserved without being resident, or retained by allocators. The process peak is measured directly.

The frozen Rust/WASM shell is a 57.59 MiB module: 30.35 MiB code, 23.77 MiB data and a 3.44 MiB name section. Its sort example reports 25.5 MiB of observed main-thread linear memory while the process peaks near 233 MiB. This is a full shell artifact with its hosting costs; the result must not be interpreted as an intrinsic cost of the Rust language or as a measurement of a separately trimmed sort module. Exact section ranges and source identity are in rust-wasm-declarations.json.

Actual worker-owned memory is now being observed separately in the [worker memory diagnostic](WORKER-MEMORY-CURRENT.md). It preserves per-worker identities and independent output validation; instrumented RSS/CPU never enter the cost matrix.

Supporting evidence: [rust-wasm-declarations.json](rust-wasm-declarations.json) · [wasm-admission-comparison.json](wasm-admission-comparison.json) · [wasm-declarations.json](wasm-declarations.json).
