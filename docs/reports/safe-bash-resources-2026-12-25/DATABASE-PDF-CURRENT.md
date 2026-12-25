# Additional database and PDF engines — interim

These are actual useful-work measurements on exact installed artifacts. Counts below ten are provisional. Peak RSS is the kernel process high-water mark; CPU is user plus system CPU, including startup and in-process validation.

| Engine / runtime / workload | Valid cold trials | Peak RSS range MiB | Median CPU seconds |
|---|---:|---:|---:|
| bun-pglite-large | 10 | 1032.7–1087.5 | 2.5671 |
| bun-pglite-medium | 10 | 957.6–989.9 | 2.2577 |
| bun-pglite-small | 10 | 892.8–997.1 | 2.2125 |
| node-pglite-large | 10 | 702.7–796.7 | 2.2493 |
| node-pglite-medium | 10 | 672.5–795.1 | 1.9341 |
| node-pglite-small | 10 | 692.1–808.3 | 1.9716 |
| bun-ghostscript-large | 10 | 199.9–214.8 | 0.6926 |
| bun-ghostscript-medium | 10 | 168.4–179.7 | 0.5144 |
| bun-ghostscript-small | 10 | 165.8–176.1 | 0.4463 |
| node-ghostscript-large | 10 | 167.3–171.8 | 0.4935 |
| node-ghostscript-medium | 10 | 135.8–138.9 | 0.3392 |
| node-ghostscript-small | 10 | 133.2–135.9 | 0.2949 |

PGlite 0.6.4 reports PostgreSQL 19.0, compiled with Emscripten 6.0.13. Inputs insert/index/group 1k, 10k and 100k rows; every aggregate is independently checked. Cold processes include PostgreSQL initialization. These costs do not buy a concurrent database server or production SafeFS integration.

Ghostscript wrapper 0.0.2 contains GPL Ghostscript 9.56.0, as reported by produced PDF metadata. The npm artifact declares AGPL-3.0 and was published in August 2022. Its legacy loader fails local-path fetch on modern Node; the supported instantiateWasm callback loads the same pinned bytes successfully. This version/history is a maintenance constraint independent of performance.

PDF rewrite inputs have 3, 12 or 48 pages. Every cold output has its page count and all text lines checked with native MuPDF. All six saved qualification outputs additionally pass full-page independent raster/geometry comparison across 126 pages; first-page output visually inspected. This corpus is simple text, so it does not qualify complex fonts, transparency, forms or color fidelity.

Exact artifact URLs, registry integrity, loader adaptation and source hashes are in dbpdf-install-receipt.json and ghostscript-v2-cold-receipt.json. All initial loader failures are retained.

Supporting evidence: [ghostscript-v2-cold-receipt.json](ghostscript-v2-cold-receipt.json).
