# Bun combined-use stop: higher-guard and observer diagnostics

The primary mixed-use run `mixed-wasm-repeat5-03-bun` crossed its 4 GiB audit RSS guard during the last LibreOffice call. Its earlier 34 completed tasks independently pass output validation; the 35-task workload stays failed. These separate controls repeat that exact task order for five cycles using unchanged engine options, artifacts and inputs.

The audit watchdog is explicitly 6 GiB here; package memory, time and GC settings are unchanged. Three adjacent randomized pairs compare the original observation module with its disabled counterpart. The driver differs only in that import; the caller still computes its original metadata arguments and performs the same input/output work. Kernel process peak RSS and CPU are measured externally in both modes. All 35 outputs must qualify.

These are diagnostic processes, excluded from primary successful cost counts. Raising the audit guard does not repair the earlier failed primary run or prove that any lower memory ceiling is safe.

| Parent observation module | Successful / attempted processes | Successful peak RSS range · MiB | Successful median total CPU · s |
|---|---:|---:|---:|
| on | 3/3 | 3178.3–4269.5 | 53.401 |
| off | 3/3 | 2655.4–4264.0 | 53.775 |

| Adjacent pair | Observer on / off peak RSS ratio | Observer on / off CPU ratio |
|---|---:|---:|
| 1 | 1.197 | 0.993 |
| 2 | 0.875 | 0.993 |
| 3 | 1.346 | 0.997 |

A process maximum can depend on allocation and garbage-collection timing. These controls do not identify an allocator/compiler mechanism, establish a leak or justify a fixed telemetry correction. The full per-process values and exact driver/collector hashes remain available. No forced collection was used.

[All diagnostic observations](mixed-wasm-diagnostic6g-summary.json) · [Exact control recipe](mixed-wasm-diagnostic6g-receipt.json) · [Primary stop and 34 checked outputs](mixed-wasm-bun-stop-diagnostic.json) · [Original mixed cohort](MIXED-WASM-CURRENT.md).

At least one process with the observation module disabled completed all 35 tasks above 4 GiB RSS: `mixed-wasm-diagnostic6g-02-off` reached 4.16 GiB. Exceeding that threshold therefore does not require this observation module. This does not prove zero instrumentation effect; paired peak ratios and variability remain in the table.
