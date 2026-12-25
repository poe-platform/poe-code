# Pyodide loading policy: measured resource costs

This control compares manual wheel extraction/import against the supported asynchronous `loadPackage` API. Pandas 3.0.2, NumPy 2.4.6 and Polars 1.33.1 use the same exact official wheel bytes and identical CSV parse/group/count/sum work. Both run in Pyodide 314.0.8 / Python 3.14.2 on Node 26.15.0 or Bun 1.4.2. Each cold manual/async pair is adjacent, with randomized order. Earlier cohorts stay separate.

Cells show **whole-process kernel peak RSS min–max MiB / median process user + system CPU seconds (valid/attempted)**. They include startup, loading, a fresh file read, work and full output writes. These are fresh processes, not flushed OS caches.

| Library / host / loading API | 1,000 rows | 100,000 rows | 1,000,000 rows |
|---|---:|---:|---:|
| Pandas · Node · manual | 362.1–399.2 / 4.5512 (10/10) | 381.7–416.6 / 4.6281 (10/10) | 449.7–478.0 / 4.9770 (10/10) |
| Pandas · Node · async | 370.8–411.6 / 4.5525 (10/10) | 384.0–399.2 / 4.7529 (10/10) | 440.8–485.8 / 4.9632 (10/10) |
| Polars · Node · manual | 662.8–714.5 / 3.5375 (10/10) | 654.3–725.4 / 3.6113 (10/10) | 701.0–844.0 / 4.0937 (10/10) |
| Polars · Node · async | 695.4–726.9 / 3.6993 (10/10) | 687.1–747.6 / 3.7576 (10/10) | 691.4–761.6 / 4.2282 (10/10) |
| Pandas · Bun · manual | 383.1–408.7 / 4.6176 (10/10) | 419.6–446.2 / 4.9280 (10/10) | 465.4–504.5 / 5.0948 (10/10) |
| Pandas · Bun · async | 374.9–402.7 / 4.6845 (10/10) | 426.4–456.2 / 4.9848 (10/10) | 462.3–498.1 / 5.1204 (10/10) |
| Polars · Bun · manual | 1097.9–1114.6 / 4.8246 (10/10) | 1092.6–1325.2 / 5.0723 (10/10) | 1091.3–1379.6 / 5.5880 (10/10) |
| Polars · Bun · async | 1117.4–1146.4 / 4.9322 (10/10) | 1116.7–1249.3 / 5.1342 (10/10) | 1120.2–1314.9 / 5.7058 (10/10) |

## Adjacent loader pairs

Ratios divide asynchronous loading by manual loading for the same host, engine and fixture. Values above one mean async used more memory or CPU in that pair. This isolates the loading-policy choice within this driver; it does not identify a particular allocator or byte-copy mechanism.

| Host / engine / size | Complete pairs | Peak RSS ratio span / median | CPU ratio span / median |
|---|---:|---:|---:|
| node / pandas / small | 10 | 0.941–1.040 / 1.010 | 0.913–1.040 / 0.991 |
| node / pandas / medium | 10 | 0.923–1.021 / 1.002 | 0.959–1.116 / 1.026 |
| node / pandas / large | 10 | 0.940–1.025 / 0.989 | 0.942–1.112 / 0.980 |
| node / polars / small | 10 | 0.998–1.064 / 1.039 | 0.970–1.127 / 1.034 |
| node / polars / medium | 10 | 0.990–1.142 / 1.038 | 0.991–1.108 / 1.041 |
| node / polars / large | 10 | 0.851–1.067 / 0.973 | 0.909–1.121 / 1.020 |
| bun / pandas / small | 10 | 0.930–1.033 / 1.007 | 0.986–1.054 / 1.016 |
| bun / pandas / medium | 10 | 0.974–1.063 / 1.016 | 0.996–1.057 / 1.009 |
| bun / pandas / large | 10 | 0.975–1.039 / 0.995 | 0.993–1.080 / 1.014 |
| bun / polars / small | 10 | 1.004–1.031 / 1.020 | 0.990–1.025 / 1.006 |
| bun / polars / medium | 10 | 0.860–1.038 / 1.011 | 0.986–1.039 / 1.014 |
| bun / polars / large | 10 | 0.828–1.178 / 1.020 | 0.996–1.046 / 1.014 |

