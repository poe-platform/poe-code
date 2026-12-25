# Actual worker WASM memory — diagnostic observations

Updated 2026-12-25T02:31:16.012190+00:00. 29/29 profiles qualified; 0 failed, 0 pending. This audit remains active through 2026-12-25 16:36:17 UTC.

Each row below runs the exact frozen small/large useful-work driver and independent output validator. A diagnostic preload observes the primary worker and its child workers. Original engine binaries and worker program source remain unchanged. One observation per profile is enough to describe that execution; it is not a ten-trial memory distribution.

**These byte lengths are not physical RSS.** They describe WASM linear-memory extents observed at construction, instantiation, JavaScript growth and worker messages. WASM instruction growth is observed at the next message. Worker identities are shown separately; never add shared-memory handles across workers, because they may refer to the same allocation. The final snapshot covers each recorded memory still present before the terminal message.

The observer retains Memory handles and writes trace records synchronously. Its RSS and CPU are deliberately excluded from all performance comparisons. Use the original uninstrumented ten-trial measurements in [the command matrix](MATRIX-CURRENT.md) and [the declaration/admission comparison](WASM-FOOTPRINT-CURRENT.md). Bun and browser worker instrumentation has not been qualified; missing observations are not zero.

Two original DuckDB diagnostic attempts failed because the first observer read unused lazy imports. They remain recorded as instrumentation failures, separate from the original successful engine measurements. A corrected observer has its own receipt and run keys, with libvips/Typst controls. See the [reproduced observer correction](worker-memory-observer-correction.json). Imported memory created outside an isolate and neither exported nor grown can remain unobserved; this report never fills missing observations with zero.

Cells: first observed → largest observed linear memory, MiB, separately for every primary-worker/memory identity. These are observed extents rather than allocator live bytes or total engine memory.

| WASM package | Small workload | Large workload |
|---|---|---|
| 7zip | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 48.81 |
| pandoc | W1/M0: 29.81 → 53.12 | W1/M0: 29.81 → 83.06 |
| mupdf | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |
| soffice | W1/M0: 1024.00 → 1024.00; shared | W1/M0: 1024.00 → 1024.00; shared |
| libvips | W1/M0: 32.00 → 32.00; shared | W1/M0: 32.00 → 46.12; shared |
| typst | W1/M0: 9.88 → 21.75 | W1/M0: 9.88 → 28.94 |
| duckdb | W1/M0: 32.00 → 80.56 | W1/M0: 32.00 → 80.56 |
| ffmpeg | W1/M0: 32.00 → 46.12; shared | W1/M0: 32.00 → 46.12; shared |
| fontconfig | W1/M0: 32.00 → 32.00 | No large profile in this cohort |
| imagemagick | W1/M0: 32.00 → 62.38 | W1/M0: 32.00 → 188.75 |
| jq | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |
| poppler | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |
| qpdf | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |
| sox | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |
| xmllint | W1/M0: 32.00 → 32.00 | W1/M0: 32.00 → 32.00 |

## Worker-local terminal point readings

These are point readings at the last terminal message, not JS-heap peaks. They exclude other isolates and do not add up to process RSS. ArrayBuffers can overlap external accounting; shared-memory accounting is runtime-dependent. Counted workers include nested pthread workers even when only one primary worker owns the reported engine memory.

| Package / size | Primary worker | All observed workers | Heap used MiB | External MiB | ArrayBuffers MiB |
|---|---:|---:|---:|---:|---:|
| 7zip / small | 1 | 1 | 6.47 | 2.32 | 0.50 |
| 7zip / large | 1 | 1 | 6.60 | 7.14 | 5.32 |
| pandoc / small | 1 | 1 | 56.73 | 2.23 | 0.25 |
| pandoc / large | 1 | 1 | 56.77 | 2.54 | 0.56 |
| mupdf / small | 1 | 1 | 7.09 | 2.76 | 1.03 |
| mupdf / large | 1 | 1 | 7.40 | 4.56 | 2.83 |
| soffice / small | 1 | 1 | 103.59 | 248.91 | 246.84 |
| soffice / large | 1 | 1 | 111.24 | 249.36 | 247.30 |
| libvips / small | 1 | 9 | 6.99 | 7.77 | 5.97 |
| libvips / large | 1 | 9 | 7.32 | 24.50 | 22.70 |
| typst / small | 1 | 1 | 6.61 | 38.66 | 36.76 |
| typst / large | 1 | 1 | 6.62 | 38.84 | 36.94 |
| duckdb / small | 1 | 1 | 221.67 | 10.79 | 15.56 |
| duckdb / large | 1 | 1 | 222.89 | 10.94 | 15.71 |
| ffmpeg / small | 1 | 9 | 7.90 | 2.21 | 0.40 |
| ffmpeg / large | 1 | 9 | 8.21 | 2.42 | 0.60 |
| fontconfig / small | 1 | 1 | 6.31 | 2.11 | 0.27 |
| imagemagick / small | 1 | 1 | 7.94 | 3.13 | 1.32 |
| imagemagick / large | 1 | 1 | 7.13 | 2.38 | 0.57 |
| jq / small | 1 | 1 | 6.03 | 2.09 | 0.26 |
| jq / large | 1 | 1 | 6.14 | 2.25 | 0.42 |
| poppler / small | 1 | 1 | 8.06 | 16.79 | 14.98 |
| poppler / large | 1 | 1 | 7.54 | 16.60 | 14.79 |
| qpdf / small | 1 | 1 | 7.11 | 2.07 | 0.25 |
| qpdf / large | 1 | 1 | 7.49 | 2.16 | 0.34 |
| sox / small | 1 | 1 | 6.00 | 2.04 | 0.21 |
| sox / large | 1 | 1 | 6.71 | 2.04 | 0.21 |
| xmllint / small | 1 | 1 | 6.32 | 2.13 | 0.29 |
| xmllint / large | 1 | 1 | 5.92 | 2.21 | 0.37 |

The observer self-check executes real WASM internal growth from one to four pages, and nested shared-memory growth from two to five pages despite workers specifying an empty execArgv. Both isolates observe the shared memory without summing their handles. Complete raw traces remain under each diagnostic run; original useful-work and observer hashes are frozen in the two receipts.

Sources: [per-profile observations](worker-memory-summary.json), [all-profile source receipt](worker-memory-all-receipt.json), [pilot receipt](worker-memory-pilot-receipt.json), [independent trace verification](worker-memory-integrity.json).
