# Reusing filesystem engines

Snapshot 2026-12-25T15:12:04.064964+00:00: 45/45 successful processes, 900 complete outputs. Planned: three fresh processes per cell, twenty calls per process.

All routes execute the same `ls`, `find` or `tree` command on the same 1,024-file directory used by the [cold comparison](FS-SUBTREE-CURRENT.md). Each process initializes one engine and filesystem, makes twenty calls, captures and checks every full output, and disposes. These are separate cohorts, not adjacent paired cold/reuse trials. Kernel peak RSS describes the whole process across all calls; individual calls are not independent memory samples. Native Rust excludes a JavaScript host or integration bridge.

Cells show **peak RSS range MiB / median total process CPU divided by 20, seconds per call; independent processes**. This amortized CPU includes startup, input setup and output capture. It is not the exclusive engine CPU or a subtraction of separately measured startup.

| Command / 1,024 files | TypeScript · Node | TypeScript · Bun | Rust · native | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| ls | 138.4–140.8 / 0.0244; 3 | 98.1–100.4 / 0.0269; 3 | 22.7–23.7 / 0.0013; 3 | 249.1–252.4 / 0.0269; 3 | 418.8–421.0 / 0.0430; 3 |
| find | 129.0–130.9 / 0.0247; 3 | 92.8–102.3 / 0.0234; 3 | 23.8–24.5 / 0.0040; 3 | 270.2–294.0 / 0.1222; 3 | 421.8–437.3 / 0.2081; 3 |
| tree | 175.8–187.2 / 0.0448; 3 | 128.7–138.1 / 0.0467; 3 | 20.4–23.8 / 0.0265; 3 | 351.2–364.0 / 0.9870; 3 | 437.1–449.5 / 1.4953; 3 |

The [JSON](fs-repeat-summary.json) retains all independent process keys, complete per-call phase intervals, settled RSS and failed attempts. First operation is `engine-ready`→`executed-0`; later intervals are the preceding `settled` marker→current `executed` marker. They include driver scaffolding and use process CPU counters; native phase CPU is coarse. Total process CPU comes from kernel `wait4`.

Each call waits about 250 ms before its settled-memory observation. JS routes also observe memory 500 ms after filesystem/engine disposal; the native driver lacks that checkpoint. Input references and module caches can remain alive. No forced GC or long-term retention guarantee is implied. Output formatting, flat-directory and ordinary-file limits match the cold cohort.

[Exact driver/runtime/fixture receipts](fs-repeat-receipt.json) · [Input oracle](fs-tree-fixtures.json) · [Artifact identity](fs-subtree-artifact-identity.json) · [Independent local verification](fs-repeat-integrity.json) · [Standalone verifier](verify-fs-repeat.py).

Run `python3 -I verify-fs-repeat.py .` beside the report files and the receipt-selected compressed raw archive. Archive-only verification checks retained full-output receipts, kernel counters and phase observations; it does not execute engines or recreate unretained output files.

[Full-archive empty-consumer verification](fs-repeat-portable-integrity.json) checks the completed repeated-process cohort and preserves all original input/output and kernel records.
