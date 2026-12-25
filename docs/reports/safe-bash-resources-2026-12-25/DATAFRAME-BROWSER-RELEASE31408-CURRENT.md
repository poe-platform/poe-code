# Chromium dataframes with matching Pyodide release

All runtime and Python wheel assets in this cohort come from Pyodide 314.0.8. Arquero 8.0.3 uses the unchanged frozen browser bundle. Each engine parses the identical CSV, groups 127 categories, counts and sums signed values, and sorts the complete result. Every returned row is checked independently. Inputs contain 1,000 / 100,000 / 1,000,000 rows and include quoted commas, escaped quotes and embedded newlines.

Cells show **sampled browser-tree peak PSS min–max MiB / median observed CPU seconds (valid/attempted)**. Fresh Chrome sessions include navigation, initialization, work, result upload and 250 ms settlement; browser launch, server/orchestrator, screenshots and cleanup are excluded. These are sampled browser observations, not kernel single-process peaks. At least ten successful trials complete a cell.

| Library / implementation | Small | Medium | Large |
|---|---:|---:|---:|
| Arquero 8.0.3 · JavaScript | 349.5–362.8 / 0.200 (10/10) | 308.6–401.4 / 0.310 (10/10) | 587.2–680.4 / 0.840 (10/10) |
| Pandas 3.0.2 · C/WASM in Pyodide | 577.4–664.7 / 5.330 (10/10) | 604.1–661.2 / 5.560 (10/10) | 680.4–694.1 / 6.020 (10/10) |
| Polars 1.33.1 · Rust/WASM in Pyodide | 977.9–1080.9 / 4.385 (10/10) | 1035.2–1144.8 / 4.435 (10/10) | 1075.9–1113.6 / 4.875 (10/10) |

## Measurement details

PSS apportions shared physical pages. Summed RSS double-counts shared pages. Absolute browser baseline remains included; subtracting independent baseline maxima would not isolate library allocation. Requested 20 ms sampling differs from actual collection intervals. CPU uses observed process-counter growth and can miss short-lived unsampled processes. Every CDP-reported process must be seen, and the peak PSS sample must be complete. Non-peak missing samples remain counted.

| Route / size | Sampled summed RSS span · MiB | Median initialization / operation · ms | Baseline PSS span · MiB | Missing PSS samples / all | Maximum sample interval · ms |
|---|---:|---:|---:|---:|---:|
| arquero / small | 913.8–993.8 | 16.1 / 13.3 | 291.7–329.8 | 0 / 110 | 51.1 |
| arquero / medium | 965.4–978.8 | 17.4 / 61.0 | 226.5–371.6 | 0 / 114 | 49.3 |
| arquero / large | 1247.5–1265.3 | 17.1 / 380.6 | 262.5–326.9 | 0 / 181 | 53.0 |
| pandas / small | 1194.8–1240.5 | 3364.2 / 29.4 | 304.5–328.0 | 0 / 884 | 65.4 |
| pandas / medium | 1185.3–1245.1 | 3489.3 / 78.9 | 302.5–327.6 | 0 / 883 | 80.6 |
| pandas / large | 1251.7–1272.9 | 3475.3 / 331.5 | 306.2–326.6 | 0 / 936 | 61.0 |
| polars / small | 1621.8–1657.8 | 2548.6 / 46.4 | 226.2–325.7 | 1 / 653 | 78.7 |
| polars / medium | 1637.9–1720.3 | 2553.2 / 114.3 | 227.1–374.5 | 0 / 676 | 78.4 |
| polars / large | 1649.5–1691.1 | 2583.0 / 622.7 | 311.7–327.1 | 0 / 763 | 88.8 |

## Qualification and exact release

Numerical qualification in this cohort requires completed work, complete reference output and valid resource sampling. Screenshots occur only after measurement for pilots and the first cold round, with capture errors recorded separately. This explicitly differs from the earlier collector that excluded six otherwise-correct sessions after screenshot failures. Those original outcomes and higher excluded readings remain in the [314.0.6-wheel browser cohort](DATAFRAME-BROWSER-CURRENT.md). No old samples are pooled here.

Chrome 155.0.8059.79 / V8 15.5.35.23; Pyodide 314.0.8 / Python 3.14.2. Pandas 3.0.2 / NumPy 2.4.6 and Polars 1.33.1 use the matching 314.0.8 wheel catalog and pinned files. The supported asynchronous loadPackage API and browser fetch integrity remain enabled. [Artifact/member comparison](dataframe-release31408-install-receipt.json) shows identical unpacked Polars members but changed compiled Pandas/NumPy modules compared with the earlier wheel release.

All data is served on an isolated loopback origin with cross-origin isolation; external origins are blocked. The watchdog and sampled 4 GiB guard belong to this audit, not qualified library admission/cancellation controls. This is a direct API CSV study, not full dataframe or bounded SafeFS compatibility.

[Exact trials and failures](dataframe-browser-release31408-summary.json) · [Frozen recipe](dataframe-browser-release31408-cohort-receipt.json) · [Independent raw/output checks](dataframe-browser-release31408-integrity.json) · [Paired Node/Bun release builds](DATAFRAME-RELEASES-CURRENT.md).