## Twenty calls per process

Three processes per route retain one engine for twenty medium CSV reads and complete aggregations. Each process supplies one peak, not twenty independent peaks. Default GC; final RSS is a reading about 250 ms after runtime/work references are dropped. Imported modules can stay resident.

| Route | Processes | Peak RSS span MiB | Total CPU span s | Later-call CPU medians span s | Final RSS span MiB |
|---|---:|---:|---:|---:|---:|
| Pandas · Node · manual | 3 | 400.4375–431.0977 | 5.1687–5.4483 | 0.0296–0.0308 | 399.1484–430.2461 |
| Pandas · Node · async | 3 | 388.2344–407.1289 | 5.1411–5.5269 | 0.0280–0.0333 | 386.8906–397.5273 |
| Polars · Node · manual | 3 | 666.4023–740.5000 | 4.7109–5.0005 | 0.0533–0.0558 | 634.5664–671.7266 |
| Polars · Node · async | 3 | 687.6016–736.8750 | 4.8978–5.5615 | 0.0551–0.0587 | 595.0781–659.8164 |
| Pandas · Bun · manual | 3 | 442.1953–476.4844 | 5.1918–5.3974 | 0.0293–0.0307 | 370.5391–378.8906 |
| Pandas · Bun · async | 3 | 445.1992–455.0000 | 5.3029–5.4478 | 0.0297–0.0303 | 376.1602–388.5117 |
| Polars · Bun · manual | 3 | 1097.8086–1109.9531 | 6.1827–6.2870 | 0.0583–0.0588 | 861.1680–880.6836 |
| Polars · Bun · async | 3 | 1108.0977–1304.1680 | 6.2228–6.4232 | 0.0586–0.0600 | 866.7852–904.6094 |

The asynchronous path uses the verified release catalog, integrity checks enabled and exact locally present wheel cache files. Manual extraction preserves the earlier driver semantics. All three CSV columns, including quoted multiline notes, are parsed; all 127 category/count/signed-sum rows are checked externally after process exit. No default package artifact or earlier runtime was modified.

[Chromium results](DATAFRAME-BROWSER-CURRENT.md) require the supported asynchronous path for the tested Polars import; manual Node/Bun success is not browser compatibility evidence. Loader initialization CPU and operation CPU are retained in [exact cells](dataframe-loader-summary.json). Phase CPU is measured by process counters, not inferred by subtracting independent whole-process runs.

These direct APIs omit SafeFS, memory admission and cancellable worker lifecycle. External watchdog and sampled memory guard are audit controls. Lower observed peak is not a hard resource limit or a broader dataframe-feature qualification.

[Frozen recipe](dataframe-loader-run-receipt.json) · [Original-record and output validation](dataframe-loader-integrity.json).

Runtime identity correction: the host is Pyodide 314.0.8; the Pandas/NumPy/Polars wheels and explicit release catalog are from 314.0.6. The ABI and Python version match, and this exact combination passes the recorded CSV work. Earlier descriptive notes conflated runtime and wheel release; frozen artifact hashes prove the runtime bytes did not change. This is not evidence of general cross-release compatibility. The separate optional Python guest-library cohorts retain their own 314.0.6 runtime. [Exact identity and historical-receipt checks](dataframe-runtime-identity.json).

The integrity option has different measured host behavior: local Node/Bun package reads accept an intentionally wrong expected SHA-256 even with checkIntegrity enabled; Chromium fetches reject it, and fresh valid-hash controls import successfully. The benchmark runner independently verifies every actual wheel before measurement on all hosts. Therefore Node/Bun loader CPU is not being charged for a per-load SHA-256 check that this local-file path does not perform. [Exact four local and four browser controls](dataframe-integrity-boundary.json).
