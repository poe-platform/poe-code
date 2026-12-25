# Diff line-count scaling and identical-input control — interim

20/20 corrected routes qualified, 0 engine qualification failures. 200/200 successful cold trials of 200 planned; 20/20 cells have ten successes.

The original frozen Rust workload unexpectedly peaked near 144 MiB for two 100 KiB files with one changed line, then fell to about 17 MiB at the after-execution marker. The kernel record and the independent process sampler both captured the transient peak. Source inspection at the exact engine revision identifies a full `(n+1) × (m+1)` table of `usize` values. Identical normalized inputs return before allocating that table. This follow-up measures the consequence without changing an engine.

Each changed fixture differs only in the first line; the rest is identical. The medium input exactly matches the original 4,096-line corpus. The identical-input control also has 4,096 lines and requires empty output with command exit 0. Other cases require the complete normal-format diff hunk and command exit 1. GNU diff independently confirms the constructed oracle before measurement. These are file comparisons, not import/help or zero-input controls.

Cells: whole-process kernel peak RSS range MiB / median user plus system CPU seconds, followed by successful/attempted count. Fewer than ten successes remains provisional. All output checks run outside the measured process; the harness enforces command exit status inside it.

| Input per file | Published JS/TS · Node | Published JS/TS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| 1,024 lines / 25 KiB / one changed line | 97.9–101.1 / 0.1967 (10/10; target 10) | 68.3–74.7 / 0.1263 (10/10; target 10) | 23.4–23.9 / 0.0072 (10/10; target 10) | 222.5–232.3 / 0.3049 (10/10; target 10) | 361.9–383.3 / 0.5132 (10/10; target 10) |
| 4,096 lines / 100 KiB / one changed line | 118.6–124.2 / 0.2321 (10/10; target 10) | 89.2–90.7 / 0.1809 (10/10; target 10) | 145.0–145.5 / 0.0735 (10/10; target 10) | 296.7–299.6 / 0.4275 (10/10; target 10) | 368.8–452.2 / 0.5747 (10/10; target 10) |
| 8,192 lines / 200 KiB / one changed line | 132.2–136.9 / 0.2981 (10/10; target 10) | 96.0–101.6 / 0.2354 (10/10; target 10) | 530.9–531.5 / 0.2648 (10/10; target 10) | 491.2–495.0 / 0.7713 (10/10; target 10) | 506.3–640.4 / 0.7017 (10/10; target 10) |
| 4,096 lines / 100 KiB / identical | 95.4–101.2 / 0.1972 (10/10; target 10) | 86.3–89.0 / 0.1426 (10/10; target 10) | 15.5–16.2 / 0.0032 (10/10; target 10) | 226.2–229.5 / 0.2887 (10/10; target 10) | 356.7–382.7 / 0.4983 (10/10; target 10) |

## Algorithm table and transient memory

These predicted byte counts describe only the dense Rust table payload at the frozen source revision. They are neither observed allocations nor process memory limits. Native x86-64 uses eight bytes per `usize`; wasm32 uses four. Row descriptors, inputs, normalization, output, runtime and compiled code are additional. A difference between two process peaks does not measure this allocation exactly.

| Input | Predicted native table MiB | Predicted wasm32 table MiB | Native RSS after execution MiB |
|---|---:|---:|---:|
| small | 8.02 | 4.01 | 15.8–16.6 |
| medium | 128.06 | 64.03 | 17.3–18.0 |
| large | 512.13 | 256.06 | 18.0–18.7 |
| identical | 0.00 | 0.00 | 15.5–16.2 |

The after-execution value is a point sample, not the high-water mark. The large transient allocation would be missed by measuring only memory after the command returns. The identical control tests the early-return path and does not establish low cost for files with edits. The single-change corpus is a scaling test, not a comprehensive diff correctness or complexity suite.

Native Rust runs in a standalone process. Published commands and Rust/WASM include Node/Bun, input copies and SafeFS. The published diff package is frozen at 0.0.46; Rust source is `9f10b59cd61828dc4de584230332fa598c983dcb`. No source update, optimization or default registration is included. Native reference GNU diff costs are excluded.

The initial derived harness had an unused `const` reassignment that Bun rejects while parsing. Those eight initial failures occurred before engine execution; the original records are retained and excluded. The corrected cohort changes only that declaration to `let`, uses identical corrected bytes on Node/Bun, and repeats every route. [Harness correction](diff-scaled-harness-correction.json).

Evidence: [measured cells and run keys](diff-scaled-summary.json), [exact engine/driver receipts](diff-scaled-v2-receipt.json), [inputs and native oracle](diff-scaled-fixture-receipt.json), [frozen source excerpt and original transient peak](diff-scaled-source-evidence.json).
