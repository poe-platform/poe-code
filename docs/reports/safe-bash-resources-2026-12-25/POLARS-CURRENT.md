# Polars: native Rust and Rust/WASM dataframe costs

Polars 1.33.1 reads the exact three CSV fixtures used for [Pandas, Arquero and DuckDB](DATAFRAME-CURRENT.md). Both native and WASM routes run the same Python function: read an eager dataframe with explicit String/Int64/String schema, group by category, calculate count and signed sum, sort by category and serialize every result. Every output is independently checked against the same 127-group oracle after exit. All three columns are parsed, including quotes, commas and embedded newlines.

Cells show **kernel whole-process peak RSS min–max MiB / median user + system CPU seconds (valid/attempted cold processes)**. Initialization, imports, fresh input read, transfers, computation and artifact writes are included. A complete cell has ten valid trials; cold does not imply empty OS caches.

| Polars implementation / host | 1,000 rows / 21.6 KiB | 100,000 rows / 2.1 MiB | 1,000,000 rows / 21.1 MiB |
|---|---:|---:|---:|---:|
| Polars native Rust · CPython · default | 57.6–62.9 / 0.2866 (10/10) | 70.5–71.8 / 0.3037 (10/10) | 134.6–189.9 / 0.3943 (10/10) |
| Polars native Rust · CPython · one thread | 54.6–59.9 / 0.2791 (10/10) | 67.0–67.8 / 0.2821 (10/10) | 150.9–181.4 / 0.3587 (10/10) |
| Polars Rust/WASM · Pyodide · Node | 639.2–731.3 / 3.8941 (10/10) | 657.8–726.0 / 3.9408 (10/10) | 708.7–857.3 / 4.5684 (10/10) |
| Polars Rust/WASM · Pyodide · Bun | 1093.1–1326.9 / 4.8428 (10/10) | 1096.5–1318.1 / 5.1997 (10/10) | 1088.7–1309.9 / 5.7783 (10/10) |

## Host and threading boundary

The native Rust extension runs in native CPython 3.14.2. The Rust/WASM extension runs inside Pyodide 314.0.8 / Python 3.14.2, itself hosted by Node 26.15.0 or Bun 1.4.2. This is not a standalone native Rust executable or a direct JavaScript-to-WASM dataframe binding. Polars version and Python source match; host runtimes, compiler builds and transfer costs differ. Native uses host file bytes in BytesIO; Pyodide copies the same bytes through MEMFS before Python reads them. No Pandas or PyArrow conversion is used.

Native defaults and `POLARS_MAX_THREADS=1` are separate configurations. Actual engine pool size and observed process thread maxima are saved in the JSON. Engine pool size is not total process thread count. The earlier Pandas/Arquero/DuckDB cohort remains separate: these use identical inputs and semantics but were not adjacent contemporaneous pairs. No benchmark samples are pooled.

## Twenty calls in one process

Three independent processes per route each reread, parse and group the medium CSV twenty times. Default GC, no forced collection. Final RSS is about 250 ms after direct work/runtime references are dropped; imported modules and native libraries can remain loaded. Each process supplies one peak sample.

| Route | Processes | Peak RSS MiB | Total CPU s | First operation CPU s | Later median operation CPU s | Final RSS MiB |
|---|---:|---:|---:|---:|---:|---:|
| Polars native Rust · CPython · default | 3/3 | 117.9141–128.4570 | 0.5774–0.6344 | 0.0172–0.0202 | 0.0134–0.0173 | 114.8906–124.9961 |
| Polars native Rust · CPython · one thread | 3/3 | 74.8125–75.6367 | 0.4372–0.4414 | 0.0094–0.0103 | 0.0066–0.0075 | 71.3242–72.1367 |
| Polars Rust/WASM · Pyodide · Node | 3/3 | 717.0469–726.2383 | 5.2104–5.4143 | 0.1792–0.1983 | 0.0549–0.0566 | 656.5859–664.0312 |
| Polars Rust/WASM · Pyodide · Bun | 3/3 | 1255.4570–1348.0586 | 6.1311–6.3857 | 0.1879–0.2334 | 0.0585–0.0615 | 967.5547–1008.4922 |

The exact native extension is 119.1 MiB on disk; the WASM side module is 104.1 MiB before wheel compression. These are artifact sizes, not resident-memory measurements. [ELF/WASM headers and installed-file hashes](polars-artifact-receipt.json) distinguish the actual engine binaries.

## Artifact provenance and limitations

The first wheel hash check used the catalog bundled in the npm Pyodide runtime and failed before loading the engine. The downloaded wheel matches the release catalog served by the CDN and inside the GitHub core archive. That archive was checked against the GitHub asset SHA-256. Both catalogs and the mismatch are preserved; the frozen npm runtime was not edited. The candidate explicitly pins the verified release-wheel hash. This was a catalog-selection mismatch, not a runtime result or evidence of a corrupt wheel. See [catalog verification](polars-release-catalog-verification.json) and [initial rejection/resolution](polars-artifact-mismatch.json).

This is the Polars version shipped by the pinned Pyodide release, not a claim about the newest upstream version. Polars is MIT licensed; its distribution and bundled-library notices remain authoritative. Native wheels and the official Pyodide WASM wheel are hash pinned. This task qualifies eager CSV grouped aggregation only, not lazy/streaming execution, joins, null/NaN rules, Parquet, full dataframe parity, SafeFS integration, cancellation or engine-memory admission. The external sampled 4 GiB stop and 180/1,200-second watchdogs are audit controls. Observed WASM capacity at phase markers is separate from physical RSS; no guaranteed memory ceiling or causal split of compiler/interpreter/engine memory is inferred.

[Exact trial cells](polars-summary.json) · [Frozen run recipe](polars-run-receipt.json) · [Artifact installation receipt](polars-install-receipt.json) · [Independent checks](polars-integrity.json).

Runtime identity correction: the host is Pyodide 314.0.8; the Pandas/NumPy/Polars wheels and explicit release catalog are from 314.0.6. The ABI and Python version match, and this exact combination passes the recorded CSV work. Earlier descriptive notes conflated runtime and wheel release; frozen artifact hashes prove the runtime bytes did not change. This is not evidence of general cross-release compatibility. The separate optional Python guest-library cohorts retain their own 314.0.6 runtime. [Exact identity and historical-receipt checks](dataframe-runtime-identity.json).
