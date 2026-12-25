# Chromium dataframe memory and CPU — interim

The same quoted CSV corpus is parsed, grouped into 127 categories, counted and summed, then sorted. Every complete result is checked against the independent Python CSV reference. Small/medium/large inputs contain 1,000 / 100,000 / 1,000,000 rows. All routes parse the unused note column, including embedded commas, quotes and newlines.

Each cell is **sampled browser-tree peak PSS range in MiB / median observed tree CPU seconds**. PSS apportions shared physical pages; these are not the kernel process peaks in the Node/Bun tables. Each trial uses a fresh dedicated Chrome session. Ten valid trials are required for a complete cell.

| Library / implementation | Small | Medium | Large |
|---|---:|---:|---:|
| Arquero 8.0.3 · JavaScript | 352.0–359.9 / 0.205 (12/12) | 396.9–401.4 / 0.290 (11/12) | 676.3–681.9 / 0.860 (12/12) |
| Pandas 3.0.2 · C/WASM in Pyodide | 622.8–663.9 / 5.290 (10/12) | 610.6–664.7 / 5.370 (11/12) | 680.4–692.2 / 5.780 (11/12) |
| Polars 1.33.1 · Rust/WASM in Pyodide | 1068.1–1148.3 / 4.285 (12/12) | 1068.3–1079.5 / 4.460 (11/12) | 1077.5–1159.9 / 4.915 (12/12) |

Chrome 155.0.8059.79 / V8 15.5.35.23; Pyodide 314.0.8 / CPython 3.14.2. Polars reports a one-thread pool. Arquero uses a frozen browser bundle of the same source package measured on Node/Bun. Pandas and Polars use Pyodide’s supported asynchronous `loadPackage` API with integrity checks enabled, the verified release catalog and exact local wheel bytes. Node/Bun’s manually unpacked wheel path remains a separate deployment recipe.

## Other observed quantities

Initialization and operation are browser elapsed time, not phase CPU. The process CPU counter spans navigation, loading, work, result upload and 250 ms settlement. Browser launch, screenshots, local fixture server and orchestrator costs are excluded. Aggregate RSS double-counts shared pages. Absolute browser baseline is included in reported PSS; subtracting peak baselines would not establish exact library allocation.

| Route / size | Sampled tree RSS span · MiB | Median init / operation · ms | Baseline PSS span · MiB | Missing PSS samples / all samples | Maximum sample interval · ms |
|---|---:|---:|---:|---:|---:|
| arquero / small | 927.8–993.2 | 18.1 / 13.7 | 315.6–334.2 | 0 / 125 | 90.6 |
| arquero / medium | 970.3–976.4 | 17.2 / 58.7 | 313.9–324.7 | 0 / 128 | 49.1 |
| arquero / large | 1251.7–1257.0 | 17.1 / 372.2 | 307.3–324.9 | 0 / 213 | 142.3 |
| pandas / small | 1203.8–1247.4 | 3288.3 / 27.7 | 317.9–325.2 | 0 / 901 | 64.1 |
| pandas / medium | 1180.1–1244.9 | 3367.6 / 77.2 | 317.6–325.3 | 0 / 979 | 89.2 |
| pandas / large | 1259.1–1273.0 | 3474.4 / 330.5 | 314.5–338.0 | 0 / 1060 | 120.3 |
| polars / small | 1642.2–1725.6 | 2477.0 / 45.1 | 314.8–377.7 | 0 / 791 | 162.4 |
| polars / medium | 1639.4–1657.1 | 2505.2 / 110.9 | 314.7–328.4 | 0 / 749 | 121.0 |
| polars / large | 1652.9–1740.3 | 2495.2 / 625.1 | 317.8–328.2 | 0 / 950 | 203.3 |

## Qualification and limits

The initial manual-unpack Polars browser path failed during native extension import (`PyInit_polars`), before CSV work. The supported asynchronous package loader passes with the identical wheel. This establishes a working loader path, not the exact internal cause of the failed import. Neither failed-import memory nor diagnostic holds enter the table.

