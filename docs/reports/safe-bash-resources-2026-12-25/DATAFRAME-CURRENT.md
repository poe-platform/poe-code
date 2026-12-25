# CSV grouping: dataframe APIs and DuckDB

Every route reads the identical CSV, parses category/value/note columns, groups by category, computes integer count and signed sum, sorts by category and writes every result. Inputs include quoted commas, doubled quotes and embedded newlines. Every category/count/total is checked after the measured process exits. No nulls, floating-point aggregation, joins or complex dataframe operations are qualified.

Cells show **kernel whole-process peak RSS min–max MiB / median user + system CPU seconds (valid/attempted processes)**. A complete cell has ten successful fresh processes. Startup, imports, engine initialization, input reading/transfers, computation and result writing are included. Cold does not mean a flushed OS page cache.

| Implementation | 1,000 rows / 21.6 KiB | 100,000 rows / 2.1 MiB | 1,000,000 rows / 21.1 MiB |
|---|---:|---:|---:|
| Pandas native CPython | 83.4–85.4 / 1.8358 (10/10) | 92.2–94.3 / 1.8825 (10/10) | 146.8–147.7 / 2.0736 (10/10) |
| Pandas WASM · Node | 375.4–401.3 / 5.0775 (10/10) | 376.6–418.1 / 4.9662 (10/10) | 447.7–493.9 / 5.3769 (10/10) |
| Arquero JavaScript · Node | 67.8–69.5 / 0.0851 (10/10) | 130.6–134.0 / 0.2058 (10/10) | 524.9–560.5 / 1.0365 (10/10) |
| DuckDB WASM command · Node | 569.4–596.3 / 1.7430 (10/10) | 594.1–630.8 / 1.8995 (10/10) | 730.7–753.2 / 2.3593 (10/10) |
| Pandas WASM · Bun | 382.4–415.4 / 4.8630 (10/10) | 416.7–435.2 / 5.0747 (10/10) | 460.6–483.0 / 5.3440 (10/10) |
| Arquero JavaScript · Bun | 43.8–47.7 / 0.0522 (10/10) | 88.9–93.4 / 0.1340 (10/10) | 401.9–423.5 / 0.6918 (10/10) |
| DuckDB WASM command · Bun | 609.6–632.8 / 2.1240 (10/10) | 632.0–671.9 / 2.3394 (10/10) | 779.6–832.4 / 2.8607 (10/10) |

## Execution boundaries

Pandas 3.0.2 and NumPy 2.4.6 match across native CPython 3.14.2 and Pyodide 314.0.8. Both execute the same Python function with explicit string/int64 columns. Arquero 8.0.3 is a JavaScript dataframe API with automatic CSV type inference. DuckDB is the frozen published command: real WASM, SafeFS, enforced budgets and a disposable worker on each invocation. It receives explicit CSV column types. All three columns are parsed, including the unused note. Data are read fresh for each operation. Pyodide copies the bytes to MEMFS; DuckDB copies them to SafeFS.

These are equivalent results with different integration costs. Direct Pandas/Arquero have no SafeFS or command worker and have not qualified integrated cancellation or memory admission. The standalone native Python process omits a JS host. The external sampled 4 GiB stop and 180/1,200-second cold/repeated watchdogs are audit controls. Native defaults, including any BLAS import threads, remain unchanged and peak observed thread counts are recorded. No native Rust dataframe cost is inferred.

## Repeated medium workloads

Three independent processes per route each read and group the 100,000-row file twenty times. Pandas/Arquero retain their loaded runtime; DuckDB follows its actual per-command worker lifecycle and shared caches. Every result is independently checked. Final RSS is observed after closing/dropping direct references and approximately 250 ms idle; modules and native libraries may remain loaded. Default garbage collection only. Twenty calls are one process peak sample, not twenty independent cold samples.

| Route | Processes | Peak RSS MiB | Total CPU s | First operation CPU s | Later operation median CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| Pandas native CPython | 3/3 | 96.7969–96.9805 | 2.1597–2.4304 | 0.0184–0.0190 | 0.0160–0.0174 | 85.9297–86.1484 |
| Pandas WASM · Node | 3/3 | 410.4414–434.9102 | 5.6917–5.9550 | 0.1100–0.1430 | 0.0309–0.0340 | 410.4414–431.3789 |
| Arquero JavaScript · Node | 3/3 | 430.9180–468.9922 | 1.8023–2.0152 | 0.1242–0.1436 | 0.0733–0.0849 | 397.3438–436.3125 |
| DuckDB WASM command · Node | 3/3 | 761.4492–771.6211 | 23.3684–24.3726 | 1.6255–1.7533 | 1.1237–1.1715 | 478.8633–543.3984 |
| Pandas WASM · Bun | 3/3 | 429.4336–441.0078 | 5.6498–5.9333 | 0.1845–0.1854 | 0.0306–0.0316 | 404.8164–406.5586 |
| Arquero JavaScript · Bun | 3/3 | 177.4805–202.9258 | 1.2343–1.3922 | 0.0863–0.0934 | 0.0526–0.0658 | 92.9062–149.9688 |
| DuckDB WASM command · Bun | 3/3 | 786.1133–834.5352 | 27.1174–27.5289 | 2.1595–2.2184 | 1.2938–1.3192 | 446.2383–465.5586 |

## Phase and memory interpretation

The JSON includes first-operation CPU separately from process CPU. It also records main-thread WASM capacity at markers for Pyodide; this is logical capacity, not physical RSS, and does not observe DuckDB worker memory. A zero main-thread observation does not mean a zero-memory engine. Earlier worker-specific diagnostics remain separate. RSS ranges are observations on this host, not deployment limits; the audit lock serializes this audit only.

Arquero uses the BSD-3-Clause license, as do Pandas and NumPy (with bundled-library notices); Pyodide runtime is MPL-2.0 and DuckDB MIT. Exact npm tarball/lock, native/WASM wheel hashes, installed code and runtime identities are saved. This candidate adds dataframe API evidence; Pandas is not an implementation of the DuckDB CLI, and its broader API is not established by this single workload.

Two initial Pyodide pilot attempts failed because the adapter passed a Node Buffer to unpackArchive. The corrected adapter passes a standard Uint8Array view without another byte copy. Both failures are preserved in [the correction receipt](dataframe-pilot-correction.json), outside qualified costs.

The [100-call direct API study](DATAFRAME-SUSTAINED-CURRENT.md) separately checks amortized startup and memory through longer reuse.

A separate [one-BLAS-thread native control](DATAFRAME-THREADS-CURRENT.md) keeps the default cohort above unchanged.

[Exact cells and trial keys](dataframe-summary.json) · [Fixtures and expected hashes](dataframe-fixtures.json) · [Run recipe](dataframe-run-receipt.json) · [Artifact and installed-code identities](dataframe-artifact-receipt.json) · [Installation receipt](dataframe-install-receipt.json) · [Independent checks](dataframe-integrity.json).

Runtime identity correction: the host is Pyodide 314.0.8; the Pandas/NumPy/Polars wheels and explicit release catalog are from 314.0.6. The ABI and Python version match, and this exact combination passes the recorded CSV work. Earlier descriptive notes conflated runtime and wheel release; frozen artifact hashes prove the runtime bytes did not change. This is not evidence of general cross-release compatibility. The separate optional Python guest-library cohorts retain their own 314.0.6 runtime. [Exact identity and historical-receipt checks](dataframe-runtime-identity.json).
