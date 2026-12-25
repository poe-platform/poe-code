# Matching ZIP extraction across implementations — interim

280 successful results from 280 attempted cold trials; 280 planned across 28 cells. Cells with fewer than ten attempts remain provisional. Failures receive no successful cost. All routes extract exactly the same archives; complete paths and bytes are independently checked after process exit.

Each cell: whole-process peak RSS min–max MiB / median total CPU seconds (successful cold trials). Startup, input handling and writing the extracted artifact tree are included.

| ZIP input / extracted payload | 7-Zip WASM · Node | 7-Zip WASM · Bun | libarchive WASM · Node | libarchive WASM · Bun | fflate JS · Node | fflate JS · Bun | Native unzip CLI |
|---|---:|---:|---:|---:|---:|---:|---:|
| text-1m | 117.3–119.5 / 0.3263 (10/10; 0 failed) | 133.4–143.3 / 0.3944 (10/10; 0 failed) | 91.7–95.1 / 0.1093 (10/10; 0 failed) | 75.4–80.4 / 0.0847 (10/10; 0 failed) | 64.4–66.0 / 0.0623 (10/10; 0 failed) | 45.5–47.2 / 0.0397 (10/10; 0 failed) | 2.9–3.0 / 0.0038 (10/10; 0 failed) |
| random-1m | 122.6–127.4 / 0.3203 (10/10; 0 failed) | 141.7–147.1 / 0.3732 (10/10; 0 failed) | 93.8–97.4 / 0.0978 (10/10; 0 failed) | 74.9–79.3 / 0.0711 (10/10; 0 failed) | 55.4–61.6 / 0.0352 (10/10; 0 failed) | 41.0–41.5 / 0.0232 (10/10; 0 failed) | 2.9–3.0 / 0.0042 (10/10; 0 failed) |
| text-16m | 230.8–251.7 / 1.4241 (10/10; 0 failed) | 217.4–259.1 / 2.1530 (10/10; 0 failed) | 157.9–161.6 / 0.1568 (10/10; 0 failed) | 137.4–151.6 / 0.1563 (10/10; 0 failed) | 80.4–83.7 / 0.1273 (10/10; 0 failed) | 65.0–68.7 / 0.1610 (10/10; 0 failed) | 2.9–3.0 / 0.0458 (10/10; 0 failed) |
| many-4m | 143.3–152.3 / 0.9463 (10/10; 0 failed) | 199.1–216.0 / 1.4194 (10/10; 0 failed) | 120.3–122.5 / 0.1790 (10/10; 0 failed) | 109.7–119.5 / 0.1607 (10/10; 0 failed) | 69.4–71.1 / 0.0669 (10/10; 0 failed) | 48.4–50.2 / 0.0916 (10/10; 0 failed) | 2.9–3.0 / 0.0213 (10/10; 0 failed) |

| Fixture | ZIP bytes | Extracted bytes | Files |
|---|---:|---:|---:|
| text-1m | 105,035 | 1,048,606 | 3 |
| random-1m | 1,049,253 | 1,048,606 | 3 |
| text-16m | 1,656,748 | 16,777,246 | 3 |
| many-4m | 4,257,545 | 4,194,334 | 514 |

Every archive includes an empty file and a Unicode filename/content. The many-file input includes nested directories and 512 binary payload files. Python ZIP decoding verifies every extracted path and byte; changing a file or removing one fails the independent oracle. Compression is not measured.

7-Zip is the existing Safe Bash 0.0.1 package, using its normal disposable WASM worker, supplied SafeFS and default budgets. Its extracted virtual files are copied to the host evidence directory. libarchive.js 2.0.2 uses its direct File API and worker; fflate 0.8.4 uses its JavaScript unzipSync API. Both materialize results in memory and write the same host evidence tree. fflate 0.8.2 and 0.8.4 already occur in the frozen baseline dependency inventory; this is a direct-API comparison, not a missing-package claim. The native unzip CLI reads and writes host files directly, without a JavaScript host or SafeFS. Its smaller process footprint cannot be substituted for the footprint of a Node integration.

These are equal extraction outputs on this corpus, with different deployment contracts. The direct candidates do not gain SafeFS budgets, active cancellation or archive-path safeguards merely by passing this benchmark. ZIP results also do not establish 7z, RAR, tar, encryption or other format parity. Use this table to choose a candidate for the required ZIP workload; retain the broader feature and integration requirements.

All artifacts and exact binary/package payload hashes are frozen in zip-matched-receipt.json. Per-file input hashes are in zip-matched-fixtures.json, and successful/failed trial keys are in zip-matched-summary.json.

Supporting evidence: [zip-matched-fixtures.json](zip-matched-fixtures.json) · [zip-matched-receipt.json](zip-matched-receipt.json).
