# Native Pandas: one BLAS thread control

The original default process observes 16 threads. This separate configuration sets only `OPENBLAS_NUM_THREADS=1`, using the same exact native CPython/Pandas/NumPy artifacts and frozen CSV-grouping driver. Both configurations read and fully validate identical data. The grouping operation does not intentionally call matrix multiplication; native-library import still creates threads under default settings. These measurements show a configuration difference, not a complete causal CPU profile.

Cells show **kernel peak RSS min–max MiB / median process CPU seconds**. Each complete cell has ten fresh processes. Samples are not pooled or treated as adjacent matched pairs. All other native/JS/WASM values stay in [the main dataframe comparison](DATAFRAME-CURRENT.md).

| CSV rows | Default threads | One BLAS thread | Default / one-thread first-operation CPU s |
|---|---:|---:|---:|
| small | 83.4–85.4 / 1.8358 (10/10) | 83.6–85.0 / 0.9772 (10/10) | 0.0037 / 0.0039 |
| medium | 92.2–94.3 / 1.8825 (10/10) | 93.2–94.3 / 1.0144 (10/10) | 0.0188 / 0.0191 |
| large | 146.8–147.7 / 2.0736 (10/10) | 146.7–147.8 / 1.0962 (10/10) | 0.1413 / 0.1389 |

Twenty-call one-thread processes retain the interpreter and loaded modules; they reread and reparse the medium file for every call. No forced GC. Final RSS follows dropping the direct work references and 250 ms idle.

| Process | Peak RSS MiB | Total CPU s | First operation CPU s | Later median CPU s | Final RSS MiB | Threads observed |
|---|---:|---:|---:|---:|---:|---:|
| dataframe-threads-20calls-01-medium | 96.9453 | 1.3499 | 0.0189 | 0.0171 | 85.9180 | 1 |
| dataframe-threads-20calls-02-medium | 96.8086 | 1.3223 | 0.0180 | 0.0167 | 85.9727 | 1 |
| dataframe-threads-20calls-03-medium | 96.9805 | 1.2645 | 0.0185 | 0.0171 | 86.0391 | 1 |

This is a potential startup-CPU reduction for native Pandas on this task, not a recommendation to disable numerical parallelism for unrelated workloads. Pyodide and the default native cohort are unchanged. The pinned versions remain Pandas 3.0.2 / NumPy 2.4.6 / CPython 3.14.2.

[Trial keys and scalar results](dataframe-threads-summary.json) · [Exact command/configuration receipt](dataframe-threads-receipt.json).
