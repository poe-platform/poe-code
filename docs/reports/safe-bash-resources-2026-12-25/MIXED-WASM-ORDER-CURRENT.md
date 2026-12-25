# Does independent-task order change the combined process cost?

Each process performs all seven original small tasks. LibreOffice is either first or last; 7zip, libvips, MuPDF, Typst, Pandoc and DuckDB keep that relative order. Every task receives its original input and a fresh SafeFS session. Normal package caches remain in the shared process. Each Node/Bun host has ten adjacent first/last pairs with randomized pair order. These new observations are separate from the earlier randomized seven-engine cohort.

| Host | LibreOffice position | Qualified trials | Whole-process peak RSS range · MiB | Median total CPU · s |
|---|---|---:|---:|---:|
| node | first | 10/10 | 1334.6–1372.7 | 8.657 |
| node | last | 10/10 | 1667.1–1707.0 | 8.541 |
| bun | first | 10/10 | 1703.9–1755.1 | 11.660 |
| bun | last | 10/10 | 1962.0–2039.6 | 11.718 |

Ratios below are first divided by last within each adjacent host pair. Below one means a lower measured cost with LibreOffice first. The min–max range retains individual variability; medians are descriptive, not a guaranteed saving or statistical significance claim.

| Host | Complete pairs | Peak ratio min / median / max | CPU ratio min / median / max |
|---|---:|---:|---:|
| node | 10/10 | 0.789 / 0.799 / 0.817 | 0.956 / 1.009 / 1.047 |
| bun | 10/10 | 0.835 / 0.852 / 0.879 | 0.970 / 0.991 / 1.067 |

The measured boundary includes input loading, normal lazy engine initialization, all seven output captures and disposal, per-call settlement and two seconds of final natural idle. Whole-process kernel RSS and CPU are used; phase-end RSS values in the full summary are points, not per-package allocations. Every output is validated independently after process exit. Failed attempts receive no successful cost.

This is an independent-task order experiment. A pipeline whose next task consumes the previous output cannot be freely reordered. These results do not isolate an allocator, cache or compiler mechanism and do not imply every application benefits from the same ordering. Use the [combined workload and repeated-use report](MIXED-WASM-CURRENT.md) with the [exact order pairs](mixed-wasm-order-summary.json) and [frozen recipe](mixed-wasm-order-receipt.json).
