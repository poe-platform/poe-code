# Same-page PDF rendering and PPM export — interim

Every route renders all pages of the same input at 96 dpi and exports RGB PPM. The task includes no text extraction or PNG compression. Cells show **kernel process peak RSS min–max MiB / median total CPU seconds (valid trials)**; fewer than ten trials remain provisional.

| Input | PDFium API / Node | PDFium API / Bun | MuPDF SafeFS CLI / Node | MuPDF SafeFS CLI / Bun |
|---|---:|---:|---:|---:|
| 3 pages | 106.9–109.3 / 0.1355 (10/10) | 123.8–130.9 / 0.2111 (10/10) | 201.7–204.2 / 0.8408 (10/10) | 281.3–294.3 / 1.2515 (10/10) |
| 12 pages | 124.2–132.8 / 0.2116 (10/10) | 165.9–172.8 / 0.3249 (10/10) | 225.7–265.0 / 2.4800 (10/10) | 372.0–461.9 / 3.9073 (10/10) |

Every page is independently decoded after process exit and compared against native MuPDF reference pixels. Each of 40 text-line bands must have at least 98% bidirectional ink agreement within one pixel. Existing blank-page and missing-final-line controls fail this check. The PDFium qualification page was visually inspected. Full-page RGB error and output byte counts remain in render-ppm-summary.json.

These are **different deployment interfaces**. PDFium 2.15.1 uses its direct API; the measured JavaScript host converts its BGRA pixels to RGB and writes PPM. MuPDF WASM 0.0.1 runs the actual CLI in a disposable worker over SafeFS, creates all PPM files there, then reads them through the host. Initialization, worker/RPC activity, copies and buffer lifetimes are included. The difference cannot be attributed solely to the underlying PDF engine, and these measurements do not establish equivalent sandbox limits or cancellation.

PPM exports roughly 8 MiB for three pages and 31 MiB for twelve. That output volume makes this a different I/O workload from the earlier compressed PNG measurements. Keep both tables: lower memory in a direct API and lower memory in a bounded SafeFS command are separate decisions. No package or default registration changed. This simple Latin text corpus does not qualify multilingual font behavior, forms or transparency.

Receipts: render-ppm-qualification-receipt.json and render-ppm-cold-receipt.json. Every run key, every page hash and all pixel-geometry results remain available. Original PDFium render-plus-text and MuPDF PNG cohorts are preserved and are not pooled with this cohort.

Supporting evidence: [render-ppm-cold-receipt.json](render-ppm-cold-receipt.json) · [render-ppm-qualification-receipt.json](render-ppm-qualification-receipt.json).
