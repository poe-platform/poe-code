# jq scaling: focused WASM leaf versus compatibility shell — interim

Same filter/count expression on identical 1k, 16k and 256k JSON-row fixtures; complete outputs checked. Each cold cell is **kernel whole-process peak RSS min–max MiB / median user+system CPU seconds (n=10)**. Existing comparison results are reused with their original run keys; upstream measurements form a new cohort.

| Rows | Published JS / Node | Published JS / Bun | Native Rust | Rust/WASM / Node | Rust/WASM / Bun | Upstream jq WASM / Node | Upstream jq WASM / Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 97.7–124.7 / 0.2631 | 87.5–92.1 / 0.1668 | 15.4–23.8 / 0.0049 | 220.8–230.7 / 0.3449 | 349.4–389.0 / 0.5382 | 110.4–113.0 / 0.2111 | 91.5–96.0 / 0.1691 |
| 16,000 | 163.3–181.8 / 0.6093 | 187.2–208.9 / 0.6463 | 28.9–33.9 / 0.0307 | 239.0–241.5 / 0.4013 | 354.1–401.4 / 0.6503 | 119.2–124.2 / 0.2659 | 117.9–126.5 / 0.3082 |
| 256,000 | 309.6–351.7 / 2.4770 | 363.2–502.1 / 1.8882 | 250.0–255.7 / 0.4429 | 348.4–412.2 / 0.9484 | 431.7–468.4 / 1.4480 | 336.6–341.0 / 0.9743 | 352.3–375.8 / 1.1297 |

## Reusing a process for 50 medium queries

Each cell is the range of whole-process peaks / median amortized total CPU per call across **three independent processes**, each checking all 50 outputs. Startup, input setup, output capture and cleanup are included. This is not 150 cold trials. Session references remain in scope at settled markers.

| Workload | Published JS / Node | Published JS / Bun | Native Rust | Rust/WASM / Node | Rust/WASM / Bun | Upstream jq WASM / Node | Upstream jq WASM / Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| 16,000 rows × 50 | 313.6–353.1 MiB / 0.1465 s | 200.5–204.8 MiB / 0.1207 s | 31.4–32.0 MiB / 0.0226 s | 249.5–254.6 MiB / 0.0427 s | 376.4–402.2 MiB / 0.0473 s | 139.5–140.8 MiB / 0.0775 s | 131.3–139.5 MiB / 0.0945 s |

For this repeated query, the focused upstream jq WASM leaf uses less peak memory than the Rust/WASM shell, while the Rust/WASM shell completes each query with less CPU. Both improve on the published JS Node path on these two measures. This supports offering a focused optional jq implementation when memory matters, while keeping the actual query/feature set in the decision. It does not justify loading the entire Rust/WASM shell solely for one small cold query.

Native Rust figures are a standalone reference process, excluding a Node host and native bridge. “Published JS” names the package route and does not assert that its dependency closure is pure TypeScript. All configurations retain their original limits; no failure is replaced with a raised-budget success. Cold means a fresh process, not a flushed OS cache.

Sources: jq-upstream-scaled-receipt.json, core-scaled-run-receipt.json, core-bun-repeat-receipt.json. Machine-readable jq-upstream-scaled-summary.json records every run key. New measurements: six qualified cells, 60 valid cold trials, six valid 50-call processes (300 outputs).

Supporting evidence: [core-bun-repeat-receipt.json](core-bun-repeat-receipt.json) · [core-scaled-run-receipt.json](core-scaled-run-receipt.json) · [jq-upstream-scaled-receipt.json](jq-upstream-scaled-receipt.json).
