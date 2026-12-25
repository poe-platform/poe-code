# Pandas and Polars observer controls

The exact asynchronous dataframe driver runs with its observation module enabled or disabled. The disabled module emits no telemetry and does not intercept WebAssembly APIs; the original metadata expressions still execute. The only source difference is the observation import. Every result is independently checked against the same 127-group CSV reference. Whole-process kernel RSS and CPU are measured externally in both modes.

Each pair uses adjacent fresh processes, with randomized mode order. These diagnostics remain separate from primary decision costs. Ratios divide observer-on by observer-off; above one means the instrumented process used more of that resource. Variation can include JIT/GC/allocator and shared-host effects. Do not subtract a fixed ratio from unrelated workload costs.

| Host / engine / input | Valid pairs | On peak RSS span · MiB | Off peak RSS span · MiB | Median CPU on / off · s | RSS ratio span / median | CPU ratio span / median |
|---|---:|---:|---:|---:|---:|---:|
| node / pandas / small | 10 | 371.1–393.4 | 367.1–418.6 | 4.4524 / 4.5028 | 0.909–1.024 / 1.008 | 0.876–1.125 / 0.996 |
| node / pandas / large | 10 | 433.3–488.3 | 434.9–480.4 | 5.1174 / 4.9094 | 0.953–1.079 / 1.039 | 0.958–1.309 / 1.011 |
| node / polars / small | 10 | 696.7–736.1 | 684.3–736.0 | 3.6796 / 3.6830 | 0.947–1.035 / 0.998 | 0.899–1.105 / 0.985 |
| node / polars / large | 10 | 695.3–764.3 | 686.1–764.2 | 4.1935 / 4.3257 | 0.923–1.077 / 1.003 | 0.946–1.034 / 0.991 |
| bun / pandas / small | 10 | 366.9–413.8 | 389.6–406.2 | 4.7263 / 4.7472 | 0.942–1.048 / 1.014 | 0.959–1.018 / 0.994 |
| bun / pandas / large | 10 | 465.0–491.5 | 478.1–493.5 | 5.0800 / 5.0832 | 0.942–1.020 / 0.987 | 0.920–1.031 / 0.994 |
| bun / polars / small | 10 | 1112.6–1152.1 | 1102.0–1137.3 | 4.8801 / 4.9379 | 0.981–1.026 / 1.009 | 0.962–1.044 / 0.987 |
| bun / polars / large | 10 | 1116.6–1159.1 | 1115.5–1162.4 | 5.6709 / 5.6399 | 0.971–1.018 / 1.002 | 0.959–1.033 / 1.000 |

These controls cover the 1,000-row and 1,000,000-row tasks on Node 26.15.0 and Bun 1.4.2 with Pandas 3.0.2 and Polars 1.33.1 in Pyodide. They do not qualify browser sampling overhead, unobserved operation-phase CPU, or every package in the audit. Both modes include ordinary engine loading and full output writes; neither is a bare-kernel benchmark.

[Exact pairs](dataframe-observer-summary.json) · [Recipe and unchanged-driver proof](dataframe-observer-run-receipt.json) · [Kernel counters and full outputs](dataframe-observer-integrity.json) · [Loading API comparisons](DATAFRAME-LOADER-CURRENT.md).

Across these eight workloads, median paired CPU ratios span 0.985–1.011, and median paired peak-RSS ratios span 0.987–1.039. Every workload contains individual ratios on both sides of one. These descriptive observations do not prove zero overhead; no fixed correction is applied to the primary measurements.

The runtime is the frozen Pyodide 314.0.8 host with the earlier 314.0.6 wheel release. [Runtime and wheel identities](dataframe-runtime-identity.json) distinguish those versions.