An initial successful Arquero operation failed resource qualification because a zero-RSS Linux zombie had unreadable PSS. A real-kernel regression verifies that only state Z with zero RSS has zero PSS after its address space is released. Live unreadable PSS remains missing. All CDP-reported processes must appear in the sampler; the reported peak PSS sample must be complete. Non-peak samples can be incomplete and are counted explicitly above. Sampling can miss transient peaks and CPU from short-lived processes. The requested 20 ms sampling interval is not the actual achieved interval.

The loopback fixture page uses cross-origin isolation; external origins are blocked. A 300-second watchdog and sampled 4 GiB PSS stop guard belong to the audit, not qualified library sandbox limits. These direct dataframe APIs do not provide the bounded SafeFS lifecycle of the DuckDB command. No joins, floating-point/null behavior, arbitrary CSV semantics or general dataframe parity are inferred.

[Exact trial keys and values](dataframe-browser-summary.json) · [Recipe hashes](dataframe-browser-cohort-receipt.json) · [Raw-record recomputation](dataframe-browser-integrity.json) · [Node/Bun and native dataframe results](DATAFRAME-CURRENT.md) · [Native Rust / Rust-WASM Polars](POLARS-CURRENT.md)

## Excluded post-measurement observations

The collector treats a screenshot failure as an unsuccessful trial even when the CSV output and measurement interval completed. The readings below remain excluded from the primary table, but are shown to avoid hiding higher observed memory. All six currently excluded outputs match the complete reference. These are diagnostic readings, not additional qualified successes.

| Attempt | Sampled peak PSS MiB | Sampled summed RSS MiB | Observed CPU s | Full output matches |
|---|---:|---:|---:|---|
| browser-dataframe-v3-cold-05-arquero-medium | 407.4 | 969.3 | 0.210 | True |
| browser-dataframe-v3-cold-05-pandas-small | 667.8 | 1208.8 | 5.390 | True |
| browser-dataframe-v3-cold-07-pandas-large | 690.7 | 1253.4 | 5.390 | True |
| browser-dataframe-v3-cold-07-pandas-medium | 647.0 | 1192.9 | 5.190 | True |
| browser-dataframe-v3-cold-10-pandas-small | 677.4 | 1222.3 | 4.930 | True |
| browser-dataframe-v3-cold-10-polars-medium | 994.9 | 1536.1 | 4.030 | True |

The excluded Arquero medium reading reaches 407.4 MiB versus 401.4 MiB among qualified sessions; Pandas small reaches 677.4 MiB versus 663.9 MiB. These exclusions therefore cannot be treated as evidence that the primary maximum bounds all observed memory. The original qualification failures and error messages remain in the JSON.

Two additional balanced rounds follow the original ten for every engine/size. They were fixed before execution after post-measurement screenshot failures. The table includes all attempts and retains failed originals; complete means at least ten successful trials. See [supplement receipt](dataframe-browser-supplement-receipt.json).

Runtime identity correction: the host is Pyodide 314.0.8; the Pandas/NumPy/Polars wheels and explicit release catalog are from 314.0.6. The ABI and Python version match, and this exact combination passes the recorded CSV work. Earlier descriptive notes conflated runtime and wheel release; frozen artifact hashes prove the runtime bytes did not change. This is not evidence of general cross-release compatibility. The separate optional Python guest-library cohorts retain their own 314.0.6 runtime. [Exact identity and historical-receipt checks](dataframe-runtime-identity.json).

The integrity option has different measured host behavior: local Node/Bun package reads accept an intentionally wrong expected SHA-256 even with checkIntegrity enabled; Chromium fetches reject it, and fresh valid-hash controls import successfully. The benchmark runner independently verifies every actual wheel before measurement on all hosts. Therefore Node/Bun loader CPU is not being charged for a per-load SHA-256 check that this local-file path does not perform. [Exact four local and four browser controls](dataframe-integrity-boundary.json).
