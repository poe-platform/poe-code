# Dataframe wheel-release comparison

The host remains the exact Pyodide 314.0.8 runtime in every trial. Only the official wheel release and its matching catalog/cache path change: 314.0.6 versus 314.0.8. Library versions remain Pandas 3.0.2 / NumPy 2.4.6 and Polars 1.33.1. Every trial uses the supported asynchronous loading API and the identical full CSV aggregation. Pairs run adjacently with randomized order. These observations stay separate from earlier loader and manual-unpack cohorts.

Cells show **kernel whole-process peak RSS min–max MiB / median user + system CPU seconds (valid/attempted)**, including initialization, fresh reads, transfers, computation and output writing. Ten successful trials qualify a complete cell.

| Engine / host / wheel release | 1,000 rows | 100,000 rows | 1,000,000 rows |
|---|---:|---:|---:|
| Pandas · Node · 314.0.6 | 368.3–406.9 / 4.7202 (10/10) | 375.7–419.1 / 4.6180 (10/10) | 432.1–469.1 / 5.1111 (10/10) |
| Pandas · Node · 314.0.8 | 363.6–392.9 / 4.6736 (10/10) | 364.9–400.7 / 4.6139 (10/10) | 435.0–496.8 / 4.8780 (10/10) |
| Polars · Node · 314.0.6 | 690.4–747.8 / 3.8927 (10/10) | 684.1–746.8 / 4.0782 (10/10) | 699.0–795.8 / 4.2703 (10/10) |
| Polars · Node · 314.0.8 | 692.1–747.1 / 3.6935 (10/10) | 692.4–747.0 / 3.9037 (10/10) | 680.1–773.1 / 4.3354 (10/10) |
| Pandas · Bun · 314.0.6 | 376.8–410.8 / 4.9074 (10/10) | 406.7–441.7 / 4.9386 (10/10) | 466.6–497.1 / 5.2289 (10/10) |
| Pandas · Bun · 314.0.8 | 382.7–409.0 / 4.8501 (10/10) | 414.8–442.8 / 4.8973 (10/10) | 456.5–490.7 / 5.2302 (10/10) |
| Polars · Bun · 314.0.6 | 1118.0–1147.9 / 4.8947 (10/10) | 1115.6–1143.7 / 5.1686 (10/10) | 1119.3–1280.5 / 5.6359 (10/10) |
| Polars · Bun · 314.0.8 | 1114.7–1151.2 / 4.9211 (10/10) | 1112.1–1137.8 / 5.1807 (10/10) | 1110.8–1178.5 / 5.6553 (10/10) |

## Adjacent release pairs

Ratios divide the 314.0.8-wheel process by the corresponding 314.0.6-wheel process, on the same host, engine and input. Above one means higher observed peak or CPU for the newer wheel build. The host runtime version does not change.

| Host / engine / input | Valid pairs | Peak RSS ratio span / median | CPU ratio span / median |
|---|---:|---:|---:|
| node / pandas / small | 10 | 0.915–1.043 / 0.967 | 0.933–1.065 / 0.988 |
| node / pandas / medium | 10 | 0.933–1.046 / 0.991 | 0.914–1.093 / 0.984 |
| node / pandas / large | 10 | 0.927–1.096 / 1.024 | 0.928–1.022 / 0.966 |
| node / polars / small | 10 | 0.926–1.043 / 1.002 | 0.792–1.062 / 0.992 |
| node / polars / medium | 10 | 0.948–1.082 / 1.005 | 0.815–1.068 / 0.976 |
| node / polars / large | 10 | 0.903–1.026 / 0.991 | 0.945–1.092 / 0.996 |
| bun / pandas / small | 10 | 0.950–1.049 / 1.019 | 0.855–1.024 / 1.000 |
| bun / pandas / medium | 10 | 0.960–1.047 / 1.006 | 0.944–1.017 / 0.992 |
| bun / pandas / large | 10 | 0.932–1.023 / 0.974 | 0.989–1.035 / 1.000 |
| bun / polars / small | 10 | 0.981–1.020 / 1.001 | 0.931–1.026 / 0.989 |
| bun / polars / medium | 10 | 0.982–1.017 / 1.006 | 0.895–1.138 / 1.000 |
| bun / polars / large | 10 | 0.867–1.045 / 1.014 | 0.926–1.024 / 1.001 |

## Twenty calls per process

Three fresh processes per engine/host/release retain the engine for twenty medium-input operations, each with a fresh read and complete output check. Every process contributes one peak sample. Default GC; final RSS is a point reading about 250 ms after work/runtime references are dropped.

| Route | Processes | Peak RSS span MiB | Total CPU span s | Later-call CPU medians span s | Final RSS span MiB |
|---|---:|---:|---:|---:|---:|
| Pandas · Node · 314.0.6 | 3 | 388.1172–432.0273 | 5.4148–5.6111 | 0.0285–0.0298 | 388.1172–424.4883 |
| Pandas · Node · 314.0.8 | 3 | 391.6250–432.6719 | 5.1882–5.7394 | 0.0291–0.0316 | 391.6250–425.0078 |
| Polars · Node · 314.0.6 | 3 | 726.0586–737.2578 | 4.9756–5.2625 | 0.0552–0.0556 | 662.7461–667.6602 |
| Polars · Node · 314.0.8 | 3 | 695.6562–740.3984 | 4.7927–5.2170 | 0.0558–0.0591 | 614.5273–663.7852 |
| Pandas · Bun · 314.0.6 | 3 | 431.0000–467.6641 | 5.3550–5.6292 | 0.0295–0.0325 | 367.7578–379.3906 |
| Pandas · Bun · 314.0.8 | 3 | 437.4492–466.6016 | 5.3903–5.5972 | 0.0294–0.0316 | 371.0508–379.9062 |
| Polars · Bun · 314.0.6 | 3 | 1129.8750–1321.6055 | 6.4163–6.6738 | 0.0589–0.0594 | 868.2344–884.3633 |
| Polars · Bun · 314.0.8 | 3 | 1130.1211–1161.8398 | 6.3450–6.4597 | 0.0586–0.0588 | 873.6758–915.9414 |

## Exact build and verification boundary

All unpacked Polars members, including its 109,180,464-byte WASM module, are byte-identical across these two wheel releases. The ZIP artifact hashes differ. Pandas and NumPy have some changed compiled modules despite unchanged library versions. Pure Python six/dateutil/pytz unpacked members match. [Per-member comparison and exact downloads](dataframe-release31408-install-receipt.json) records which binaries changed; artifact size is not physical-memory cost.

The 314.0.8 catalog is identical between the frozen npm runtime and the official same-release CDN. Every wheel hash is checked outside the measured process by the runner. The pinned local Node/Bun loadPackage path does not enforce catalog hashes itself, despite checkIntegrity:true; [actual wrong-hash controls](dataframe-integrity-boundary.json) distinguish this from Chromium fetch integrity. No measured package was modified.

All 127 sorted category/count/signed-sum rows match the independent CSV oracle after measured process exit. The input includes quoted commas, escaped quotes and embedded newlines, and all three columns are parsed. This qualifies the recorded eager CSV task, not complete dataframe compatibility or sandbox resource enforcement.

[Runtime identity correction](dataframe-runtime-identity.json) · [Exact cells](dataframe-releases-summary.json) · [Frozen run recipe](dataframe-releases-run-receipt.json) · [Independent full-output/kernel checks](dataframe-releases-integrity.json).
